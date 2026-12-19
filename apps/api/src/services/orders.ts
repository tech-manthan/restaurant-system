import { canTransition, computeBill, type OrderStatus, type PaymentMethod, type PlaceOrderInput } from "@parosa/shared";
import type { PoolClient } from "pg";
import { nextCounter, type Queryable } from "../db";
import { badRequest, conflict, notFound } from "../errors";
import type { EventBus, OrderEvent } from "../events";
import { randomToken } from "../security";
import { has, type Tenant } from "../tenant";
import { applyCoupon } from "./rewards";

export interface OrderRow {
  id: string;
  tenant_id: string;
  number: number;
  stock_deducted?: boolean;
  table_id: string | null;
  table_label: string | null;
  source: "qr" | "pos" | "delivery";
  order_type: "dine_in" | "takeaway" | "delivery";
  delivery_platform?: string | null;
  external_order_id?: string | null;
  delivery_status?: string | null;
  delivery_meta?: Record<string, unknown>;
  status: OrderStatus;
  payment_status: "unpaid" | "pending" | "paid" | "refunded";
  payment_method: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  notes: string | null;
  subtotal_paise: number;
  tax_paise: number;
  round_off_paise: number;
  total_paise: number;
  gross_paise: number;
  discount_paise: number;
  coupon_id: string | null;
  loyalty_points_used: number;
  customer_id: string | null;
  public_token: string;
  kitchen_visible: boolean;
  created_at: string;
  updated_at: string;
}

export interface OrderItemRow {
  id: string;
  order_id: string;
  menu_item_id: string | null;
  name: string;
  addons: { id: string; name: string; pricePaise: number }[];
  unit_price_paise: number;
  qty: number;
  tax_rate_bp: number;
  taxable_paise: number;
  tax_paise: number;
  total_paise: number;
  discount_paise: number;
  is_veg: boolean;
  notes: string | null;
}

export type OrderWithItems = OrderRow & { items: OrderItemRow[]; invoice_id?: string | null };

interface MenuItemRow {
  id: string;
  name: string;
  price_paise: number;
  tax_rate_bp: number | null;
  is_veg: boolean;
  is_available: boolean;
  addons: { id: string; name: string; pricePaise: number }[];
  category_active: boolean | null;
}

export function toEvent(o: OrderRow, type: OrderEvent["type"]): OrderEvent {
  return {
    tenantId: o.tenant_id,
    type,
    orderId: o.id,
    publicToken: o.public_token,
    status: o.status,
    paymentStatus: o.payment_status,
    kitchenVisible: o.kitchen_visible,
    number: o.number,
    tableLabel: o.table_label,
    source: o.source,
    detail: (o as { delivery_platform?: string | null }).delivery_platform ?? undefined,
  };
}

/** ₹1 crore: well past any real restaurant bill, and well inside the database's number range. */
export const ORDER_MAX_PAISE = 1_000_000_000;

export async function placeOrder(
  c: PoolClient,
  t: Tenant,
  input: PlaceOrderInput,
  opts: { source: "qr" | "pos"; userId?: string; requirePrepay?: boolean; allowUnavailable?: boolean },
): Promise<OrderWithItems> {
  // table
  let table: { id: string; label: string } | null = null;
  if (input.tableToken || input.tableId) {
    const r = await c.query<{ id: string; label: string }>(
      input.tableToken
        ? "SELECT id, label FROM dining_tables WHERE tenant_id=$1 AND qr_token=$2 AND is_active"
        : "SELECT id, label FROM dining_tables WHERE tenant_id=$1 AND id=$2 AND is_active",
      [t.id, input.tableToken ?? input.tableId],
    );
    table = r.rows[0] ?? null;
    if (!table) throw badRequest("That table was not found. Please scan the QR code again.");
  }

  // price every line from the database, never from the client
  const ids = [...new Set(input.items.map((i) => i.menuItemId))];
  const mr = await c.query<MenuItemRow>(
    `SELECT m.id, m.name, m.price_paise, m.tax_rate_bp, m.is_veg, m.is_available, m.addons, cat.is_active AS category_active
       FROM menu_items m LEFT JOIN menu_categories cat ON cat.id = m.category_id
      WHERE m.tenant_id=$1 AND m.id = ANY($2::uuid[]) AND NOT m.is_deleted`,
    [t.id, ids],
  );
  const byId = new Map(mr.rows.map((r) => [r.id, r]));
  const lines = input.items.map((li) => {
    const m = byId.get(li.menuItemId);
    if (!m) throw badRequest("An item in your order is no longer on the menu");
    if (!opts.allowUnavailable && (!m.is_available || m.category_active === false)) throw conflict(`${m.name} is not available right now`);
    // each add-on counts once, however many times it is sent
    const addons = [...new Set(li.addonIds)].map((aid) => {
      const a = m.addons.find((x) => x.id === aid);
      if (!a) throw badRequest(`Unknown add-on for ${m.name}`);
      return a;
    });
    const unit = m.price_paise + addons.reduce((s, a) => s + a.pricePaise, 0);
    return { m, li, addons, unit, rate: m.tax_rate_bp ?? t.settings.tax.defaultRateBp };
  });

  const bill = computeBill(
    lines.map((l) => ({ unitPricePaise: l.unit, qty: l.li.qty, taxRateBp: l.rate })),
    { pricesIncludeTax: t.settings.tax.pricesIncludeTax, gstRegistered: t.settings.tax.gstRegistered, roundToRupee: t.settings.tax.roundToRupee },
  );

  // one bill can't be big enough to break the day's totals
  if (bill.total > ORDER_MAX_PAISE) throw badRequest("This order is too large for one bill. Split it into smaller orders.");

  const number = await nextCounter(c, t.id, "order");
  const kitchenVisible = !opts.requirePrepay;
  const or = await c.query<OrderRow>(
    `INSERT INTO orders (tenant_id, number, table_id, table_label, source, order_type, status, payment_status, customer_name, customer_phone,
                         notes, subtotal_paise, tax_paise, round_off_paise, total_paise, public_token, kitchen_visible, created_by, gross_paise)
     VALUES ($1,$2,$3,$4,$5,$6,'placed','unpaid',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
    [
      t.id, number, table?.id ?? null, table?.label ?? null, opts.source, input.orderType,
      input.customerName || null, input.customerPhone || null, input.notes || null,
      bill.subtotal, bill.tax, bill.roundOff, bill.total, randomToken(18), kitchenVisible, opts.userId ?? null,
      lines.reduce((s, l) => s + l.unit * l.li.qty, 0),
    ],
  );
  const order = or.rows[0]!;
  const items: OrderItemRow[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const lt = bill.lines[i]!;
    const ir = await c.query<OrderItemRow>(
      `INSERT INTO order_items (tenant_id, order_id, menu_item_id, name, addons, unit_price_paise, qty, tax_rate_bp,
                                taxable_paise, tax_paise, total_paise, is_veg, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [t.id, order.id, l.m.id, l.m.name, JSON.stringify(l.addons), l.unit, l.li.qty, t.settings.tax.gstRegistered ? l.rate : 0,
        lt.taxable, lt.tax, lt.total, l.m.is_veg, l.li.notes || null],
    );
    items.push(ir.rows[0]!);
  }
  if (input.couponCode) {
    if (!has(t, "coupons")) throw badRequest("Coupons aren't turned on here");
    await applyCoupon(c, t, order.id, input.couponCode, opts.source === "qr" ? "guest" : "staff");
    return getOrder(c, t.id, order.id);
  }
  return { ...order, items, invoice_id: null };
}

export async function getOrder(db: Queryable, tenantId: string, orderId: string): Promise<OrderWithItems> {
  const r = await db.query<OrderRow & { invoice_id: string | null }>(
    `SELECT o.*, i.id AS invoice_id FROM orders o LEFT JOIN invoices i ON i.order_id = o.id WHERE o.tenant_id=$1 AND o.id=$2`,
    [tenantId, orderId],
  );
  const o = r.rows[0];
  if (!o) throw notFound("Order not found");
  const items = await db.query<OrderItemRow>("SELECT * FROM order_items WHERE order_id=$1 ORDER BY id", [o.id]);
  return { ...o, items: items.rows };
}

export async function getOrderByToken(db: Queryable, token: string): Promise<OrderWithItems> {
  const r = await db.query<{ id: string; tenant_id: string }>("SELECT id, tenant_id FROM orders WHERE public_token=$1", [token]);
  if (!r.rows[0]) throw notFound("Order not found");
  return getOrder(db, r.rows[0].tenant_id, r.rows[0].id);
}

/** Load several orders with their lines in two queries. */
export async function loadOrders(db: Queryable, rows: (OrderRow & { invoice_id?: string | null })[]): Promise<OrderWithItems[]> {
  if (!rows.length) return [];
  const items = await db.query<OrderItemRow>("SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY id", [rows.map((r) => r.id)]);
  const by = new Map<string, OrderItemRow[]>();
  for (const it of items.rows) (by.get(it.order_id) ?? by.set(it.order_id, []).get(it.order_id)!).push(it);
  return rows.map((r) => ({ ...r, items: by.get(r.id) ?? [] }));
}

export async function setOrderStatus(c: PoolClient, tenantId: string, orderId: string, to: OrderStatus): Promise<OrderRow> {
  const r = await c.query<OrderRow>("SELECT * FROM orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, orderId]);
  const o = r.rows[0];
  if (!o) throw notFound("Order not found");
  if (o.status === to) return o;
  if (!canTransition(o.status, to)) throw conflict(`Can't move an order from ${o.status} to ${to}`);
  if (to === "completed" && o.payment_status !== "paid") throw conflict("Take payment before completing the order");
  // a paid order that is cancelled owes the guest their money back: mark it, so the books and the till agree
  const u = await c.query<OrderRow>(
    `UPDATE orders SET status=$3, updated_at=now(),
        payment_status = CASE WHEN $3='cancelled' AND payment_status='paid' THEN 'refunded' ELSE payment_status END
      WHERE tenant_id=$1 AND id=$2 RETURNING *`,
    [tenantId, orderId, to],
  );
  return u.rows[0]!;
}

/** Mark an order paid (idempotent). Returns null if it was already paid. */
export async function markOrderPaid(c: PoolClient, tenantId: string, orderId: string, method: PaymentMethod): Promise<OrderRow | null> {
  const u = await c.query<OrderRow>(
    `UPDATE orders SET payment_status='paid', payment_method=$3, kitchen_visible=true, updated_at=now()
      WHERE tenant_id=$1 AND id=$2 AND payment_status <> 'paid' RETURNING *`,
    [tenantId, orderId, method],
  );
  return u.rows[0] ?? null;
}

export async function publishOrder(bus: EventBus, c: Queryable, o: OrderRow, type: OrderEvent["type"]): Promise<void> {
  await bus.publish(c, toEvent(o, type));
}
