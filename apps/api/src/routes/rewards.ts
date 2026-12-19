import type { FastifyInstance } from "fastify";
import {
  billMessage,
  couponFields,
  couponInput,
  feedbackInput,
  formatINR,
  normalizeCode,
  normalizePhone,
  pointsAdjustInput,
  whatsappLink,
} from "@parosa/shared";
import { z } from "zod";
import { requireStaff } from "../auth";
import { tenantById, tenantBySlug, type AppContext } from "../context";
import { withTx } from "../db";
import { badRequest, conflict, notFound } from "../errors";
import { makeCodeSender, sendWhatsAppTemplate, type CodeSender } from "../messaging";
import { applyCoupon, checkLoyaltyCode, consumeCode, customerForOrder, lockOrder, redeemPoints, releasePoints, removeCoupon, sendLoyaltyCode, type CouponRow, type CustomerRow } from "../services/rewards";
import { getOrder, getOrderByToken, publishOrder } from "../services/orders";
import { has, requireModule } from "../tenant";
import { parse, parsePatch } from "../validate";

function couponView(c: CouponRow & { used?: number }) {
  return {
    id: c.id,
    code: c.code,
    description: c.description,
    kind: c.kind,
    value: c.value,
    minOrderPaise: c.min_order_paise,
    maxDiscountPaise: c.max_discount_paise,
    startsAt: c.starts_at,
    endsAt: c.ends_at,
    maxUses: c.max_uses,
    perGuestLimit: c.per_guest_limit,
    guestCanApply: c.guest_can_apply,
    isActive: c.is_active,
    used: c.used ?? 0,
  };
}

const COUPON_COLS: Record<string, string> = {
  code: "code", description: "description", kind: "kind", value: "value", minOrderPaise: "min_order_paise",
  maxDiscountPaise: "max_discount_paise", startsAt: "starts_at", endsAt: "ends_at", maxUses: "max_uses",
  perGuestLimit: "per_guest_limit", guestCanApply: "guest_can_apply", isActive: "is_active",
};

export async function rewardRoutes(app: FastifyInstance, ctx: AppContext, fetchFn?: typeof fetch, sendCode?: CodeSender) {
  const S = ctx.cfg.APP_SECRET;
  const send = sendCode ?? makeCodeSender(ctx.cfg, fetchFn);
  const codeBody = z.object({ code: z.string().trim().min(1).max(10) });
  const managers = requireStaff(S, ["manager"]);
  const till = requireStaff(S, ["manager", "cashier", "waiter"]);
  const cashiers = requireStaff(S, ["manager", "cashier"]);

  // ---------------- coupons (managers) ----------------
  app.get("/api/coupons", { preHandler: till }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "coupons");
    const r = await ctx.db.query<CouponRow & { used: number }>(
      `SELECT c.*, (SELECT count(*)::int FROM coupon_redemptions r WHERE r.coupon_id=c.id AND r.status='used') AS used
         FROM coupons c WHERE c.tenant_id=$1 ORDER BY c.is_active DESC, c.created_at DESC`,
      [t.id],
    );
    return { coupons: r.rows.map(couponView) };
  });

  app.post("/api/coupons", { preHandler: managers }, async (req, reply) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "coupons");
    const v = parse(couponInput, req.body);
    try {
      const r = await ctx.db.query<CouponRow>(
        `INSERT INTO coupons (tenant_id, code, description, kind, value, min_order_paise, max_discount_paise, starts_at, ends_at,
                              max_uses, per_guest_limit, guest_can_apply, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [t.id, normalizeCode(v.code), v.description, v.kind, v.value, v.minOrderPaise, v.maxDiscountPaise, v.startsAt, v.endsAt,
          v.maxUses, v.perGuestLimit, v.guestCanApply, v.isActive],
      );
      reply.code(201);
      return couponView(r.rows[0]!);
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw conflict("There's already a coupon with that code");
      throw e;
    }
  });

  app.patch<{ Params: { id: string } }>("/api/coupons/:id", { preHandler: managers }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "coupons");
    const cur = (await ctx.db.query<CouponRow>("SELECT * FROM coupons WHERE tenant_id=$1 AND id=$2", [t.id, req.params.id])).rows[0];
    if (!cur) throw notFound("Coupon not found");
    const patch = parsePatch(couponFields, req.body) as Record<string, unknown>;
    // check the merged coupon as a whole (percent cap, dates in order)
    const merged = { ...couponView(cur), ...patch };
    parse(couponInput, {
      ...merged,
      startsAt: merged.startsAt ? new Date(merged.startsAt as string | Date).toISOString() : null,
      endsAt: merged.endsAt ? new Date(merged.endsAt as string | Date).toISOString() : null,
    });
    const sets: string[] = [];
    const vals: unknown[] = [t.id, cur.id];
    for (const [k, v] of Object.entries(patch)) {
      const col = COUPON_COLS[k];
      if (!col) continue;
      vals.push(k === "code" ? normalizeCode(String(v)) : v);
      sets.push(`${col}=$${vals.length}`);
    }
    if (!sets.length) return couponView(cur);
    try {
      const r = await ctx.db.query<CouponRow>(`UPDATE coupons SET ${sets.join(", ")} WHERE tenant_id=$1 AND id=$2 RETURNING *`, vals);
      return couponView(r.rows[0]!);
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw conflict("There's already a coupon with that code");
      throw e;
    }
  });

  app.delete<{ Params: { id: string } }>("/api/coupons/:id", { preHandler: managers }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "coupons");
    // keep history: a coupon that was ever used is switched off instead of deleted
    const used = await ctx.db.query("SELECT 1 FROM coupon_redemptions WHERE tenant_id=$1 AND coupon_id=$2 LIMIT 1", [t.id, req.params.id]);
    if (used.rowCount) {
      await ctx.db.query("UPDATE coupons SET is_active=false WHERE tenant_id=$1 AND id=$2", [t.id, req.params.id]);
      return { ok: true, archived: true };
    }
    const r = await ctx.db.query("DELETE FROM coupons WHERE tenant_id=$1 AND id=$2", [t.id, req.params.id]);
    if (!r.rowCount) throw notFound("Coupon not found");
    return { ok: true, archived: false };
  });

  // ---------------- discounts on an order (staff) ----------------
  app.post<{ Params: { id: string } }>("/api/orders/:id/coupon", { preHandler: till }, async (req) => {
    const { code } = parse(z.object({ code: z.string().trim().min(1).max(24) }), req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    await withTx(ctx.db, async (c) => {
      await applyCoupon(c, t, req.params.id, code, "staff");
      await publishOrder(ctx.bus, c, await lockOrder(c, t.id, req.params.id), "order.updated");
    });
    return getOrder(ctx.db, t.id, req.params.id);
  });

  app.delete<{ Params: { id: string } }>("/api/orders/:id/coupon", { preHandler: till }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    await withTx(ctx.db, async (c) => {
      await removeCoupon(c, t, req.params.id);
      await publishOrder(ctx.bus, c, await lockOrder(c, t.id, req.params.id), "order.updated");
    });
    return getOrder(ctx.db, t.id, req.params.id);
  });

  app.get<{ Params: { id: string } }>("/api/orders/:id/customer", { preHandler: till }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "loyalty");
    const o = await getOrder(ctx.db, t.id, req.params.id);
    return { customer: await customerForOrder(ctx.db, t, o), pointValuePaise: t.settings.loyalty.pointValuePaise, minRedeemPoints: t.settings.loyalty.minRedeemPoints };
  });

  // text the guest a code: they read it out to use points, which proves the number is theirs
  app.post<{ Params: { id: string } }>(
    "/api/orders/:id/loyalty/code",
    { preHandler: cashiers, config: { rateLimit: { max: 20, timeWindow: "10 minutes" } } },
    async (req) => {
      const t = await tenantById(ctx, req.staff!.tenantId);
      requireModule(t, "loyalty");
      const o = await getOrder(ctx.db, t.id, req.params.id);
      if (!o.customer_phone) throw badRequest("Add the guest's phone number to the order first");
      return { sent: true, ...(await sendLoyaltyCode(ctx.db, t, o.customer_phone, S, send)) };
    },
  );

  // check the guest's number without using points (they join loyalty at the till)
  app.post<{ Params: { id: string } }>(
    "/api/orders/:id/loyalty/verify",
    { preHandler: cashiers, config: { rateLimit: { max: 30, timeWindow: "10 minutes" } } },
    async (req) => {
      const { code } = parse(codeBody, req.body);
      const t = await tenantById(ctx, req.staff!.tenantId);
      requireModule(t, "loyalty");
      const o = await getOrder(ctx.db, t.id, req.params.id);
      if (!o.customer_phone) throw badRequest("Add the guest's phone number to the order first");
      const id = await checkLoyaltyCode(ctx.db, t, o.customer_phone, code, S);
      const cu = await withTx(ctx.db, (c) => consumeCode(c, t, o.customer_phone!, id, o.customer_name));
      return { verified: true, points: cu.points };
    },
  );

  app.post<{ Params: { id: string } }>("/api/orders/:id/loyalty", { preHandler: cashiers, config: { rateLimit: { max: 30, timeWindow: "10 minutes" } } }, async (req) => {
    const { points, code } = parse(z.object({ points: z.number().int().min(1).max(1_000_000), code: z.string().trim().min(1).max(10) }), req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "loyalty");
    const o = await getOrder(ctx.db, t.id, req.params.id);
    // say no before using up one of the guest's code tries
    if (o.payment_status !== "unpaid" || ["cancelled", "completed"].includes(o.status)) throw conflict("Payment has started on this order, so its discounts can't change");
    if (!o.customer_phone) throw badRequest("Add the guest's phone number to the order first");
    const codeId = await checkLoyaltyCode(ctx.db, t, o.customer_phone, code, S);
    await withTx(ctx.db, async (c) => {
      await redeemPoints(c, t, req.params.id, points, req.staff!.userId, codeId);
      await publishOrder(ctx.bus, c, await lockOrder(c, t.id, req.params.id), "order.updated");
    });
    return getOrder(ctx.db, t.id, req.params.id);
  });

  app.delete<{ Params: { id: string } }>("/api/orders/:id/loyalty", { preHandler: cashiers }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "loyalty");
    await withTx(ctx.db, async (c) => {
      await releasePoints(c, t, req.params.id, req.staff!.userId);
      await publishOrder(ctx.bus, c, await lockOrder(c, t.id, req.params.id), "order.updated");
    });
    return getOrder(ctx.db, t.id, req.params.id);
  });

  // ---------------- guests (loyalty) ----------------
  app.get("/api/customers", { preHandler: till }, async (req) => {
    const { q } = parse(z.object({ q: z.string().trim().max(60).optional() }), req.query);
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "loyalty");
    const vals: unknown[] = [t.id];
    let where = "tenant_id=$1";
    if (q) {
      const digits = q.replace(/\D/g, "");
      vals.push(`%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`);
      where += ` AND (name ILIKE $${vals.length}`;
      if (digits.length >= 3) {
        vals.push(`%${digits}%`);
        where += ` OR phone LIKE $${vals.length}`;
      }
      where += ")";
    }
    const r = await ctx.db.query<CustomerRow & { last_visit_at: Date | null }>(
      `SELECT * FROM customers WHERE ${where} ORDER BY last_visit_at DESC NULLS LAST LIMIT 200`,
      vals,
    );
    return {
      customers: r.rows.map((c) => ({ id: c.id, phone: c.phone, name: c.name, points: c.points, pendingPoints: c.pending_points, verified: Boolean(c.phone_verified_at), visits: c.visits, spentPaise: c.spent_paise, lastVisitAt: c.last_visit_at })),
    };
  });

  app.get<{ Params: { id: string } }>("/api/customers/:id", { preHandler: till }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "loyalty");
    const r = await ctx.db.query<CustomerRow & { first_visit_at: Date | null; last_visit_at: Date | null }>(
      "SELECT * FROM customers WHERE tenant_id=$1 AND id=$2",
      [t.id, req.params.id],
    );
    const c = r.rows[0];
    if (!c) throw notFound("Guest not found");
    const ledger = await ctx.db.query(
      `SELECT l.id, l.kind, l.points, l.note, l.created_at AS "createdAt", o.number AS "orderNumber", u.name AS "by"
         FROM loyalty_ledger l LEFT JOIN orders o ON o.id=l.order_id LEFT JOIN users u ON u.id=l.created_by
        WHERE l.tenant_id=$1 AND l.customer_id=$2 ORDER BY l.created_at DESC LIMIT 100`,
      [t.id, c.id],
    );
    return {
      id: c.id, phone: c.phone, name: c.name, points: c.points, pendingPoints: c.pending_points, verified: Boolean(c.phone_verified_at), visits: c.visits, spentPaise: c.spent_paise,
      firstVisitAt: c.first_visit_at, lastVisitAt: c.last_visit_at, ledger: ledger.rows,
    };
  });

  app.post<{ Params: { id: string } }>("/api/customers/:id/adjust", { preHandler: managers }, async (req) => {
    const v = parse(pointsAdjustInput, req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "loyalty");
    return withTx(ctx.db, async (c) => {
      const cu = (await c.query<CustomerRow>("SELECT * FROM customers WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [t.id, req.params.id])).rows[0];
      if (!cu) throw notFound("Guest not found");
      if (cu.points + v.points < 0) throw badRequest(`This guest has only ${cu.points} points`);
      await c.query("UPDATE customers SET points = points + $2 WHERE id=$1", [cu.id, v.points]);
      await c.query("INSERT INTO loyalty_ledger (tenant_id, customer_id, kind, points, note, created_by) VALUES ($1,$2,'adjust',$3,$4,$5)", [
        t.id, cu.id, v.points, v.note, req.staff!.userId,
      ]);
      return { points: cu.points + v.points };
    });
  });

  // ---------------- feedback (staff view) ----------------
  app.get("/api/feedback", { preHandler: managers }, async (req) => {
    const { days } = parse(z.object({ days: z.coerce.number().int().min(1).max(366).default(30) }), req.query);
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "feedback");
    const since = `now() - make_interval(days => $2)`;
    const sum = await ctx.db.query(
      `SELECT count(*)::int AS count, round(avg(rating), 2)::float AS rating, round(avg(food), 2)::float AS food,
              round(avg(service), 2)::float AS service, round(avg(ambience), 2)::float AS ambience,
              count(*) FILTER (WHERE rating <= 2)::int AS unhappy
         FROM feedback WHERE tenant_id=$1 AND created_at > ${since}`,
      [t.id, days],
    );
    const rows = await ctx.db.query(
      `SELECT f.id, f.rating, f.food, f.service, f.ambience, f.comment, f.created_at AS "createdAt",
              o.number AS "orderNumber", o.table_label AS "table", o.customer_name AS "customerName"
         FROM feedback f JOIN orders o ON o.id=f.order_id
        WHERE f.tenant_id=$1 AND f.created_at > ${since} ORDER BY f.created_at DESC LIMIT 200`,
      [t.id, days],
    );
    return { summary: sum.rows[0], feedback: rows.rows };
  });

  // ---------------- WhatsApp bill ----------------
  app.post<{ Params: { id: string } }>("/api/orders/:id/whatsapp", { preHandler: till }, async (req) => {
    const { phone } = parse(z.object({ phone: z.string().trim().max(20).optional() }), req.body ?? {});
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "whatsapp_bills");
    const o = await getOrder(ctx.db, t.id, req.params.id);
    const to = normalizePhone(phone || o.customer_phone || "");
    if (to.length < 10 || to.length > 15) throw badRequest("Add the guest's WhatsApp number first");
    if (phone && !o.customer_phone) await ctx.db.query("UPDATE orders SET customer_phone=$3 WHERE tenant_id=$1 AND id=$2", [t.id, o.id, phone]);
    const base = ctx.cfg.PUBLIC_URL.replace(/\/$/, "");
    const link = has(t, "invoices") && o.invoice_id ? `${base}/o/${o.public_token}/invoice` : `${base}/o/${o.public_token}`;
    const text = billMessage({ restaurant: t.name, number: o.number, total: formatINR(o.total_paise), link, name: o.customer_name });
    if (t.settings.whatsapp.mode === "link") {
      await ctx.db.query("INSERT INTO message_log (tenant_id, order_id, channel, to_phone, status, created_by) VALUES ($1,$2,'whatsapp_link',$3,'opened',$4)", [
        t.id, o.id, to, req.staff!.userId,
      ]);
      return { mode: "link", url: whatsappLink(to, text), text };
    }
    const res = await sendWhatsAppTemplate(ctx.cfg, to, text, fetchFn);
    await ctx.db.query(
      "INSERT INTO message_log (tenant_id, order_id, channel, to_phone, status, error, created_by) VALUES ($1,$2,'whatsapp_cloud',$3,$4,$5,$6)",
      [t.id, o.id, to, res.ok ? "sent" : "failed", res.error ?? null, req.staff!.userId],
    );
    if (!res.ok) throw conflict(res.error ?? "The bill wasn't sent");
    return { mode: "cloud", sent: true };
  });

  // ---------------- guests (public) ----------------
  app.post<{ Params: { slug: string } }>(
    "/api/public/r/:slug/coupons/check",
    { config: { rateLimit: { max: 15, timeWindow: "10 minutes" } } },
    async (req) => {
      const { code } = parse(z.object({ code: z.string().trim().min(1).max(24) }), req.body);
      const t = await tenantBySlug(ctx, req.params.slug);
      requireModule(t, "coupons");
      const r = await ctx.db.query<CouponRow>(
        `SELECT * FROM coupons WHERE tenant_id=$1 AND code=$2 AND is_active AND guest_can_apply
           AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at > now())`,
        [t.id, normalizeCode(code)],
      );
      const cp = r.rows[0];
      if (!cp) throw badRequest("That code isn't valid right now");
      return { code: cp.code, description: cp.description, kind: cp.kind, value: cp.value, minOrderPaise: cp.min_order_paise, maxDiscountPaise: cp.max_discount_paise };
    },
  );

  app.post<{ Params: { token: string } }>(
    "/api/public/orders/:token/coupon",
    { config: { rateLimit: { max: 10, timeWindow: "10 minutes" } } },
    async (req) => {
      const { code } = parse(z.object({ code: z.string().trim().min(1).max(24) }), req.body);
      const o = await getOrderByToken(ctx.db, req.params.token);
      const t = await tenantById(ctx, o.tenant_id);
      await withTx(ctx.db, async (c) => {
        await applyCoupon(c, t, o.id, code, "guest");
        await publishOrder(ctx.bus, c, await lockOrder(c, t.id, o.id), "order.updated");
      });
      const u = await getOrder(ctx.db, t.id, o.id);
      return { totalPaise: u.total_paise, discountPaise: u.discount_paise };
    },
  );

  app.post<{ Params: { token: string } }>(
    "/api/public/orders/:token/loyalty/code",
    { config: { rateLimit: { max: 5, timeWindow: "15 minutes" } } },
    async (req) => {
      const o = await getOrderByToken(ctx.db, req.params.token);
      const t = await tenantById(ctx, o.tenant_id);
      requireModule(t, "loyalty");
      if (!o.customer_phone) throw badRequest("This order has no phone number");
      return { sent: true, ...(await sendLoyaltyCode(ctx.db, t, o.customer_phone, S, send)) };
    },
  );

  app.post<{ Params: { token: string } }>(
    "/api/public/orders/:token/loyalty/verify",
    { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } },
    async (req) => {
      const { code } = parse(codeBody, req.body);
      const o = await getOrderByToken(ctx.db, req.params.token);
      const t = await tenantById(ctx, o.tenant_id);
      requireModule(t, "loyalty");
      if (!o.customer_phone) throw badRequest("This order has no phone number");
      const id = await checkLoyaltyCode(ctx.db, t, o.customer_phone, code, S);
      const cu = await withTx(ctx.db, (c) => consumeCode(c, t, o.customer_phone!, id, o.customer_name));
      return { verified: true, points: cu.points };
    },
  );

  app.post<{ Params: { token: string } }>(
    "/api/public/orders/:token/feedback",
    { config: { rateLimit: { max: 10, timeWindow: "10 minutes" } } },
    async (req, reply) => {
      const v = parse(feedbackInput, req.body);
      const o = await getOrderByToken(ctx.db, req.params.token);
      const t = await tenantById(ctx, o.tenant_id);
      requireModule(t, "feedback");
      const done = o.payment_status === "paid" || ["served", "completed"].includes(o.status);
      if (!done || o.status === "cancelled") throw conflict("You can rate your visit once your food has been served");
      const r = await ctx.db.query(
        `INSERT INTO feedback (tenant_id, order_id, rating, food, service, ambience, comment) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (order_id) DO NOTHING RETURNING id`,
        [t.id, o.id, v.rating, v.food ?? null, v.service ?? null, v.ambience ?? null, v.comment],
      );
      if (!r.rowCount) throw conflict("You've already rated this visit. Thank you!");
      reply.code(201);
      const reviewUrl = v.rating >= 4 && t.settings.feedback.reviewUrl ? t.settings.feedback.reviewUrl : null;
      return { ok: true, reviewUrl };
    },
  );
}
