import type { FastifyInstance } from "fastify";
import { callInput, normalizePhone, publicReservationInput, placeOrderInput } from "@parosa/shared";
import { z } from "zod";
import { tenantById, tenantBySlug, type AppContext } from "../context";
import { nextCounter, withTx } from "../db";
import { callEvent, guestView as liveGuestView, reservationEvent } from "../events";
import { randomToken } from "../security";
import { listSplits } from "../services/splits";
import { assertTableFree } from "./floor";
import { badRequest, conflict, forbidden, notFound } from "../errors";
import { MockProvider } from "../payments";
import { streamEvents } from "../sse";
import { captureOnlinePayment, failOnlinePayment, startOnlinePayment } from "../services/payments";
import { getInvoice } from "../services/invoices";
import { getOrderByToken, placeOrder, publishOrder, type OrderWithItems } from "../services/orders";
import { has, publicTenant, requireModule } from "../tenant";
import { parse } from "../validate";
import { loadMenu } from "./menu";

/** What a guest may see of their own order. */
function guestView(o: OrderWithItems) {
  return {
    id: o.id,
    number: o.number,
    token: o.public_token,
    status: o.status,
    paymentStatus: o.payment_status,
    paymentMethod: o.payment_method,
    table: o.table_label,
    orderType: o.order_type,
    customerName: o.customer_name,
    grossPaise: o.gross_paise,
    discountPaise: o.discount_paise,
    subtotalPaise: o.subtotal_paise,
    taxPaise: o.tax_paise,
    roundOffPaise: o.round_off_paise,
    totalPaise: o.total_paise,
    createdAt: o.created_at,
    hasInvoice: Boolean(o.invoice_id),
    items: o.items.map((i) => ({ name: i.name, qty: i.qty, addons: i.addons.map((a) => a.name), totalPaise: i.total_paise, isVeg: i.is_veg, notes: i.notes })),
  };
}

export async function publicRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get<{ Params: { slug: string } }>("/api/public/r/:slug", async (req) => publicTenant(await tenantBySlug(ctx, req.params.slug)));

  // the restaurant's own one-page website
  app.get<{ Params: { slug: string } }>("/api/public/r/:slug/site", async (req) => {
    const t = await tenantBySlug(ctx, req.params.slug);
    const w = t.settings.website;
    if (!has(t, "website_builder") || !w.enabled) throw notFound("This restaurant doesn't have a website here");
    const menu = w.show.menu ? await loadMenu(ctx.db, t.id, { publicOnly: true }) : { categories: [], items: [] };
    return {
      restaurant: publicTenant(t),
      site: w,
      menu: {
        categories: (menu.categories as { id: string; name: string }[]).map((c) => ({ id: c.id, name: c.name })),
        items: (menu.items as { id: string; category_id: string | null; name: string; description: string; price_paise: number; is_veg: boolean; is_available: boolean; image_url: string }[])
          .map((i) => ({ id: i.id, categoryId: i.category_id, name: i.name, description: i.description, pricePaise: i.price_paise, isVeg: i.is_veg, isAvailable: i.is_available, imageUrl: /^https:\/\//.test(i.image_url) ? i.image_url : "" })),
      },
      canOrder: w.show.order && has(t, "qr_ordering") && t.settings.ordering.acceptingOrders,
      canBook: w.show.reservations && has(t, "reservations") && t.settings.reservations.allowOnline,
    };
  });

  app.get<{ Params: { slug: string } }>("/api/public/r/:slug/menu", async (req) => {
    const t = await tenantBySlug(ctx, req.params.slug);
    const menu = await loadMenu(ctx.db, t.id, { publicOnly: true });
    return { restaurant: publicTenant(t), ...menu, defaultTaxRateBp: t.settings.tax.defaultRateBp };
  });

  app.get<{ Params: { slug: string; token: string } }>("/api/public/r/:slug/tables/:token", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const t = await tenantBySlug(ctx, req.params.slug);
    const r = await ctx.db.query("SELECT label, seats FROM dining_tables WHERE tenant_id=$1 AND qr_token=$2 AND is_active", [t.id, req.params.token]);
    if (!r.rows[0]) throw notFound("This table QR code is no longer valid. Please ask the staff for help.");
    return r.rows[0];
  });

  app.post<{ Params: { slug: string } }>(
    "/api/public/r/:slug/orders",
    { config: { rateLimit: { max: 30, timeWindow: "10 minutes" } } },
    async (req, reply) => {
      const t = await tenantBySlug(ctx, req.params.slug);
      requireModule(t, "qr_ordering");
      if (!t.settings.ordering.acceptingOrders) throw conflict("The restaurant isn't taking online orders right now");
      const input = parse(placeOrderInput.omit({ tableId: true }), req.body);
      const prepay = t.settings.ordering.requirePrepay && has(t, "online_payments");
      if (!prepay && !t.settings.ordering.allowPayLater && !has(t, "online_payments")) throw conflict("Online ordering isn't set up yet");
      const order = await withTx(ctx.db, async (c) => {
        const o = await placeOrder(c, t, input, { source: "qr", requirePrepay: prepay });
        await publishOrder(ctx.bus, c, o, "order.created");
        return o;
      });
      reply.code(201);
      return { ...guestView(order), mustPayNow: prepay };
    },
  );

  app.get<{ Params: { token: string } }>("/api/public/orders/:token", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const o = await getOrderByToken(ctx.db, req.params.token);
    const t = await tenantById(ctx, o.tenant_id);
    const splits = has(t, "split_bills")
      ? (await listSplits(ctx.db, t.id, o.id)).map((s) => ({ id: s.id, label: s.label, amountPaise: s.amount_paise, status: s.status, items: s.items.map((i) => ({ name: i.name, qty: i.qty })) }))
      : [];
    let feedback: { given: boolean; reviewUrl: string | null } | null = null;
    if (has(t, "feedback")) {
      const f = await ctx.db.query<{ rating: number }>("SELECT rating FROM feedback WHERE order_id=$1", [o.id]);
      const rating = f.rows[0]?.rating;
      feedback = { given: rating != null, reviewUrl: rating != null && rating >= 4 && t.settings.feedback.reviewUrl ? t.settings.feedback.reviewUrl : null };
    }
    let pointsEarned: number | null = null;
    let phoneToVerify = false;
    if (has(t, "loyalty")) {
      const p = await ctx.db.query<{ n: number | null }>("SELECT sum(points)::int AS n FROM loyalty_ledger WHERE order_id=$1 AND kind IN ('earn','reverse_earn')", [o.id]);
      pointsEarned = p.rows[0]?.n ?? null;
      if (o.customer_phone) {
        const v = await ctx.db.query<{ phone_verified_at: Date | null }>("SELECT phone_verified_at FROM customers WHERE tenant_id=$1 AND phone=$2", [t.id, normalizePhone(o.customer_phone)]);
        // the guest's points wait until they check their number with a text code
        phoneToVerify = !v.rows[0]?.phone_verified_at;
      }
    }
    return { order: guestView(o), restaurant: publicTenant(t), splits, feedback, pointsEarned, phoneToVerify, couponsOn: has(t, "coupons") };
  });

  app.get<{ Params: { token: string } }>("/api/public/orders/:token/stream", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const o = await getOrderByToken(ctx.db, req.params.token);
    streamEvents(req, reply, ctx.bus, (e) => e.orderId === o.id, liveGuestView);
  });

  app.post<{ Params: { token: string } }>("/api/public/orders/:token/pay", { config: { rateLimit: { max: 20, timeWindow: "10 minutes" } } }, async (req) => {
    const { splitId } = parse(z.object({ splitId: z.uuid().optional() }), req.body ?? {});
    const o = await getOrderByToken(ctx.db, req.params.token);
    const t = await tenantById(ctx, o.tenant_id);
    return startOnlinePayment(ctx, t, o.id, splitId);
  });

  const verifyInput = z.object({
    razorpay_order_id: z.string().min(1).max(100),
    razorpay_payment_id: z.string().min(1).max(100),
    razorpay_signature: z.string().min(1).max(200),
  });

  app.post<{ Params: { token: string } }>("/api/public/orders/:token/pay/verify", async (req) => {
    const v = parse(verifyInput, req.body);
    const o = await getOrderByToken(ctx.db, req.params.token);
    const t = await tenantById(ctx, o.tenant_id);
    const provider = ctx.payments(t);
    if (!provider) throw conflict("Online payments are not set up");
    // the gateway order must belong to this guest's order
    const p = await ctx.db.query("SELECT 1 FROM payments WHERE tenant_id=$1 AND order_id=$2 AND provider_order_id=$3", [t.id, o.id, v.razorpay_order_id]);
    if (!p.rowCount) throw notFound("Payment not found for this order");
    if (!provider.verifyPayment({ providerOrderId: v.razorpay_order_id, paymentId: v.razorpay_payment_id, signature: v.razorpay_signature })) {
      throw forbidden("Payment could not be verified");
    }
    await captureOnlinePayment(ctx, t, v.razorpay_order_id, v.razorpay_payment_id);
    return { order: guestView(await getOrderByToken(ctx.db, req.params.token)) };
  });

  app.post<{ Params: { token: string } }>("/api/public/orders/:token/pay/cancel", async (req) => {
    const { razorpay_order_id } = parse(z.object({ razorpay_order_id: z.string().min(1).max(100) }), req.body);
    const o = await getOrderByToken(ctx.db, req.params.token);
    const t = await tenantById(ctx, o.tenant_id);
    const p = await ctx.db.query("SELECT 1 FROM payments WHERE tenant_id=$1 AND order_id=$2 AND provider_order_id=$3", [t.id, o.id, razorpay_order_id]);
    if (!p.rowCount) throw notFound("Payment not found for this order");
    await failOnlinePayment(ctx, t, razorpay_order_id);
    return { ok: true };
  });

  // Simulated checkout for local testing. Exists only with PAYMENTS_MODE=mock.
  if (ctx.cfg.PAYMENTS_MODE === "mock") {
    app.post<{ Params: { token: string } }>("/api/public/orders/:token/pay/mock-complete", async (req) => {
      const { razorpay_order_id } = parse(z.object({ razorpay_order_id: z.string().min(1).max(100) }), req.body);
      const o = await getOrderByToken(ctx.db, req.params.token);
      const t = await tenantById(ctx, o.tenant_id);
      const provider = ctx.payments(t);
      if (!(provider instanceof MockProvider)) throw forbidden("Mock payments are off");
      const v = provider.complete(razorpay_order_id);
      return { razorpay_order_id: v.providerOrderId, razorpay_payment_id: v.paymentId, razorpay_signature: v.signature };
    });
  }

  // ---------- call a waiter from the table QR page ----------
  app.post<{ Params: { slug: string; token: string } }>(
    "/api/public/r/:slug/tables/:token/call",
    { config: { rateLimit: { max: 12, timeWindow: "10 minutes" } } },
    async (req, reply) => {
      const t = await tenantBySlug(ctx, req.params.slug);
      requireModule(t, "tables_waiter");
      const { kind } = parse(callInput, req.body ?? {});
      const tb = await ctx.db.query<{ id: string; label: string }>("SELECT id, label FROM dining_tables WHERE tenant_id=$1 AND qr_token=$2 AND is_active", [t.id, req.params.token]);
      if (!tb.rows[0]) throw notFound("This table QR code is no longer valid. Please ask the staff for help.");
      // One live call of each kind per table: pressing again doesn't page staff twice.
      const r = await ctx.db.query<{ id: string; status: string }>(
        `INSERT INTO waiter_calls (tenant_id, table_id, kind) VALUES ($1,$2,$3)
         ON CONFLICT (table_id, kind) WHERE status <> 'resolved' DO NOTHING RETURNING id, status`,
        [t.id, tb.rows[0].id, kind],
      );
      if (r.rows[0]) {
        await ctx.bus.publish(ctx.db, callEvent(t.id, tb.rows[0].label, kind));
        reply.code(201);
        return { kind, status: "open" };
      }
      const cur = await ctx.db.query<{ status: string }>("SELECT status FROM waiter_calls WHERE table_id=$1 AND kind=$2 AND status<>'resolved'", [tb.rows[0].id, kind]);
      return { kind, status: cur.rows[0]?.status ?? "open" };
    },
  );

  // ---------- reservations from the restaurant page ----------
  app.post<{ Params: { slug: string } }>(
    "/api/public/r/:slug/reservations",
    { config: { rateLimit: { max: 10, timeWindow: "30 minutes" } } },
    async (req, reply) => {
      const t = await tenantBySlug(ctx, req.params.slug);
      requireModule(t, "reservations");
      const cfg = t.settings.reservations;
      if (!cfg.allowOnline) throw forbidden("This restaurant takes bookings by phone");
      const input = parse(publicReservationInput, req.body);
      if (input.partySize > cfg.maxPartySize) throw badRequest(`For groups over ${cfg.maxPartySize}, please call the restaurant`);
      const startsAt = new Date(input.startsAt);
      const now = Date.now();
      if (startsAt.getTime() < now + 15 * 60_000) throw badRequest("Please pick a time at least 15 minutes from now");
      if (startsAt.getTime() > now + cfg.maxDaysAhead * 86_400_000) throw badRequest(`Bookings open ${cfg.maxDaysAhead} days ahead`);
      const token = randomToken(12);
      const number = await withTx(ctx.db, async (c) => {
        const n = await nextCounter(c, t.id, "reservation");
        await c.query(
          `INSERT INTO reservations (tenant_id, number, guest_name, phone, party_size, starts_at, duration_min, status, source, notes, public_token)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'requested','online',$8,$9)`,
          [t.id, n, input.guestName, input.phone, input.partySize, startsAt, cfg.durationMin, input.notes, token],
        );
        return n;
      });
      await ctx.bus.publish(ctx.db, reservationEvent(t.id, "reservation.requested", input.partySize));
      reply.code(201);
      return { number, token, status: "requested" };
    },
  );

  app.get<{ Params: { token: string } }>("/api/public/reservations/:token", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const r = await ctx.db.query(
      `SELECT r.tenant_id, r.number, r.guest_name, r.party_size, r.starts_at, r.status FROM reservations r WHERE r.public_token=$1`,
      [req.params.token],
    );
    const row = r.rows[0] as { tenant_id: string } | undefined;
    if (!row) throw notFound("Booking not found");
    const t = await tenantById(ctx, row.tenant_id);
    const { tenant_id: _omit, ...rest } = row;
    return { reservation: rest, restaurant: publicTenant(t) };
  });

  app.post<{ Params: { token: string } }>("/api/public/reservations/:token/cancel", async (req) => {
    const r = await ctx.db.query<{ tenant_id: string; status: string; party_size: number }>(
      `UPDATE reservations SET status='cancelled', updated_at=now() WHERE public_token=$1 AND status IN ('requested','booked') RETURNING tenant_id, status, party_size`,
      [req.params.token],
    );
    if (!r.rows[0]) throw conflict("This booking can't be cancelled online any more");
    await ctx.bus.publish(ctx.db, reservationEvent(r.rows[0].tenant_id, "reservation.cancelled", r.rows[0].party_size));
    return { status: "cancelled" };
  });

  // ---------- waitlist position ----------
  app.get<{ Params: { token: string } }>("/api/public/waitlist/:token", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const r = await ctx.db.query<{ id: string; tenant_id: string; guest_name: string; party_size: number; status: string; quoted_min: number; created_at: Date }>(
      "SELECT id, tenant_id, guest_name, party_size, status, quoted_min, created_at FROM waitlist WHERE public_token=$1",
      [req.params.token],
    );
    const w = r.rows[0];
    if (!w) throw notFound("Not on the waitlist");
    const ahead = await ctx.db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM waitlist WHERE tenant_id=$1 AND status IN ('waiting','notified') AND created_at < $2",
      [w.tenant_id, w.created_at],
    );
    const t = await tenantById(ctx, w.tenant_id);
    return {
      entry: { guestName: w.guest_name, partySize: w.party_size, status: w.status, quotedMin: w.quoted_min, joinedAt: w.created_at, ahead: ahead.rows[0]!.n },
      restaurant: publicTenant(t),
    };
  });

  app.get<{ Params: { token: string } }>("/api/public/orders/:token/invoice", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const o = await getOrderByToken(ctx.db, req.params.token);
    if (!o.invoice_id) throw notFound("No invoice yet");
    // the bill itself, without the restaurant's internal ids
    const inv = await getInvoice(ctx.db, o.tenant_id, o.invoice_id);
    return { invoice_no: inv.invoice_no, issued_at: inv.issued_at, total_paise: inv.total_paise, data: inv.data };
  });
}
