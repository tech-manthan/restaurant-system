import type { PaymentMethod } from "@parosa/shared";
import type { PoolClient } from "pg";
import type { AppContext } from "../context";
import { withTx } from "../db";
import { badRequest, conflict, notFound } from "../errors";
import { has, requireModule, type Tenant } from "../tenant";
import { issueInvoice } from "./invoices";
import { getOrder, markOrderPaid, publishOrder, type OrderRow } from "./orders";
import type { SplitRow } from "./splits";

/** A guest's online payment that hasn't finished after this long is treated as abandoned. */
const STALE_ONLINE_MS = 10 * 60_000;

async function lockSplit(c: PoolClient, tenantId: string, orderId: string, splitId: string): Promise<SplitRow> {
  const r = await c.query<SplitRow>("SELECT * FROM bill_splits WHERE tenant_id=$1 AND order_id=$2 AND id=$3 FOR UPDATE", [tenantId, orderId, splitId]);
  if (!r.rows[0]) throw notFound("That part of the bill wasn't found");
  return r.rows[0];
}

/**
 * Mark the whole order paid once every part of a split is paid, and issue the
 * invoice. Returns the order when this call is the one that finished it.
 */
async function finishIfAllPaid(c: PoolClient, t: Tenant, orderId: string): Promise<OrderRow | null> {
  const r = await c.query<{ open: number }>("SELECT count(*)::int AS open FROM bill_splits WHERE order_id=$1 AND status<>'paid'", [orderId]);
  if (r.rows[0]!.open > 0) return null;
  const methods = await c.query<{ payment_method: string }>("SELECT DISTINCT payment_method FROM bill_splits WHERE order_id=$1", [orderId]);
  const method = (methods.rows.length === 1 ? methods.rows[0]!.payment_method : "split") as PaymentMethod;
  return markOrderPaid(c, t.id, orderId, method);
}

/** Create a gateway order for a guest/online payment of an unpaid order, or of one part of a split bill. */
export async function startOnlinePayment(ctx: AppContext, t: Tenant, orderId: string, splitId?: string) {
  requireModule(t, "online_payments");
  if (splitId) requireModule(t, "split_bills");
  const provider = ctx.payments(t);
  if (!provider) throw conflict("Online payments are not set up for this restaurant yet. Please pay at the counter.");
  const o = await getOrder(ctx.db, t.id, orderId);
  if (o.payment_status === "paid") throw conflict("This order is already paid");
  if (o.status === "cancelled") throw conflict("This order was cancelled");

  // Work out the amount on the server; the guest never sends one.
  let amountPaise = o.total_paise;
  let label = "";
  if (splitId) {
    const s = (await ctx.db.query<SplitRow>("SELECT * FROM bill_splits WHERE tenant_id=$1 AND order_id=$2 AND id=$3", [t.id, o.id, splitId])).rows[0];
    if (!s) throw notFound("That part of the bill wasn't found");
    if (s.status === "paid") throw conflict("This part of the bill is already paid");
    amountPaise = s.amount_paise;
    label = ` (${s.label})`;
  } else {
    const parts = await ctx.db.query("SELECT 1 FROM bill_splits WHERE order_id=$1", [o.id]);
    if (parts.rowCount) throw conflict("This bill is split. Please pay your part.");
  }
  if (amountPaise <= 0) throw conflict("Nothing to pay");

  const checkout = await provider.createOrder({
    amountPaise,
    receipt: `${t.slug}-${o.number}${splitId ? "-s" : ""}`.slice(0, 40),
    notes: { tenant: t.slug, order: o.id, ...(splitId ? { split: splitId } : {}) },
  });
  await withTx(ctx.db, async (c) => {
    await c.query(
      `INSERT INTO payments (tenant_id, order_id, provider, method, amount_paise, status, provider_order_id, split_id)
       VALUES ($1,$2,$3,'online',$4,'created',$5,$6)`,
      [t.id, o.id, provider.name, checkout.amountPaise, checkout.providerOrderId, splitId ?? null],
    );
    if (splitId) await c.query("UPDATE bill_splits SET status='pending' WHERE id=$1 AND status='open'", [splitId]);
    else await c.query("UPDATE orders SET payment_status='pending', updated_at=now() WHERE id=$1 AND payment_status='unpaid'", [o.id]);
  });
  return {
    ...checkout,
    restaurantName: (t.settings.branding.displayName || t.name) + label,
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
    const pr = await c.query<{ id: string; order_id: string; status: string; amount_paise: number; split_id: string | null }>(
      "SELECT id, order_id, status, amount_paise, split_id FROM payments WHERE tenant_id=$1 AND provider_order_id=$2 FOR UPDATE",
      [t.id, providerOrderId],
    );
    const p = pr.rows[0];
    if (!p) throw notFound("Payment not found");
    if (amountPaise !== undefined && amountPaise !== p.amount_paise) throw badRequest("Payment amount does not match the order");
    if (p.status !== "captured") {
      await c.query("UPDATE payments SET status='captured', provider_payment_id=$2, updated_at=now() WHERE id=$1", [p.id, paymentId]);
    }
    let paid: OrderRow | null;
    if (p.split_id) {
      await c.query("UPDATE bill_splits SET status='paid', payment_method='online', paid_at=coalesce(paid_at, now()) WHERE id=$1", [p.split_id]);
      paid = await finishIfAllPaid(c, t, p.order_id);
    } else {
      paid = await markOrderPaid(c, t.id, p.order_id, "online");
    }
    if (paid && has(t, "invoices")) await issueInvoice(c, t, p.order_id);
    const o = paid ?? (await c.query<OrderRow>("SELECT * FROM orders WHERE id=$1", [p.order_id])).rows[0]!;
    await publishOrder(ctx.bus, c, o, paid ? "order.paid" : "order.updated");
    return o;
  });
}

export async function failOnlinePayment(ctx: AppContext, t: Tenant, providerOrderId: string): Promise<void> {
  await withTx(ctx.db, async (c) => {
    const r = await c.query<{ order_id: string; split_id: string | null }>(
      "UPDATE payments SET status='failed', updated_at=now() WHERE tenant_id=$1 AND provider_order_id=$2 AND status='created' RETURNING order_id, split_id",
      [t.id, providerOrderId],
    );
    const p = r.rows[0];
    if (!p) return;
    if (p.split_id) await c.query("UPDATE bill_splits SET status='open' WHERE id=$1 AND status='pending'", [p.split_id]);
    else await c.query("UPDATE orders SET payment_status='unpaid', updated_at=now() WHERE id=$1 AND payment_status='pending'", [p.order_id]);
  });
}

/** Cash, card machine or UPI QR at the counter, recorded by staff. With splitId, pays one part of a split bill. */
export async function recordCounterPayment(ctx: AppContext, t: Tenant, orderId: string, method: PaymentMethod, userId: string, splitId?: string) {
  if (splitId) requireModule(t, "split_bills");
  return withTx(ctx.db, async (c) => {
    const or = await c.query<OrderRow>("SELECT * FROM orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [t.id, orderId]);
    const o = or.rows[0];
    if (!o) throw notFound("Order not found");
    if (o.status === "cancelled") throw conflict("This order was cancelled");
    if (o.payment_status === "paid") throw conflict("This order is already paid");

    let amount = o.total_paise;
    if (splitId) {
      const s = await lockSplit(c, t.id, o.id, splitId);
      if (s.status === "paid") throw conflict("This part of the bill is already paid");
      if (s.status === "pending") await releaseStaleOnline(c, t.id, o.id, splitId);
      amount = s.amount_paise;
    } else {
      const parts = await c.query<{ status: string }>("SELECT status FROM bill_splits WHERE order_id=$1", [o.id]);
      if (parts.rows.some((p) => p.status !== "open")) throw conflict("Part of this bill is already paid. Take payment for the remaining parts.");
      if (parts.rowCount) await c.query("DELETE FROM bill_splits WHERE order_id=$1", [o.id]);
      if (o.payment_status === "pending") await releaseStaleOnline(c, t.id, o.id, null);
    }

    await c.query(
      `INSERT INTO payments (tenant_id, order_id, provider, method, amount_paise, status, recorded_by, split_id)
       VALUES ($1,$2,'counter',$3,$4,'captured',$5,$6)`,
      [t.id, o.id, method, amount, userId, splitId ?? null],
    );
    let paid: OrderRow | null;
    if (splitId) {
      await c.query("UPDATE bill_splits SET status='paid', payment_method=$2, paid_at=now() WHERE id=$1", [splitId, method]);
      paid = await finishIfAllPaid(c, t, o.id);
    } else {
      paid = await markOrderPaid(c, t.id, o.id, method);
    }
    const invoice = paid && has(t, "invoices") ? await issueInvoice(c, t, o.id) : null;
    const now = paid ?? (await c.query<OrderRow>("SELECT * FROM orders WHERE id=$1", [o.id])).rows[0]!;
    await publishOrder(ctx.bus, c, now, paid ? "order.paid" : "order.updated");
    return { order: now, invoice };
  });
}

/**
 * A guest started paying online but the payment is still open. If it is old
 * enough to be abandoned, close it so staff can take the money; if it is
 * recent, refuse, because the guest may still finish and pay twice.
 */
async function releaseStaleOnline(c: PoolClient, tenantId: string, orderId: string, splitId: string | null) {
  const open = await c.query<{ id: string; created_at: Date }>(
    `SELECT id, created_at FROM payments WHERE tenant_id=$1 AND order_id=$2 AND status='created'
       AND split_id IS NOT DISTINCT FROM $3 FOR UPDATE`,
    [tenantId, orderId, splitId],
  );
  if (open.rows.some((p) => Date.now() - new Date(p.created_at).getTime() < STALE_ONLINE_MS)) {
    throw conflict("The guest is paying online right now. Wait a few minutes before taking this at the counter.");
  }
  await c.query("UPDATE payments SET status='failed', updated_at=now() WHERE id = ANY($1::uuid[])", [open.rows.map((p) => p.id)]);
}
