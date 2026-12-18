import type { PaymentMethod } from "@parosa/shared";
import type { AppContext } from "../context";
import { withTx } from "../db";
import { badRequest, conflict, notFound } from "../errors";
import { has, requireModule, type Tenant } from "../tenant";
import { issueInvoice } from "./invoices";
import { getOrder, markOrderPaid, publishOrder, type OrderRow } from "./orders";

/** Create a gateway order for a guest/online payment of an unpaid order. */
export async function startOnlinePayment(ctx: AppContext, t: Tenant, orderId: string) {
  requireModule(t, "online_payments");
  const provider = ctx.payments(t);
  if (!provider) throw conflict("Online payments are not set up for this restaurant yet. Please pay at the counter.");
  const o = await getOrder(ctx.db, t.id, orderId);
  if (o.payment_status === "paid") throw conflict("This order is already paid");
  if (o.status === "cancelled") throw conflict("This order was cancelled");
  const checkout = await provider.createOrder({
    amountPaise: o.total_paise,
    receipt: `${t.slug}-${o.number}`,
    notes: { tenant: t.slug, order: o.id },
  });
  await withTx(ctx.db, async (c) => {
    await c.query(
      `INSERT INTO payments (tenant_id, order_id, provider, method, amount_paise, status, provider_order_id)
       VALUES ($1,$2,$3,'online',$4,'created',$5)`,
      [t.id, o.id, provider.name, checkout.amountPaise, checkout.providerOrderId],
    );
    await c.query("UPDATE orders SET payment_status='pending', updated_at=now() WHERE id=$1 AND payment_status='unpaid'", [o.id]);
  });
  return {
    ...checkout,
    restaurantName: t.settings.branding.displayName || t.name,
    orderNumber: o.number,
    prefill: { name: o.customer_name ?? "", contact: o.customer_phone ?? "" },
    themeColor: t.settings.branding.primaryColor,
  };
}

/**
 * Record a captured gateway payment (from the browser callback or the webhook).
 * Idempotent: a second call for the same payment changes nothing.
 */
export async function captureOnlinePayment(
  ctx: AppContext,
  t: Tenant,
  providerOrderId: string,
  paymentId: string,
  amountPaise?: number,
): Promise<OrderRow> {
  return withTx(ctx.db, async (c) => {
    const pr = await c.query<{ id: string; order_id: string; status: string; amount_paise: number }>(
      "SELECT id, order_id, status, amount_paise FROM payments WHERE tenant_id=$1 AND provider_order_id=$2 FOR UPDATE",
      [t.id, providerOrderId],
    );
    const p = pr.rows[0];
    if (!p) throw notFound("Payment not found");
    if (amountPaise !== undefined && amountPaise !== p.amount_paise) throw badRequest("Payment amount does not match the order");
    if (p.status !== "captured") {
      await c.query("UPDATE payments SET status='captured', provider_payment_id=$2, updated_at=now() WHERE id=$1", [p.id, paymentId]);
    }
    const paid = await markOrderPaid(c, t.id, p.order_id, "online");
    if (has(t, "invoices")) await issueInvoice(c, t, p.order_id);
    const o = paid ?? (await c.query<OrderRow>("SELECT * FROM orders WHERE id=$1", [p.order_id])).rows[0]!;
    if (paid) await publishOrder(ctx.bus, c, paid, "order.paid");
    return o;
  });
}

export async function failOnlinePayment(ctx: AppContext, t: Tenant, providerOrderId: string): Promise<void> {
  await withTx(ctx.db, async (c) => {
    const r = await c.query<{ order_id: string }>(
      "UPDATE payments SET status='failed', updated_at=now() WHERE tenant_id=$1 AND provider_order_id=$2 AND status='created' RETURNING order_id",
      [t.id, providerOrderId],
    );
    if (r.rows[0]) {
      await c.query("UPDATE orders SET payment_status='unpaid', updated_at=now() WHERE id=$1 AND payment_status='pending'", [r.rows[0].order_id]);
    }
  });
}

/** Cash, card machine or UPI QR at the counter, recorded by staff. */
export async function recordCounterPayment(ctx: AppContext, t: Tenant, orderId: string, method: PaymentMethod, userId: string) {
  return withTx(ctx.db, async (c) => {
    const or = await c.query<OrderRow>("SELECT * FROM orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [t.id, orderId]);
    const o = or.rows[0];
    if (!o) throw notFound("Order not found");
    if (o.status === "cancelled") throw conflict("This order was cancelled");
    if (o.payment_status === "paid") throw conflict("This order is already paid");
    await c.query(
      `INSERT INTO payments (tenant_id, order_id, provider, method, amount_paise, status, recorded_by)
       VALUES ($1,$2,'counter',$3,$4,'captured',$5)`,
      [t.id, o.id, method, o.total_paise, userId],
    );
    const paid = (await markOrderPaid(c, t.id, o.id, method))!;
    const invoice = has(t, "invoices") ? await issueInvoice(c, t, o.id) : null;
    await publishOrder(ctx.bus, c, paid, "order.paid");
    return { order: paid, invoice };
  });
}
