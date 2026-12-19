import type { FastifyInstance, FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import { categoryInput, joinInput, menuItemInput, menuPushInput, orgInput, outletInput, rangeInput } from "@parosa/shared";
import type { PoolClient } from "pg";
import { requireStaff, signStaffToken } from "../auth";
import { tenantById, type AppContext } from "../context";
import { withTx, type Queryable } from "../db";
import { badRequest, conflict, forbidden, notFound } from "../errors";
import { randomToken } from "../security";
import { has, requireModule, type Tenant } from "../tenant";
import { parse, parsePatch } from "../validate";
import { RESERVED } from "./auth";

const hashCode = (code: string) => createHash("sha256").update("org-join:" + code).digest("hex");
const MAX_RANGE_DAYS = 92;

interface OrgCtx {
  t: Tenant;
  orgId: string;
  outletIds: string[];
}

export async function orgRoutes(app: FastifyInstance, ctx: AppContext) {
  const owners = requireStaff(ctx.cfg.APP_SECRET, []);

  async function current(req: FastifyRequest) {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "multi_outlet");
    const r = await ctx.db.query<{ org_id: string | null }>("SELECT org_id FROM tenants WHERE id=$1", [t.id]);
    return { t, orgId: r.rows[0]?.org_id ?? null };
  }

  /** The signed-in owner manages this outlet's organisation. */
  async function orgAdmin(req: FastifyRequest): Promise<OrgCtx> {
    const { t, orgId } = await current(req);
    if (!orgId) throw notFound("This restaurant isn't part of a group yet");
    const a = await ctx.db.query("SELECT 1 FROM org_admins WHERE org_id=$1 AND user_id=$2 AND tenant_id=$3", [orgId, req.staff!.userId, t.id]);
    if (!a.rows[0]) throw forbidden("Only the group's owner can do this");
    const o = await ctx.db.query<{ id: string }>("SELECT id FROM tenants WHERE org_id=$1 ORDER BY created_at", [orgId]);
    return { t, orgId, outletIds: o.rows.map((x) => x.id) };
  }

  async function outletsOf(db: Queryable, orgId: string, currentId: string) {
    const r = await db.query<{ id: string; slug: string; name: string; status: string; created_at: string }>(
      "SELECT id, slug, name, status, created_at FROM tenants WHERE org_id=$1 ORDER BY created_at",
      [orgId],
    );
    return r.rows.map((x) => ({ id: x.id, slug: x.slug, name: x.name, status: x.status, isCurrent: x.id === currentId }));
  }

  app.get("/api/org", { preHandler: owners }, async (req) => {
    const { t, orgId } = await current(req);
    if (!orgId) return { org: null, outlets: [] };
    const org = (await ctx.db.query<{ id: string; name: string }>("SELECT id, name FROM orgs WHERE id=$1", [orgId])).rows[0]!;
    const admin = await ctx.db.query("SELECT 1 FROM org_admins WHERE org_id=$1 AND user_id=$2", [orgId, req.staff!.userId]);
    return { org: { ...org, isAdmin: Boolean(admin.rows[0]) }, outlets: admin.rows[0] ? await outletsOf(ctx.db, orgId, t.id) : [] };
  });

  // start a group with the restaurant you're signed in to as its first outlet
  app.post("/api/org", { preHandler: owners }, async (req, reply) => {
    const { name } = parse(orgInput, req.body);
    const { t, orgId } = await current(req);
    if (orgId) throw conflict("This restaurant is already in a group");
    const id = await withTx(ctx.db, async (c) => {
      const o = await c.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [name]);
      const u = await c.query("UPDATE tenants SET org_id=$2 WHERE id=$1 AND org_id IS NULL", [t.id, o.rows[0]!.id]);
      if (!u.rowCount) throw conflict("This restaurant is already in a group");
      await c.query("INSERT INTO org_admins (org_id, user_id, tenant_id) VALUES ($1,$2,$3)", [o.rows[0]!.id, req.staff!.userId, t.id]);
      return o.rows[0]!.id;
    });
    reply.code(201);
    return { org: { id, name, isAdmin: true }, outlets: await outletsOf(ctx.db, id, t.id) };
  });

  app.patch("/api/org", { preHandler: owners }, async (req) => {
    const { name } = parse(orgInput, req.body);
    const g = await orgAdmin(req);
    await ctx.db.query("UPDATE orgs SET name=$2 WHERE id=$1", [g.orgId, name]);
    return { ok: true };
  });

  // open a new outlet: a new restaurant in the group, with the same owner login
  app.post("/api/org/outlets", { preHandler: owners }, async (req, reply) => {
    const input = parse(outletInput, req.body);
    const g = await orgAdmin(req);
    if (RESERVED.has(input.slug)) throw conflict("That web address is reserved. Please pick another.");
    if (ctx.cfg.DEPLOY_MODE === "selfhost") {
      const count = (await ctx.db.query<{ n: number }>("SELECT count(*)::int AS n FROM tenants")).rows[0]!.n;
      const max = ctx.licence.valid ? ctx.licence.payload!.maxTenants : 1;
      if (count >= max) throw forbidden(`This installation's licence allows ${max} restaurant${max === 1 ? "" : "s"}`);
    }
    const created = await withTx(ctx.db, async (c) => {
      const exists = await c.query("SELECT 1 FROM tenants WHERE slug=$1", [input.slug]);
      if (exists.rowCount) throw conflict("That web address is taken. Please pick another.");
      const src = (await c.query<{ plan: string; settings: unknown; modules: unknown }>("SELECT plan, settings, modules FROM tenants WHERE id=$1", [g.t.id])).rows[0]!;
      const settings = input.copySettings ? { ...(src.settings as object), branding: { ...((src.settings as { branding?: object }).branding ?? {}), displayName: input.restaurantName } } : { branding: { displayName: input.restaurantName } };
      const nt = await c.query<{ id: string }>(
        "INSERT INTO tenants (slug, name, plan, settings, modules, org_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
        [input.slug, input.restaurantName, src.plan, JSON.stringify(settings), JSON.stringify(src.modules), g.orgId],
      );
      // same person, same password: copy the owner login into the new outlet
      const me = (await c.query<{ email: string; name: string; password_hash: string }>("SELECT email, name, password_hash FROM users WHERE id=$1 AND tenant_id=$2", [req.staff!.userId, g.t.id])).rows[0];
      if (!me) throw forbidden();
      const u = await c.query<{ id: string }>(
        "INSERT INTO users (tenant_id, email, name, password_hash, role) VALUES ($1,$2,$3,$4,'owner') RETURNING id",
        [nt.rows[0]!.id, me.email, me.name, me.password_hash],
      );
      await c.query("INSERT INTO org_admins (org_id, user_id, tenant_id) VALUES ($1,$2,$3)", [g.orgId, u.rows[0]!.id, nt.rows[0]!.id]);
      return nt.rows[0]!.id;
    });
    reply.code(201);
    return { outlets: await outletsOf(ctx.db, g.orgId, g.t.id), createdId: created };
  });

  // a code another restaurant's owner types to bring their restaurant into this group
  app.post("/api/org/join-codes", { preHandler: owners }, async (req) => {
    const g = await orgAdmin(req);
    const code = `PJ-${randomToken(15)}`;
    await ctx.db.query(
      "INSERT INTO org_join_codes (org_id, code_hash, created_by, expires_at) VALUES ($1,$2,$3, now() + interval '7 days')",
      [g.orgId, hashCode(code), req.staff!.userId],
    );
    return { code, expiresInDays: 7 };
  });

  app.post("/api/org/join", { preHandler: owners, config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } }, async (req) => {
    const { code } = parse(joinInput, req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    if (req.staff!.role !== "owner") throw forbidden("Only the owner can join a group");
    return withTx(ctx.db, async (c) => {
      const jc = (await c.query<{ id: string; org_id: string }>(
        "SELECT id, org_id FROM org_join_codes WHERE code_hash=$1 AND used_at IS NULL AND expires_at > now() FOR UPDATE",
        [hashCode(code)],
      )).rows[0];
      if (!jc) throw badRequest("That code is wrong or has expired");
      const u = await c.query("UPDATE tenants SET org_id=$2 WHERE id=$1 AND org_id IS NULL", [t.id, jc.org_id]);
      if (!u.rowCount) throw conflict("This restaurant is already in a group");
      await c.query("UPDATE org_join_codes SET used_at=now(), used_by_tenant=$2 WHERE id=$1", [jc.id, t.id]);
      // joining hands the restaurant to the group's owners. The joining owner does not become an
      // owner of the group: that would show them every other outlet's sales and let them remove outlets.
      // the group's owners get an owner login here too, so they can switch in
      const admins = await c.query<{ email: string; name: string; password_hash: string }>(
        `SELECT DISTINCT ON (u.email) u.email, u.name, u.password_hash FROM org_admins a JOIN users u ON u.id=a.user_id
          WHERE a.org_id=$1 AND a.tenant_id <> $2 ORDER BY u.email, u.created_at`,
        [jc.org_id, t.id],
      );
      for (const a of admins.rows) {
        const nu = await c.query<{ id: string }>(
          `INSERT INTO users (tenant_id, email, name, password_hash, role) VALUES ($1,$2,$3,$4,'owner')
           ON CONFLICT (tenant_id, email) DO NOTHING RETURNING id`,
          [t.id, a.email, a.name, a.password_hash],
        );
        const uid = nu.rows[0]?.id ?? (await c.query<{ id: string }>("SELECT id FROM users WHERE tenant_id=$1 AND email=$2 AND role='owner'", [t.id, a.email])).rows[0]?.id;
        if (uid) await c.query("INSERT INTO org_admins (org_id, user_id, tenant_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [jc.org_id, uid, t.id]);
      }
      return { ok: true, orgId: jc.org_id };
    });
  });

  app.delete<{ Params: { id: string } }>("/api/org/outlets/:id", { preHandler: owners }, async (req) => {
    const g = await orgAdmin(req);
    if (!g.outletIds.includes(req.params.id)) throw notFound("That outlet isn't in your group");
    if (req.params.id === g.t.id) throw badRequest("Switch to another outlet before removing this one");
    await withTx(ctx.db, async (c) => {
      await c.query("DELETE FROM org_admins WHERE org_id=$1 AND tenant_id=$2", [g.orgId, req.params.id]);
      await c.query("UPDATE tenants SET org_id=NULL WHERE id=$1", [req.params.id]);
    });
    return { ok: true };
  });

  // the joined restaurant's own owner takes it back out of the group: the group's owner logins here are switched off
  app.post("/api/org/leave", { preHandler: owners }, async (req) => {
    const { t, orgId } = await current(req);
    if (!orgId) throw notFound("This restaurant isn't part of a group");
    const admin = await ctx.db.query("SELECT 1 FROM org_admins WHERE org_id=$1 AND user_id=$2 AND tenant_id=$3", [orgId, req.staff!.userId, t.id]);
    if (admin.rowCount) throw conflict("The group's owner removes outlets from the Outlets page");
    await withTx(ctx.db, async (c) => {
      const copies = await c.query<{ user_id: string }>("DELETE FROM org_admins WHERE org_id=$1 AND tenant_id=$2 RETURNING user_id", [orgId, t.id]);
      const ids = copies.rows.map((r) => r.user_id).filter((id) => id !== req.staff!.userId);
      if (ids.length) await c.query("UPDATE users SET is_active=false, token_version=token_version+1 WHERE tenant_id=$1 AND id = ANY($2::uuid[])", [t.id, ids]);
      await c.query("UPDATE tenants SET org_id=NULL WHERE id=$1", [t.id]);
    });
    return { ok: true };
  });

  // move to another outlet without signing in again
  app.post<{ Params: { id: string } }>("/api/org/switch/:id", { preHandler: owners }, async (req) => {
    const g = await orgAdmin(req);
    if (!g.outletIds.includes(req.params.id)) throw notFound("That outlet isn't in your group");
    const me = (await ctx.db.query<{ email: string }>("SELECT email FROM users WHERE id=$1", [req.staff!.userId])).rows[0]!;
    const target = (await ctx.db.query<{ id: string; name: string; status: string; token_version: number }>(
      `SELECT u.id, u.name, t.status, u.token_version FROM org_admins a JOIN users u ON u.id=a.user_id JOIN tenants t ON t.id=a.tenant_id
        WHERE a.org_id=$1 AND a.tenant_id=$2 AND u.email=$3 AND u.role='owner' AND u.is_active`,
      [g.orgId, req.params.id, me.email],
    )).rows[0];
    if (!target || target.status !== "active") throw forbidden("You don't have an owner login at that outlet");
    const token = await signStaffToken({ userId: target.id, tenantId: req.params.id, role: "owner", name: target.name, tv: target.token_version }, ctx.cfg.APP_SECRET);
    return { token };
  });

  // ---- owner dashboard ----
  app.get("/api/org/summary", { preHandler: owners }, async (req) => {
    const { from, to } = parse(rangeInput, req.query);
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (!(days >= 0) || days > MAX_RANGE_DAYS) throw badRequest(`Pick a range of up to ${MAX_RANGE_DAYS} days`);
    const g = await orgAdmin(req);
    const tz = g.t.settings.timezone;
    const per = await ctx.db.query(
      `SELECT t.id, t.name, t.slug,
              count(o.id)::int AS orders,
              count(o.id) FILTER (WHERE o.status='cancelled')::int AS cancelled,
              coalesce(sum(o.total_paise) FILTER (WHERE o.payment_status='paid'),0)::bigint AS sales_paise,
              count(o.id) FILTER (WHERE o.payment_status='paid')::int AS paid_orders,
              count(o.id) FILTER (WHERE o.status NOT IN ('completed','cancelled'))::int AS open_orders,
              (SELECT count(*)::int FROM stock_items s WHERE s.tenant_id=t.id AND s.is_active AND s.quantity <= s.low_stock_level) AS low_stock
         FROM tenants t
         LEFT JOIN orders o ON o.tenant_id=t.id AND (o.created_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date
        WHERE t.id = ANY($1::uuid[])
        GROUP BY t.id ORDER BY sales_paise DESC, t.name`,
      [g.outletIds, tz, from, to],
    );
    const top = await ctx.db.query(
      `SELECT oi.name, sum(oi.qty)::int AS qty, sum(oi.total_paise)::bigint AS amount_paise, count(DISTINCT o.tenant_id)::int AS outlets
         FROM order_items oi JOIN orders o ON o.id=oi.order_id
        WHERE o.tenant_id = ANY($1::uuid[]) AND o.payment_status='paid' AND (o.created_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date
        GROUP BY oi.name ORDER BY qty DESC LIMIT 10`,
      [g.outletIds, tz, from, to],
    );
    const daily = await ctx.db.query(
      `SELECT to_char((o.created_at AT TIME ZONE $2)::date,'YYYY-MM-DD') AS day, coalesce(sum(o.total_paise),0)::bigint AS sales_paise, count(*)::int AS orders
         FROM orders o WHERE o.tenant_id = ANY($1::uuid[]) AND o.payment_status='paid' AND (o.created_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date
        GROUP BY 1 ORDER BY 1`,
      [g.outletIds, tz, from, to],
    );
    const outlets = per.rows.map((r) => ({
      id: r.id, name: r.name, slug: r.slug, orders: r.orders, cancelled: r.cancelled, salesPaise: Number(r.sales_paise),
      avgBillPaise: r.paid_orders ? Math.round(Number(r.sales_paise) / r.paid_orders) : 0, openOrders: r.open_orders, lowStock: r.low_stock,
      isCurrent: r.id === g.t.id,
    }));
    const sales = outlets.reduce((s, o) => s + o.salesPaise, 0);
    const paid = per.rows.reduce((s, r) => s + r.paid_orders, 0);
    return {
      totals: { outlets: outlets.length, orders: outlets.reduce((s, o) => s + o.orders, 0), salesPaise: sales, avgBillPaise: paid ? Math.round(sales / paid) : 0 },
      outlets,
      topDishes: top.rows.map((r) => ({ name: r.name, qty: r.qty, amountPaise: Number(r.amount_paise), outlets: r.outlets })),
      daily: daily.rows.map((r) => ({ day: r.day, salesPaise: Number(r.sales_paise), orders: r.orders })),
    };
  });

  // ---- central menu ----
  async function centralMenu(db: Queryable, orgId: string) {
    const [cats, items] = await Promise.all([
      db.query("SELECT id, name, sort, is_active FROM org_menu_categories WHERE org_id=$1 AND NOT is_deleted ORDER BY sort, name", [orgId]),
      db.query(
        `SELECT id, category_id, name, description, price_paise, tax_rate_bp, is_veg, image_url, sort, addons, updated_at
           FROM org_menu_items WHERE org_id=$1 AND NOT is_deleted ORDER BY sort, name`,
        [orgId],
      ),
    ]);
    return { categories: cats.rows, items: items.rows };
  }

  async function assertCentralCategory(db: Queryable, orgId: string, id: string | null | undefined) {
    if (!id) return;
    const r = await db.query("SELECT 1 FROM org_menu_categories WHERE org_id=$1 AND id=$2 AND NOT is_deleted", [orgId, id]);
    if (!r.rows[0]) throw badRequest("That category isn't in the central menu");
  }

  app.get("/api/org/menu", { preHandler: owners }, async (req) => centralMenu(ctx.db, (await orgAdmin(req)).orgId));

  // start the central menu from the outlet you're in, and link that outlet's dishes to it
  app.post("/api/org/menu/import", { preHandler: owners }, async (req) => {
    const g = await orgAdmin(req);
    return withTx(ctx.db, async (c) => {
      const has1 = await c.query("SELECT 1 FROM org_menu_items WHERE org_id=$1 AND NOT is_deleted LIMIT 1", [g.orgId]);
      if (has1.rows[0]) throw conflict("The central menu already has dishes. Edit it there instead.");
      const cats = await c.query<{ id: string; name: string; sort: number; is_active: boolean }>(
        "SELECT id, name, sort, is_active FROM menu_categories WHERE tenant_id=$1", [g.t.id]);
      const catMap = new Map<string, string>();
      for (const cat of cats.rows) {
        const n = await c.query<{ id: string }>("INSERT INTO org_menu_categories (org_id, name, sort, is_active) VALUES ($1,$2,$3,$4) RETURNING id", [g.orgId, cat.name, cat.sort, cat.is_active]);
        catMap.set(cat.id, n.rows[0]!.id);
        await c.query("UPDATE menu_categories SET central_id=$2 WHERE id=$1", [cat.id, n.rows[0]!.id]);
      }
      const items = await c.query<{ id: string; category_id: string | null; name: string; description: string; price_paise: number; tax_rate_bp: number | null; is_veg: boolean; image_url: string; sort: number; addons: unknown }>(
        "SELECT * FROM menu_items WHERE tenant_id=$1 AND NOT is_deleted", [g.t.id]);
      for (const it of items.rows) {
        const n = await c.query<{ id: string }>(
          `INSERT INTO org_menu_items (org_id, category_id, name, description, price_paise, tax_rate_bp, is_veg, image_url, sort, addons)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [g.orgId, it.category_id ? catMap.get(it.category_id) ?? null : null, it.name, it.description, it.price_paise, it.tax_rate_bp, it.is_veg, it.image_url, it.sort, JSON.stringify(it.addons)],
        );
        await c.query("UPDATE menu_items SET central_id=$2, local_price=false WHERE id=$1", [it.id, n.rows[0]!.id]);
      }
      return { categories: cats.rows.length, items: items.rows.length };
    });
  });

  app.post("/api/org/menu/categories", { preHandler: owners }, async (req, reply) => {
    const input = parse(categoryInput, req.body);
    const g = await orgAdmin(req);
    const r = await ctx.db.query("INSERT INTO org_menu_categories (org_id, name, sort, is_active) VALUES ($1,$2,$3,$4) RETURNING id, name, sort, is_active", [g.orgId, input.name, input.sort, input.isActive]);
    reply.code(201);
    return r.rows[0];
  });

  app.patch<{ Params: { id: string } }>("/api/org/menu/categories/:id", { preHandler: owners }, async (req) => {
    const input = parsePatch(categoryInput, req.body);
    const g = await orgAdmin(req);
    const r = await ctx.db.query(
      `UPDATE org_menu_categories SET name=COALESCE($3,name), sort=COALESCE($4,sort), is_active=COALESCE($5,is_active)
        WHERE org_id=$1 AND id=$2 AND NOT is_deleted RETURNING id, name, sort, is_active`,
      [g.orgId, req.params.id, input.name ?? null, input.sort ?? null, input.isActive ?? null],
    );
    if (!r.rows[0]) throw notFound("Category not found");
    return r.rows[0];
  });

  app.delete<{ Params: { id: string } }>("/api/org/menu/categories/:id", { preHandler: owners }, async (req) => {
    const g = await orgAdmin(req);
    const r = await ctx.db.query("UPDATE org_menu_categories SET is_deleted=true WHERE org_id=$1 AND id=$2 AND NOT is_deleted", [g.orgId, req.params.id]);
    if (!r.rowCount) throw notFound("Category not found");
    await ctx.db.query("UPDATE org_menu_items SET category_id=NULL, updated_at=now() WHERE org_id=$1 AND category_id=$2", [g.orgId, req.params.id]);
    return { ok: true };
  });

  const itemCols: Record<string, string> = {
    categoryId: "category_id", name: "name", description: "description", pricePaise: "price_paise", taxRateBp: "tax_rate_bp",
    isVeg: "is_veg", imageUrl: "image_url", sort: "sort", addons: "addons",
  };

  app.post("/api/org/menu/items", { preHandler: owners }, async (req, reply) => {
    const input = parse(menuItemInput, req.body);
    const g = await orgAdmin(req);
    await assertCentralCategory(ctx.db, g.orgId, input.categoryId);
    const r = await ctx.db.query(
      `INSERT INTO org_menu_items (org_id, category_id, name, description, price_paise, tax_rate_bp, is_veg, image_url, sort, addons)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [g.orgId, input.categoryId ?? null, input.name, input.description, input.pricePaise, input.taxRateBp ?? null, input.isVeg, input.imageUrl ?? "", input.sort, JSON.stringify(input.addons)],
    );
    reply.code(201);
    return r.rows[0];
  });

  app.patch<{ Params: { id: string } }>("/api/org/menu/items/:id", { preHandler: owners }, async (req) => {
    const input = parsePatch(menuItemInput, req.body);
    const g = await orgAdmin(req);
    if (input.categoryId !== undefined) await assertCentralCategory(ctx.db, g.orgId, input.categoryId);
    const sets: string[] = [];
    const vals: unknown[] = [g.orgId, req.params.id];
    for (const [k, col] of Object.entries(itemCols)) {
      if (!(k in (req.body as object))) continue;
      const v = (input as Record<string, unknown>)[k];
      vals.push(k === "addons" ? JSON.stringify(v) : v ?? null);
      sets.push(`${col}=$${vals.length}`);
    }
    if (!sets.length) throw badRequest("Nothing to update");
    const r = await ctx.db.query(`UPDATE org_menu_items SET ${sets.join(", ")}, updated_at=now() WHERE org_id=$1 AND id=$2 AND NOT is_deleted RETURNING *`, vals);
    if (!r.rows[0]) throw notFound("Dish not found");
    return r.rows[0];
  });

  app.delete<{ Params: { id: string } }>("/api/org/menu/items/:id", { preHandler: owners }, async (req) => {
    const g = await orgAdmin(req);
    const r = await ctx.db.query("UPDATE org_menu_items SET is_deleted=true, updated_at=now() WHERE org_id=$1 AND id=$2 AND NOT is_deleted", [g.orgId, req.params.id]);
    if (!r.rowCount) throw notFound("Dish not found");
    return { ok: true };
  });

  // copy the central menu into outlets. Availability and outlet-set prices stay as they are.
  app.post("/api/org/menu/push", { preHandler: owners }, async (req) => {
    const input = parse(menuPushInput, req.body);
    const g = await orgAdmin(req);
    for (const id of input.outletIds) if (!g.outletIds.includes(id)) throw forbidden("That outlet isn't in your group");
    const results = [];
    for (const outletId of [...new Set(input.outletIds)]) {
      const outlet = await tenantById(ctx, outletId);
      results.push({ outletId, name: outlet.name, ...(await withTx(ctx.db, (c) => pushMenu(c, g.orgId, outletId, input.resetPrices))) });
    }
    return { results };
  });

  async function pushMenu(c: PoolClient, orgId: string, tenantId: string, resetPrices: boolean) {
    const cats = await c.query<{ id: string; name: string; sort: number; is_active: boolean; is_deleted: boolean }>("SELECT * FROM org_menu_categories WHERE org_id=$1", [orgId]);
    const catMap = new Map<string, string>();
    for (const cat of cats.rows) {
      if (cat.is_deleted) {
        await c.query("UPDATE menu_categories SET is_active=false WHERE tenant_id=$1 AND central_id=$2", [tenantId, cat.id]);
        continue;
      }
      const r = await c.query<{ id: string }>(
        `INSERT INTO menu_categories (tenant_id, name, sort, is_active, central_id) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (tenant_id, central_id) WHERE central_id IS NOT NULL DO UPDATE SET name=EXCLUDED.name, sort=EXCLUDED.sort, is_active=EXCLUDED.is_active
         RETURNING id`,
        [tenantId, cat.name, cat.sort, cat.is_active, cat.id],
      );
      catMap.set(cat.id, r.rows[0]!.id);
    }
    const items = await c.query<{ id: string; category_id: string | null; name: string; description: string; price_paise: number; tax_rate_bp: number | null; is_veg: boolean; image_url: string; sort: number; addons: unknown; is_deleted: boolean }>(
      "SELECT * FROM org_menu_items WHERE org_id=$1", [orgId]);
    let added = 0, updated = 0, removed = 0, keptPrices = 0;
    for (const it of items.rows) {
      if (it.is_deleted) {
        const d = await c.query("UPDATE menu_items SET is_deleted=true WHERE tenant_id=$1 AND central_id=$2 AND NOT is_deleted", [tenantId, it.id]);
        removed += d.rowCount ?? 0;
        continue;
      }
      const cat = it.category_id ? catMap.get(it.category_id) ?? null : null;
      const ex = (await c.query<{ id: string; local_price: boolean }>("SELECT id, local_price FROM menu_items WHERE tenant_id=$1 AND central_id=$2", [tenantId, it.id])).rows[0];
      if (!ex) {
        await c.query(
          `INSERT INTO menu_items (tenant_id, category_id, name, description, price_paise, tax_rate_bp, is_veg, is_available, image_url, sort, addons, central_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8,$9,$10,$11)`,
          [tenantId, cat, it.name, it.description, it.price_paise, it.tax_rate_bp, it.is_veg, it.image_url, it.sort, JSON.stringify(it.addons), it.id],
        );
        added++;
      } else {
        const keep = ex.local_price && !resetPrices;
        if (keep) keptPrices++;
        await c.query(
          `UPDATE menu_items SET category_id=$3, name=$4, description=$5, tax_rate_bp=$6, is_veg=$7, image_url=$8, sort=$9, addons=$10, is_deleted=false,
              price_paise = CASE WHEN $11 THEN price_paise ELSE $12 END, local_price = $11
            WHERE tenant_id=$1 AND id=$2`,
          [tenantId, ex.id, cat, it.name, it.description, it.tax_rate_bp, it.is_veg, it.image_url, it.sort, JSON.stringify(it.addons), keep, it.price_paise],
        );
        updated++;
      }
    }
    return { added, updated, removed, keptPrices };
  }
}
