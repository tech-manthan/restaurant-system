import type { FastifyInstance } from "fastify";
import { categoryInput, menuItemInput } from "@parosa/shared";
import { z } from "zod";
import { requireStaff } from "../auth";
import type { AppContext } from "../context";
import type { Queryable } from "../db";
import { badRequest, notFound } from "../errors";
import { parse, parsePatch } from "../validate";

export async function loadMenu(db: Queryable, tenantId: string, opts: { publicOnly: boolean }) {
  const cats = await db.query(
    `SELECT id, name, sort, is_active FROM menu_categories WHERE tenant_id=$1 ${opts.publicOnly ? "AND is_active" : ""} ORDER BY sort, name`,
    [tenantId],
  );
  const items = await db.query(
    `SELECT id, category_id, name, description, price_paise, tax_rate_bp, is_veg, is_available, image_url, sort, addons
       FROM menu_items WHERE tenant_id=$1 AND NOT is_deleted ORDER BY sort, name`,
    [tenantId],
  );
  const activeCats = new Set(cats.rows.map((c) => c.id));
  return {
    categories: cats.rows,
    items: opts.publicOnly ? items.rows.filter((i) => !i.category_id || activeCats.has(i.category_id)) : items.rows,
  };
}

async function assertCategory(db: Queryable, tenantId: string, id: string | null | undefined) {
  if (!id) return;
  const r = await db.query("SELECT 1 FROM menu_categories WHERE tenant_id=$1 AND id=$2", [tenantId, id]);
  if (!r.rowCount) throw badRequest("Category not found");
}

export async function menuRoutes(app: FastifyInstance, ctx: AppContext) {
  const S = ctx.cfg.APP_SECRET;
  const anyStaff = requireStaff(S, ["manager", "cashier", "kitchen", "waiter"]);
  const managers = requireStaff(S, ["manager"]);
  const floor = requireStaff(S, ["manager", "cashier", "kitchen"]);

  app.get("/api/menu", { preHandler: anyStaff }, async (req) => loadMenu(ctx.db, req.staff!.tenantId, { publicOnly: false }));

  app.post("/api/menu/categories", { preHandler: managers }, async (req, reply) => {
    const input = parse(categoryInput, req.body);
    const r = await ctx.db.query(
      "INSERT INTO menu_categories (tenant_id, name, sort, is_active) VALUES ($1,$2,$3,$4) RETURNING id, name, sort, is_active",
      [req.staff!.tenantId, input.name, input.sort, input.isActive],
    );
    reply.code(201);
    return r.rows[0];
  });

  app.patch<{ Params: { id: string } }>("/api/menu/categories/:id", { preHandler: managers }, async (req) => {
    const input = parsePatch(categoryInput, req.body);
    const r = await ctx.db.query(
      `UPDATE menu_categories SET name=coalesce($3,name), sort=coalesce($4,sort), is_active=coalesce($5,is_active)
        WHERE tenant_id=$1 AND id=$2 RETURNING id, name, sort, is_active`,
      [req.staff!.tenantId, req.params.id, input.name ?? null, input.sort ?? null, input.isActive ?? null],
    );
    if (!r.rows[0]) throw notFound("Category not found");
    return r.rows[0];
  });

  app.delete<{ Params: { id: string } }>("/api/menu/categories/:id", { preHandler: managers }, async (req) => {
    const r = await ctx.db.query("DELETE FROM menu_categories WHERE tenant_id=$1 AND id=$2", [req.staff!.tenantId, req.params.id]);
    if (!r.rowCount) throw notFound("Category not found");
    return { ok: true };
  });

  app.post("/api/menu/items", { preHandler: managers }, async (req, reply) => {
    const input = parse(menuItemInput, req.body);
    await assertCategory(ctx.db, req.staff!.tenantId, input.categoryId);
    const r = await ctx.db.query(
      `INSERT INTO menu_items (tenant_id, category_id, name, description, price_paise, tax_rate_bp, is_veg, is_available, image_url, sort, addons)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [req.staff!.tenantId, input.categoryId ?? null, input.name, input.description, input.pricePaise, input.taxRateBp ?? null,
        input.isVeg, input.isAvailable, input.imageUrl ?? "", input.sort, JSON.stringify(input.addons)],
    );
    reply.code(201);
    return r.rows[0];
  });

  app.patch<{ Params: { id: string } }>("/api/menu/items/:id", { preHandler: managers }, async (req) => {
    const input = parsePatch(menuItemInput, req.body);
    if (input.categoryId !== undefined) await assertCategory(ctx.db, req.staff!.tenantId, input.categoryId);
    const sets: string[] = [];
    const vals: unknown[] = [req.staff!.tenantId, req.params.id];
    const map: Record<string, string> = {
      categoryId: "category_id", name: "name", description: "description", pricePaise: "price_paise", taxRateBp: "tax_rate_bp",
      isVeg: "is_veg", isAvailable: "is_available", imageUrl: "image_url", sort: "sort", addons: "addons",
    };
    for (const [k, col] of Object.entries(map)) {
      if (!(k in (req.body as object))) continue;
      const v = (input as Record<string, unknown>)[k];
      vals.push(k === "addons" ? JSON.stringify(v) : v ?? null);
      sets.push(`${col}=$${vals.length}`);
    }
    if (!sets.length) throw badRequest("Nothing to update");
    // a central-menu dish priced here keeps this outlet's price on the next push
    if ("pricePaise" in (req.body as object)) sets.push("local_price = (central_id IS NOT NULL)");
    const r = await ctx.db.query(`UPDATE menu_items SET ${sets.join(", ")} WHERE tenant_id=$1 AND id=$2 AND NOT is_deleted RETURNING *`, vals);
    if (!r.rows[0]) throw notFound("Item not found");
    return r.rows[0];
  });

  // kitchen and cashiers can mark a dish sold out without full menu rights
  app.post<{ Params: { id: string } }>("/api/menu/items/:id/availability", { preHandler: floor }, async (req) => {
    const { isAvailable } = parse(z.object({ isAvailable: z.boolean() }), req.body);
    const r = await ctx.db.query(
      "UPDATE menu_items SET is_available=$3 WHERE tenant_id=$1 AND id=$2 AND NOT is_deleted RETURNING id, is_available",
      [req.staff!.tenantId, req.params.id, isAvailable],
    );
    if (!r.rows[0]) throw notFound("Item not found");
    return r.rows[0];
  });

  // soft delete keeps old orders and invoices intact
  app.delete<{ Params: { id: string } }>("/api/menu/items/:id", { preHandler: managers }, async (req) => {
    const r = await ctx.db.query("UPDATE menu_items SET is_deleted=true WHERE tenant_id=$1 AND id=$2 AND NOT is_deleted", [req.staff!.tenantId, req.params.id]);
    if (!r.rowCount) throw notFound("Item not found");
    return { ok: true };
  });
}
