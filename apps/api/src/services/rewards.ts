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
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { badRequest, conflict, notFound, tooMany } from "../errors";
import type { CodeSender } from "../messaging";
import { has, requireModule, type Tenant } from "../tenant";
import { withTx } from "../db";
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
  pending_points: number;
  phone_verified_at: Date | null;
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

/**
 * Use a guest's points on an unpaid bill. Staff only, and only with the one-time code the
 * guest just got on their phone, so nobody can spend points on a number that isn't theirs.
 */
export async function redeemPoints(c: PoolClient, t: Tenant, orderId: string, points: number, userId: string, codeId: string): Promise<void> {
  requireModule(t, "loyalty");
  const o = await lockOrder(c, t.id, orderId);
  await assertDiscountable(c, o);
  if (!o.customer_phone) throw badRequest("Add the guest's phone number to the order first");
  if (o.loyalty_points_used > 0) throw conflict("Points are already used on this bill. Remove them first.");
  await consumeCode(c, t, o.customer_phone, codeId, o.customer_name);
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
  if (!cu) return { points: 0, pendingPoints: 0, verified: false, visits: 0, maxRedeemable: 0 };
  // checking the code during redemption also unlocks waiting points, so they count here
  const usable = cu.points + cu.pending_points;
  return {
    points: cu.points,
    pendingPoints: cu.pending_points,
    verified: Boolean(cu.phone_verified_at),
    visits: cu.visits,
    maxRedeemable: maxRedeemable(usable, o.gross_paise - (o.discount_paise - o.loyalty_points_used * t.settings.loyalty.pointValuePaise), t.settings.loyalty),
  };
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
      // points on a number nobody has checked wait until the guest proves the phone is theirs
      const col = cu.phone_verified_at ? "points" : "pending_points";
      await c.query(
        `UPDATE customers SET ${col} = ${col} + $2, visits = visits + 1, spent_paise = spent_paise + $3,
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
    const fromPending = Math.min(row.n, cu.pending_points);
    const fromPoints = Math.min(row.n - fromPending, cu.points);
    await c.query("UPDATE customers SET pending_points = pending_points - $2, points = points - $3, visits = greatest(visits - 1, 0) WHERE id=$1", [cu.id, fromPending, fromPoints]);
    await c.query("INSERT INTO loyalty_ledger (tenant_id, customer_id, order_id, kind, points) VALUES ($1,$2,$3,'reverse_earn',$4)", [t.id, cu.id, o.id, -row.n]);
  }
}

// ---------- one-time codes for a guest's phone ----------
export const CODE_MINUTES = 10;
export const CODE_TRIES = 5;
/** Codes one number can be sent in 15 minutes, and one restaurant in an hour. */
export const CODES_PER_PHONE = 3;
export const CODES_PER_TENANT_HOUR = 60;

function codeHash(secret: string, tenantId: string, phone: string, code: string): Buffer {
  return createHmac("sha256", `loyalty-code:${secret}`).update(`${tenantId}:${phone}:${code}`).digest();
}

/** Text a fresh six-digit code to a guest's number. */
export async function sendLoyaltyCode(db: Pool, t: Tenant, rawPhone: string, secret: string, send: CodeSender): Promise<{ devCode?: string }> {
  requireModule(t, "loyalty");
  const phone = normalizePhone(rawPhone);
  if (phone.length < 10 || phone.length > 15) throw badRequest("That phone number doesn't look right");
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  // count and save under one lock, so requests sent at the same moment can't get past the limits
  const id = await withTx(db, async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`loyalty-code:${t.id}`]);
    const recent = await c.query<{ phone_n: number; tenant_n: number }>(
      `SELECT count(*) FILTER (WHERE phone=$2 AND created_at > now() - interval '15 minutes')::int AS phone_n,
              count(*)::int AS tenant_n
         FROM loyalty_codes WHERE tenant_id=$1 AND created_at > now() - interval '1 hour'`,
      [t.id, phone],
    );
    if (recent.rows[0]!.phone_n >= CODES_PER_PHONE) throw tooMany("Too many codes for this number. Try again in 15 minutes.");
    if (recent.rows[0]!.tenant_n >= CODES_PER_TENANT_HOUR) throw tooMany("Too many codes sent in the last hour. Try again later.");
    // only one live code per number: a new one replaces the old
    await c.query("UPDATE loyalty_codes SET used_at=now() WHERE tenant_id=$1 AND phone=$2 AND used_at IS NULL", [t.id, phone]);
    const r = await c.query<{ id: string }>(
      "INSERT INTO loyalty_codes (tenant_id, phone, code_hash, expires_at) VALUES ($1,$2,$3, now() + make_interval(mins => $4)) RETURNING id",
      [t.id, phone, codeHash(secret, t.id, phone, code).toString("hex"), CODE_MINUTES],
    );
    return r.rows[0]!.id;
  });
  const sent = await send(phone, code, t.name);
  if (!sent.ok) {
    await db.query("UPDATE loyalty_codes SET used_at=now() WHERE id=$1", [id]);
    throw conflict(sent.error ?? "The code wasn't sent");
  }
  return sent.devCode ? { devCode: sent.devCode } : {};
}

/**
 * Check a code. Each try counts even when it fails, so it runs on its own, outside the
 * caller's transaction. Returns the code's id for consumeCode.
 */
export async function checkLoyaltyCode(db: Pool, t: Tenant, rawPhone: string, code: string, secret: string): Promise<string> {
  const phone = normalizePhone(rawPhone);
  const r = await db.query<{ id: string; code_hash: string }>(
    `UPDATE loyalty_codes SET attempts = attempts + 1
      WHERE id = (SELECT id FROM loyalty_codes WHERE tenant_id=$1 AND phone=$2 AND used_at IS NULL AND expires_at > now()
                   ORDER BY created_at DESC LIMIT 1)
        AND attempts < $3
      RETURNING id, code_hash`,
    [t.id, phone, CODE_TRIES],
  );
  const row = r.rows[0];
  if (!row) throw badRequest("That code has run out. Send a new one.");
  const want = Buffer.from(row.code_hash, "hex");
  const got = codeHash(secret, t.id, phone, code.trim());
  if (!/^\d{6}$/.test(code.trim()) || !timingSafeEqual(want, got)) throw badRequest("That code isn't right");
  return row.id;
}

/** Use up a checked code and mark the number as the guest's, adding any waiting points. */
export async function consumeCode(c: PoolClient, t: Tenant, rawPhone: string, codeId: string, name: string | null): Promise<CustomerRow> {
  const phone = normalizePhone(rawPhone);
  const used = await c.query("UPDATE loyalty_codes SET used_at=now() WHERE id=$1 AND tenant_id=$2 AND phone=$3 AND used_at IS NULL", [codeId, t.id, phone]);
  if (!used.rowCount) throw badRequest("That code has already been used. Send a new one.");
  const cu = await upsertCustomer(c, t.id, phone, name);
  await c.query(
    "UPDATE customers SET phone_verified_at = coalesce(phone_verified_at, now()), points = points + pending_points, pending_points = 0 WHERE id=$1",
    [cu.id],
  );
  return (await c.query<CustomerRow>("SELECT * FROM customers WHERE id=$1", [cu.id])).rows[0]!;
}
