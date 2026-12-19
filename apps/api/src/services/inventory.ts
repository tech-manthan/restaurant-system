import { publishEvent, stockLowEvent } from "../events";
import { roundQty, weightedAvgCost, type MovementKind } from "@parosa/shared";
import type { PoolClient } from "pg";
import type { Queryable } from "../db";
import { notFound } from "../errors";
import { has, type Tenant } from "../tenant";
import type { OrderRow } from "./orders";

export interface StockItemRow {
  id: string;
  name: string;
  unit: string;
  sku: string;
  category: string;
  quantity: number;
  low_stock_level: number;
  avg_cost_paise: number;
  is_active: boolean;
}

export const STOCK_COLS = "id, name, unit, sku, category, quantity, low_stock_level, avg_cost_paise, is_active, updated_at";

export interface MoveOpts {
  reason?: string;
  unitCostPaise?: number | null;
  refType?: string | null;
  refId?: string | null;
  userId?: string | null;
}

/**
 * Change one stock item's quantity and record why. `change` is the signed amount;
 * for a count, pass the counted quantity with kind "count" and the difference is recorded.
 * Locks the item row so concurrent sales and receipts can't lose updates.
 */
export async function moveStock(c: PoolClient, tenantId: string, itemId: string, change: number, kind: MovementKind, o: MoveOpts = {}) {
  const r = await c.query<StockItemRow>(`SELECT ${STOCK_COLS} FROM stock_items WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, itemId]);
  const item = r.rows[0];
  if (!item) throw notFound("Stock item not found");
  const delta = roundQty(kind === "count" ? change - item.quantity : change);
  const next = roundQty(item.quantity + delta);
  let avg = item.avg_cost_paise;
  if (kind === "purchase" && delta > 0 && o.unitCostPaise != null) avg = weightedAvgCost(item.quantity, item.avg_cost_paise, delta, o.unitCostPaise);
  const u = await c.query<StockItemRow>(
    `UPDATE stock_items SET quantity=$3, avg_cost_paise=$4, updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING ${STOCK_COLS}`,
    [tenantId, itemId, next, avg],
  );
  // tell staff screens the moment an item drops to its low-stock level
  if (item.low_stock_level > 0 && item.quantity > item.low_stock_level && next <= item.low_stock_level) {
    await publishEvent(c, stockLowEvent(tenantId, item.name));
  }
  await c.query(
    `INSERT INTO stock_movements (tenant_id, stock_item_id, change, balance_after, kind, reason, unit_cost_paise, ref_type, ref_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [tenantId, itemId, delta, next, kind, o.reason ?? "", o.unitCostPaise ?? null, o.refType ?? null, o.refId ?? null, o.userId ?? null],
  );
  return u.rows[0]!;
}

/** Ingredients one order uses: stock item -> total quantity. */
async function orderIngredients(c: Queryable, tenantId: string, orderId: string): Promise<Map<string, number>> {
  const r = await c.query<{ stock_item_id: string; total: number }>(
    `SELECT rl.stock_item_id, sum(rl.qty * oi.qty) AS total
       FROM order_items oi JOIN recipe_lines rl ON rl.menu_item_id = oi.menu_item_id AND rl.tenant_id = oi.tenant_id
      WHERE oi.tenant_id=$1 AND oi.order_id=$2
      GROUP BY rl.stock_item_id
      ORDER BY rl.stock_item_id`,
    [tenantId, orderId],
  );
  return new Map(r.rows.map((x) => [x.stock_item_id, Number(x.total)]));
}

const DEDUCT_AT = new Set(["accepted", "preparing", "ready", "served", "completed"]);

/**
 * Keep stock in step with an order's status: take ingredients out the first time the
 * kitchen accepts it, and put them back if it is cancelled afterwards. Runs inside the
 * status-change transaction; does nothing unless recipe-linked inventory is on.
 */
export async function syncOrderStock(c: PoolClient, t: Tenant, o: OrderRow & { stock_deducted?: boolean }) {
  if (!has(t, "recipe_inventory")) return;
  const deducted = Boolean(o.stock_deducted);
  let sign = 0;
  if (!deducted && DEDUCT_AT.has(o.status)) sign = -1;
  else if (deducted && o.status === "cancelled") sign = 1;
  if (!sign) return;
  const need = await orderIngredients(c, t.id, o.id);
  for (const [itemId, total] of need) {
    await moveStock(c, t.id, itemId, sign * total, sign < 0 ? "sale" : "sale_reversal", {
      reason: `Order #${o.number}`,
      refType: "order",
      refId: o.id,
    });
  }
  await c.query("UPDATE orders SET stock_deducted=$3 WHERE tenant_id=$1 AND id=$2", [t.id, o.id, sign < 0]);
}

export async function lowStock(db: Queryable, tenantId: string) {
  const r = await db.query<StockItemRow>(
    `SELECT ${STOCK_COLS} FROM stock_items WHERE tenant_id=$1 AND is_active AND quantity <= low_stock_level ORDER BY name`,
    [tenantId],
  );
  return r.rows;
}
