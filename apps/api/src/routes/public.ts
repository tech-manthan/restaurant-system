import type { FastifyInstance } from "fastify";
import { placeOrderInput } from "@parosa/shared";
import { z } from "zod";
import { tenantById, tenantBySlug, type AppContext } from "../context";
import { withTx } from "../db";
import { conflict, forbidden, notFound } from "../errors";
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

  app.get<{ Params: { slug: string } }>("/api/public/r/:slug/menu", async (req) => {
    const t = await tenantBySlug(ctx, req.params.slug);
    const menu = await loadMenu(ctx.db, t.id, { publicOnly: true });
    return { restaurant: publicTenant(t), ...menu, defaultTaxRateBp: t.settings.tax.defaultRateBp };
  });

  app.get<{ Params: { slug: string; token: string } }>("/api/public/r/:slug/tables/:token", async (req) => {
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

  app.get<{ Params: { token: string } }>("/api/public/orders/:token", async (req) => {
    const o = await getOrderByToken(ctx.db, req.params.token);
    const t = await tenantById(ctx, o.tenant_id);
    return { order: guestView(o), restaurant: publicTenant(t) };
  });

  app.get<{ Params: { token: string } }>("/api/public/orders/:token/stream", async (req, reply) => {
    const o = await getOrderByToken(ctx.db, req.params.token);
    streamEvents(req, reply, ctx.bus, (e) => e.orderId === o.id, (e) => ({ status: e.status, paymentStatus: e.paymentStatus }));
  });

  app.post<{ Params: { token: string } }>("/api/public/orders/:token/pay", { config: { rateLimit: { max: 20, timeWindow: "10 minutes" } } }, async (req) => {
    const o = await getOrderByToken(ctx.db, req.params.token);
    const t = await tenantById(ctx, o.tenant_id);
    return startOnlinePayment(ctx, t, o.id);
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

  app.get<{ Params: { token: string } }>("/api/public/orders/:token/invoice", async (req) => {
    const o = await getOrderByToken(ctx.db, req.params.token);
    if (!o.invoice_id) throw notFound("No invoice yet");
    return getInvoice(ctx.db, o.tenant_id, o.invoice_id);
  });
}
