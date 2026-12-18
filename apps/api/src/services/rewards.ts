import {
  computeBill,
  couponDiscount,
  formatINR,
  maxRedeemable,
  normalizeCode,
  normalizePhone,
  pointsEarned,
  type CouponKind,
} from "@parosa/shared";
import type { PoolClient } from "pg";
import { badRequest, conflict, notFound } from "../errors";
import { has, requireModule, type Tenant } from "../tenant";
import { issueInvoice, type InvoiceRow } from "./invoices";
import type { OrderRow } from "./orders";

export interface CouponRow {
  id: string;
  tenant_id: string;
  code: string;
  description: string;
  kind: CouponKind;
  value: number;
  min_order_paise: number;
  max_discount_paise: number | null;
  starts_at: Date | null;
  ends_at: Date | null;
  max_uses: number | null;
  per_guest_limit: number | null;
  guest_can_apply: boolean;
  is_active: boolean;
}

export interface CustomerRow {
  id: string;
  tenant_id: string;
  phone: string;
  name: string;
  points: number;
  visits: number;
  spent_paise: number;
}

const rule = (c: CouponRow) => ({ kind: c.kind, value: c.value, minOrderPaise: c.min_order_paise, maxDiscountPaise: c.max_discount_paise });

export async function lockOrder(c: PoolClient, tenantId: string, orderId: string): Promise<OrderRow> {
  const r = await c.query<OrderRow>("SELECT * FROM orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, orderId]);
  if (!r.rows[0]) throw notFound("Order not found");
  return r.rows[0];
}

/** Discounts can change only while nobody has started paying. */
async function assertDiscountable(c: PoolClient, o: OrderRow) {
  if (o.status === "cancelled" || o.status === "completed") throw conflict("This order is closed");
  if (o.payment_status !== "unpaid") throw conflict("Payment has started on this order, so its discounts can't change");
  const s = await c.query("SELECT 1 FROM bill_splits WHERE order_id=$1", [o.id]);
  if (s.rowCount) throw conflict("Remove the bill split first, then change the discount");
}

async function grossOf(c: PoolClient, orderId: string): Promise<number> {
  const r = await c.query<{ g: number | null }>("SELECT sum(unit_price_paise * qty)::int AS g FROM order_items WHERE order_id=$1", [orderId]);
  return r.rows[0]?.g ?? 0;
}

/** Recompute an order's lines and totals from its coupon and redeemed points. GST is charged on the discounted price. */
export async function reprice(c: PoolClient, t: Tenant, orderId: string): Promise<void> {
  const o = (await c.query<OrderRow>("SELECT * FROM orders WHERE id=$1", [orderId])).rows[0]!;
  const items = (
    await c.query<{ id: string; unit_price_paise: number; qty: number; tax_rate_bp: number }>(
      "SELECT id, unit_price_paise, qty, tax_rate_bp FROM order_items WHERE order_id=$1 ORDER BY id",
      [orderId],
    )
  ).rows;
  const gross = items.reduce((s, i) => s + i.unit_price_paise * i.qty, 0);
  let couponPaise = 0;
  if (o.coupon_id) {
    const red = await c.query<{ id: string }>("SELECT id FROM coupon_redemptions WHERE order_id=$1 AND status='applied'", [orderId]);
    const cp = (await c.query<CouponRow>("SELECT * FROM coupons WHERE id=$1", [o.coupon_id])).rows[0];
    couponPaise = cp ? couponDiscount(rule(cp), gross) : 0;
    if (red.rows[0]) await c.query("UPDATE coupon_redemptions SET discount_paise=$2 WHERE id=$1", [red.rows[0].id, couponPaise]);
  }
  const pointsPaise = o.loyalty_points_used * t.settings.loyalty.pointValuePaise;
  const discount = Math.min(gross, couponPaise + pointsPaise);
  const bill = computeBill(
    items.map((i) => ({ unitPricePaise: i.unit_price_paise, qty: i.qty, taxRateBp: i.tax_rate_bp })),
    { pricesIncludeTax: t.settings.tax.pricesIncludeTax, gstRegistered: true, roundToRupee: t.settings.tax.roundToRupee, discountPaise: discount },
  );
  for (let i = 0; i < items.length; i++) {
    const l = bill.lines[i]!;
    await c.query("UPDATE order_items SET discount_paise=$2, taxable_paise=$3, tax_paise=$4, total_paise=$5 WHERE id=$1", [
      items[i]!.id, l.discount, l.taxable, l.tax, l.total,
    ]);
  }
  await c.query(
    `UPDATE orders SET gross_paise=$2, discount_paise=$3, subtotal_paise=$4, tax_paise=$5, round_off_paise=$6, total_paise=$7, updated_at=now() WHERE id=$1`,
    [orderId, gross, bill.discount, bill.subtotal, bill.tax, bill.roundOff, bill.total],
  );
}

// ---------- coupons ----------
const INVALID = "That code isn't valid right now";

export async function applyCoupon(c: PoolClient, t: Tenant, orderId: string, rawCode: string, by: "guest" | "staff"): Promise<void> {
  requireModule(t, "coupons");
  const o = await lockOrder(c, t.id, orderId);
  await assertDiscountable(c, o);
  const code = normalizeCode(rawCode);
  // Lock the coupon so two orders can't both take its last use.
  const cp = (await c.query<CouponRow>("SELECT * FROM coupons WHERE tenant_id=$1 AND code=$2 FOR UPDATE", [t.id, code])).rows[0];
  const now = Date.now();
  if (!cp || !cp.is_active || (cp.starts_at && cp.starts_at.getTime() > now) || (cp.ends_at && cp.ends_at.getTime() <= now)) throw badRequest(INVALID);
  if (by === "guest" && !cp.guest_can_apply) throw badRequest(INVALID);
  if (o.coupon_id === cp.id) return;
  if (o.coupon_id) throw conflict("This order already has a coupon. Remove it first.");
  const gross = await grossOf(c, orderId);
  if (gross < cp.min_order_paise) throw badRequest(`This code needs a bill of at least ${formatINR(cp.min_order_paise)}`);
  if (cp.max_uses != null) {
    const used = await c.query<{ n: number }>("SELECT count(*)::int AS n FROM coupon_redemptions WHERE coupon_id=$1 AND status<>'void'", [cp.id]);
    if (used.rows[0]!.n >= cp.max_uses) throw badRequest("This code has been used up");
  }
  const phone = o.customer_phone ? normalizePhone(o.customer_phone) : null;
  if (cp.per_guest_limit != null) {
    if (!phone) throw badRequest("Add a phone number to use this code");
    const mine = await c.query<{ n: number }>("SELECT count(*)::int AS n FROM coupon_redemptions WHERE coupon_id=$1 AND phone=$2 AND status<>'void'", [cp.id, phone]);
    if (mine.rows[0]!.n >= cp.per_guest_limit) throw badRequest("You've already used this code");
  }
  await c.query("INSERT INTO coupon_redemptions (tenant_id, coupon_id, order_id, phone, discount_paise) VALUES ($1,$2,$3,$4,0)", [t.id, cp.id, orderId, phone]);
  await c.query("UPDATE orders SET coupon_id=$2 WHERE id=$1", [orderId, cp.id]);
  await reprice(c, t, orderId);
}

export async function removeCoupon(c: PoolClient, t: Tenant, orderId: string): Promise<void> {
  const o = await lockOrder(c, t.id, orderId);
  await assertDiscountable(c, o);
  if (!o.coupon_id) return;
  await c.query("UPDATE coupon_redemptions SET status='void' WHERE order_id=$1 AND status='applied'", [orderId]);
  await c.query("UPDATE orders SET coupon_id=NULL WHERE id=$1", [orderId]);
  await reprice(c, t, orderId);
}

// ---------- loyalty ----------
async function findCustomer(c: PoolClient, tenantId: string, phone: string, lock = false): Promise<CustomerRow | null> {
  const r = await c.query<CustomerRow>(`SELECT * FROM customers WHERE tenant_id=$1 AND phone=$2${lock ? " FOR UPDATE" : ""}`, [tenantId, normalizePhone(phone)]);
  return r.rows[0] ?? null;
}

async function upsertCustomer(c: PoolClient, tenantId: string, phone: string, name: string | null): Promise<CustomerRow> {
  const r = await c.query<CustomerRow>(
    `INSERT INTO customers (tenant_id, phone, name) VALUES ($1,$2,$3)
     ON CONFLICT (tenant_id, phone) DO UPDATE SET name = CASE WHEN customers.name = '' THEN EXCLUDED.name ELSE customers.name END
     RETURNING *`,
    [tenantId, normalizePhone(phone), name ?? ""],
  );
  return (await c.query<CustomerRow>("SELECT * FROM customers WHERE id=$1 FOR UPDATE", [r.rows[0]!.id])).rows[0]!;
}

/** Use a guest's points on an unpaid bill. Staff only: the cashier checks the guest is who they say. */
export async function redeemPoints(c: PoolClient, t: Tenant, orderId: string, points: number, userId: string): Promise<void> {
  requireModule(t, "loyalty");
  const o = await lockOrder(c, t.id, orderId);
  await assertDiscountable(c, o);
  if (!o.customer_phone) throw badRequest("Add the guest's phone number to the order first");
  if (o.loyalty_points_used > 0) throw conflict("Points are already used on this bill. Remove them first.");
  const cu = await findCustomer(c, t.id, o.customer_phone, true);
  if (!cu || cu.points <= 0) throw badRequest("This guest has no points yet");
  const gross = await grossOf(c, orderId);
  const couponPart = o.discount_paise; // nothing else is discounted yet
  const max = maxRedeemable(cu.points, gross - couponPart, t.settings.loyalty);
  const min = t.settings.loyalty.minRedeemPoints;
  if (cu.points < min || points < min) throw badRequest(`Use at least ${min} points at a time`);
  if (points > max) throw badRequest(`At most ${max} points can be used on this bill`);
  await c.query("UPDATE customers SET points = points - $2 WHERE id=$1", [cu.id, points]);
  await c.query(
    "INSERT INTO loyalty_ledger (tenant_id, customer_id, order_id, kind, points, note, created_by) VALUES ($1,$2,$3,'redeem',$4,'',$5)",
    [t.id, cu.id, orderId, -points, userId],
  );
  await c.query("UPDATE orders SET loyalty_points_used=$2, customer_id=$3 WHERE id=$1", [orderId, points, cu.id]);
  await reprice(c, t, orderId);
}

/** Give back points that were used on a bill (removed by staff, or the order was cancelled). */
async function returnRedeemed(c: PoolClient, t: Tenant, o: OrderRow, userId: string | null) {
  const net = await c.query<{ customer_id: string; n: number }>(
    `SELECT customer_id, sum(points)::int AS n FROM loyalty_ledger WHERE order_id=$1 AND kind IN ('redeem','reverse_redeem') GROUP BY customer_id`,
    [o.id],
  );
  for (const row of net.rows) {
    if (row.n >= 0) continue;
    await c.query("UPDATE customers SET points = points + $2 WHERE id=$1", [row.customer_id, -row.n]);
    await c.query(
      "INSERT INTO loyalty_ledger (tenant_id, customer_id, order_id, kind, points, created_by) VALUES ($1,$2,$3,'reverse_redeem',$4,$5)",
      [t.id, row.customer_id, o.id, -row.n, userId],
    );
  }
}

export async function releasePoints(c: PoolClient, t: Tenant, orderId: string, userId: string): Promise<void> {
  const o = await lockOrder(c, t.id, orderId);
  await assertDiscountable(c, o);
  if (o.loyalty_points_used === 0) return;
  await returnRedeemed(c, t, o, userId);
  await c.query("UPDATE orders SET loyalty_points_used=0 WHERE id=$1", [orderId]);
  await reprice(c, t, orderId);
}

/** Look up a guest's balance for the order screen. */
export async function customerForOrder(c: PoolClient | import("pg").Pool, t: Tenant, o: OrderRow) {
  if (!o.customer_phone) return null;
  const r = await c.query<CustomerRow>("SELECT * FROM customers WHERE tenant_id=$1 AND phone=$2", [t.id, normalizePhone(o.customer_phone)]);
  const cu = r.rows[0];
  if (!cu) return { points: 0, visits: 0, maxRedeemable: 0 };
  return { points: cu.points, visits: cu.visits, maxRedeemable: maxRedeemable(cu.points, o.gross_paise - (o.discount_paise - o.loyalty_points_used * t.settings.loyalty.pointValuePaise), t.settings.loyalty) };
}

// ---------- order paid / cancelled ----------
/**
 * Runs once, in the same transaction, when an order becomes fully paid:
 * issues the invoice, marks its coupon used and gives the guest their points.
 */
export async function afterPaid(c: PoolClient, t: Tenant, orderId: string): Promise<InvoiceRow | null> {
  const invoice = has(t, "invoices") ? await issueInvoice(c, t, orderId) : null;
  await c.query("UPDATE coupon_redemptions SET status='used' WHERE order_id=$1 AND status='applied'", [orderId]);
  const o = (await c.query<OrderRow>("SELECT * FROM orders WHERE id=$1", [orderId])).rows[0]!;
  if (has(t, "loyalty") && o.customer_phone && normalizePhone(o.customer_phone).length >= 10) {
    const cu = await upsertCustomer(c, t.id, o.customer_phone, o.customer_name);
    const pts = pointsEarned(o.total_paise, t.settings.loyalty);
    const ins = await c.query(
      `INSERT INTO loyalty_ledger (tenant_id, customer_id, order_id, kind, points) VALUES ($1,$2,$3,'earn',$4)
       ON CONFLICT (order_id) WHERE kind = 'earn' DO NOTHING RETURNING id`,
      [t.id, cu.id, o.id, pts],
    );
    if (ins.rowCount) {
      await c.query(
        `UPDATE customers SET points = points + $2, visits = visits + 1, spent_paise = spent_paise + $3,
                first_visit_at = coalesce(first_visit_at, now()), last_visit_at = now() WHERE id=$1`,
        [cu.id, pts, o.total_paise],
      );
      await c.query("UPDATE orders SET customer_id=$2 WHERE id=$1", [o.id, cu.id]);
    }
  }
  return invoice;
}

/** Undo coupon use and points when an order is cancelled. Safe to call more than once. */
export async function afterCancelled(c: PoolClient, t: Tenant, o: OrderRow): Promise<void> {
  await c.query("UPDATE coupon_redemptions SET status='void' WHERE order_id=$1 AND status<>'void'", [o.id]);
  await returnRedeemed(c, t, o, null);
  const earned = await c.query<{ customer_id: string; n: number }>(
    `SELECT customer_id, sum(points)::int AS n FROM loyalty_ledger WHERE order_id=$1 AND kind IN ('earn','reverse_earn') GROUP BY customer_id`,
    [o.id],
  );
  for (const row of earned.rows) {
    if (row.n <= 0) continue;
    const cu = (await c.query<CustomerRow>("SELECT * FROM customers WHERE id=$1 FOR UPDATE", [row.customer_id])).rows[0]!;
    const take = Math.min(row.n, cu.points);
    await c.query("UPDATE customers SET points = points - $2, visits = greatest(visits - 1, 0) WHERE id=$1", [cu.id, take]);
    await c.query("INSERT INTO loyalty_ledger (tenant_id, customer_id, order_id, kind, points) VALUES ($1,$2,$3,'reverse_earn',$4)", [t.id, cu.id, o.id, -row.n]);
  }
}
