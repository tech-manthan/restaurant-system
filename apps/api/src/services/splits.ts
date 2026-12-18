import { splitByItems, splitEqual, type SplitInput } from "@parosa/shared";
import type { PoolClient } from "pg";
import type { Queryable } from "../db";
import { badRequest, conflict, notFound } from "../errors";
import type { OrderRow } from "./orders";

export interface SplitRow {
  id: string;
  order_id: string;
  position: number;
  label: string;
  amount_paise: number;
  items: { orderItemId: string; name: string; qty: number }[];
  status: "open" | "pending" | "paid";
  payment_method: string | null;
  paid_at: string | null;
}

const COLS = "id, order_id, position, label, amount_paise, items, status, payment_method, paid_at";

export async function listSplits(db: Queryable, tenantId: string, orderId: string): Promise<SplitRow[]> {
  const r = await db.query<SplitRow>(`SELECT ${COLS} FROM bill_splits WHERE tenant_id=$1 AND order_id=$2 ORDER BY position`, [tenantId, orderId]);
  return r.rows;
}

/** Replace an order's split. Refused once any part is paid, or while an online payment for the whole bill is open. */
export async function createSplits(c: PoolClient, tenantId: string, orderId: string, input: SplitInput): Promise<SplitRow[]> {
  const or = await c.query<OrderRow>("SELECT * FROM orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [tenantId, orderId]);
  const o = or.rows[0];
  if (!o) throw notFound("Order not found");
  if (o.status === "cancelled") throw conflict("This order was cancelled");
  if (o.payment_status === "paid") throw conflict("This order is already paid");
  const existing = await listSplits(c, tenantId, orderId);
  if (existing.some((s) => s.status !== "open")) throw conflict("Part of this bill is already paid, so the split can't change");
  const openFull = await c.query(
    "SELECT 1 FROM payments WHERE tenant_id=$1 AND order_id=$2 AND split_id IS NULL AND status='created'",
    [tenantId, orderId],
  );
  if (openFull.rowCount) throw conflict("A guest has started paying the whole bill online. Wait for it to finish or fail first.");

  let parts: { label: string; amount: number; items: SplitRow["items"] }[];
  if (input.mode === "equal") {
    parts = splitEqual(o.total_paise, input.parts).map((amount, i) => ({ label: `Guest ${i + 1}`, amount, items: [] }));
  } else {
    const lines = await c.query<{ id: string; name: string; qty: number; total_paise: number }>(
      "SELECT id, name, qty, total_paise FROM order_items WHERE tenant_id=$1 AND order_id=$2",
      [tenantId, orderId],
    );
    let amounts: number[];
    try {
      amounts = splitByItems(lines.rows.map((l) => ({ id: l.id, qty: l.qty, totalPaise: l.total_paise })), input.groups, o.total_paise);
    } catch (e) {
      throw badRequest((e as Error).message);
    }
    const names = new Map(lines.rows.map((l) => [l.id, l.name]));
    parts = input.groups.map((g, i) => ({
      label: `Guest ${i + 1}`,
      amount: amounts[i]!,
      items: g.map((e) => ({ orderItemId: e.orderItemId, name: names.get(e.orderItemId)!, qty: e.qty })),
    }));
  }
  await c.query("DELETE FROM bill_splits WHERE tenant_id=$1 AND order_id=$2", [tenantId, orderId]);
  for (const [i, p] of parts.entries()) {
    await c.query(
      "INSERT INTO bill_splits (tenant_id, order_id, position, label, amount_paise, items) VALUES ($1,$2,$3,$4,$5,$6)",
      [tenantId, orderId, i + 1, p.label, p.amount, JSON.stringify(p.items)],
    );
  }
  return listSplits(c, tenantId, orderId);
}

export async function clearSplits(c: PoolClient, tenantId: string, orderId: string): Promise<void> {
  const s = await listSplits(c, tenantId, orderId);
  if (s.some((x) => x.status === "paid")) throw conflict("Part of this bill is already paid, so the split can't be removed");
  if (s.some((x) => x.status === "pending")) throw conflict("A guest is paying part of this bill online right now");
  await c.query("DELETE FROM bill_splits WHERE tenant_id=$1 AND order_id=$2", [tenantId, orderId]);
}
