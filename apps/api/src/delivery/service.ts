import { OUTBOUND_STATUS, PLATFORM_LABEL, type DeliveryOrder, type DeliveryPlatform, type OrderStatus } from "@parosa/shared";
import type { PoolClient } from "pg";
import type { AppContext } from "../context";
import { nextCounter, withTx, type Queryable } from "../db";
import { notFound } from "../errors";
import { getOrder, publishOrder, type OrderRow, type OrderWithItems } from "../services/orders";
import { syncOrderStock } from "../services/inventory";
import { decryptSecret, randomToken } from "../security";
import type { Tenant } from "../tenant";
import { sendToPlatform, type InboundEvent, type OutboundAction } from "./adapters";

export interface ChannelRow {
  id: string;
  tenant_id: string;
  platform: DeliveryPlatform;
  external_store_id: string;
  is_active: boolean;
  auto_accept: boolean;
  webhook_secret_enc: string;
  api_token_enc: string | null;
  created_at: string;
  updated_at: string;
}

export async function channelFor(db: Queryable, tenantId: string, platform: DeliveryPlatform): Promise<ChannelRow | null> {
  const r = await db.query<ChannelRow>("SELECT * FROM delivery_channels WHERE tenant_id=$1 AND platform=$2", [tenantId, platform]);
  return r.rows[0] ?? null;
}

export async function logEvent(
  db: Queryable,
  t: { id: string },
  platform: DeliveryPlatform,
  direction: "in" | "out",
  kind: string,
  ok: boolean,
  detail?: string | null,
  orderId?: string | null,
) {
  await db.query(
    "INSERT INTO delivery_events (tenant_id, platform, order_id, direction, kind, ok, detail) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [t.id, platform, orderId ?? null, direction, kind, ok, detail ? detail.slice(0, 500) : null],
  );
}

interface MenuHit {
  id: string;
  name: string;
  tax_rate_bp: number | null;
  is_veg: boolean;
}

/**
 * Match platform items to our menu: the saved mapping first, then the exact dish name.
 * Unmatched lines still reach the kitchen by name, flagged so a manager can map them.
 */
async function matchItems(c: PoolClient, t: Tenant, platform: DeliveryPlatform, o: DeliveryOrder) {
  const ids = [...new Set(o.items.map((i) => i.externalItemId))];
  const mapped = await c.query<{ external_item_id: string; menu_item_id: string | null }>(
    "SELECT external_item_id, menu_item_id FROM delivery_item_map WHERE tenant_id=$1 AND platform=$2 AND external_item_id = ANY($3::text[])",
    [t.id, platform, ids],
  );
  const map = new Map(mapped.rows.map((r) => [r.external_item_id, r.menu_item_id]));
  const menu = await c.query<MenuHit>(
    "SELECT id, name, tax_rate_bp, is_veg FROM menu_items WHERE tenant_id=$1 AND NOT is_deleted",
    [t.id],
  );
  const byId = new Map(menu.rows.map((m) => [m.id, m]));
  const byName = new Map(menu.rows.map((m) => [m.name.trim().toLowerCase(), m]));
  const out: { line: DeliveryOrder["items"][number]; menu: MenuHit | null }[] = [];
  for (const line of o.items) {
    let hit: MenuHit | null = null;
    if (map.has(line.externalItemId)) {
      const id = map.get(line.externalItemId);
      hit = id ? byId.get(id) ?? null : null;
    } else {
      hit = byName.get(line.name.trim().toLowerCase()) ?? null;
    }
    await c.query(
      `INSERT INTO delivery_item_map (tenant_id, platform, external_item_id, menu_item_id, last_name)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (tenant_id, platform, external_item_id) DO UPDATE SET last_name=EXCLUDED.last_name, updated_at=now()`,
      [t.id, platform, line.externalItemId, hit?.id ?? null, line.name],
    );
    out.push({ line, menu: hit });
  }
  return out;
}

/**
 * Turn a platform order into a Parosa order. Prices are the platform's (that is what the
 * guest paid there). The order arrives paid, because the platform collects the money.
 * Returns null when the order is already here (platforms retry webhooks).
 */
export async function ingestOrder(c: PoolClient, t: Tenant, ch: ChannelRow, o: DeliveryOrder): Promise<OrderWithItems | null> {
  const exists = await c.query<{ id: string }>(
    "SELECT id FROM orders WHERE tenant_id=$1 AND delivery_platform=$2 AND external_order_id=$3",
    [t.id, ch.platform, o.externalOrderId],
  );
  if (exists.rows[0]) return null;

  const lines = await matchItems(c, t, ch.platform, o);
  const itemsTotal = lines.reduce((s, l) => s + l.line.unitPricePaise * l.line.qty, 0);
  const platformPaysGst = t.settings.delivery.platformPaysGst || !t.settings.tax.gstRegistered;
  const tax = platformPaysGst ? 0 : o.taxPaise;
  const discount = Math.min(o.discountPaise, itemsTotal);
  const subtotal = itemsTotal - discount + o.packagingPaise;
  const total = subtotal + tax;
  const unmapped = lines.filter((l) => !l.menu).map((l) => l.line.name);
  const meta = {
    platformTotalPaise: o.totalPaise,
    packagingPaise: o.packagingPaise,
    platformTaxPaise: o.taxPaise,
    gstPaidByPlatform: platformPaysGst,
    prepMinutes: o.prepMinutes ?? t.settings.delivery.defaultPrepMinutes,
    unmapped,
  };
  const number = await nextCounter(c, t.id, "order");
  const status: OrderStatus = ch.auto_accept ? "accepted" : "placed";
  const label = PLATFORM_LABEL[ch.platform];
  const ins = await c.query<OrderRow>(
    `INSERT INTO orders (tenant_id, number, source, order_type, status, payment_status, payment_method, customer_name, notes,
                         subtotal_paise, tax_paise, round_off_paise, total_paise, gross_paise, discount_paise, public_token,
                         kitchen_visible, delivery_platform, external_order_id, delivery_status, delivery_meta)
     VALUES ($1,$2,'delivery','delivery',$3,'paid',$4,$5,$6,$7,$8,0,$9,$10,$11,$12,true,$13,$14,'placed',$15) RETURNING *`,
    [t.id, number, status, ch.platform, o.customerName || `${label} guest`, o.notes || null,
      subtotal, tax, total, itemsTotal, discount, randomToken(18), ch.platform, o.externalOrderId, JSON.stringify(meta)],
  );
  const order = ins.rows[0]!;
  for (const { line, menu } of lines) {
    const lineTotal = line.unitPricePaise * line.qty;
    await c.query(
      `INSERT INTO order_items (tenant_id, order_id, menu_item_id, name, addons, unit_price_paise, qty, tax_rate_bp,
                                taxable_paise, tax_paise, total_paise, is_veg, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,0,$8,$9,$10)`,
      [t.id, order.id, menu?.id ?? null, menu?.name ?? line.name,
        JSON.stringify(line.addons.map((n, i) => ({ id: `p${i}`, name: n, pricePaise: 0 }))),
        line.unitPricePaise, line.qty, lineTotal, menu?.is_veg ?? false, line.notes || null],
    );
  }
  await syncOrderStock(c, t, order);
  return getOrder(c, t.id, order.id);
}

/** A platform says something happened to one of its orders. */
export async function applyEvent(ctx: AppContext, t: Tenant, ch: ChannelRow, ev: InboundEvent): Promise<{ orderId: string | null; created?: boolean }> {
  if (ev.type === "order.placed") {
    const o = await withTx(ctx.db, async (c) => {
      const created = await ingestOrder(c, t, ch, ev.order!);
      if (created) await publishOrder(ctx.bus, c, created, "order.created");
      return created;
    });
    if (o && ch.auto_accept) await notifyPlatform(ctx, t, o, "accepted");
    if (!o) {
      const r = await ctx.db.query<{ id: string }>(
        "SELECT id FROM orders WHERE tenant_id=$1 AND delivery_platform=$2 AND external_order_id=$3",
        [t.id, ch.platform, ev.externalOrderId],
      );
      return { orderId: r.rows[0]?.id ?? null, created: false };
    }
    return { orderId: o.id, created: true };
  }
  return withTx(ctx.db, async (c) => {
    const r = await c.query<OrderRow>(
      "SELECT * FROM orders WHERE tenant_id=$1 AND delivery_platform=$2 AND external_order_id=$3 FOR UPDATE",
      [t.id, ch.platform, ev.externalOrderId],
    );
    const o = r.rows[0];
    if (!o) throw notFound("No such delivery order here");
    let next: OrderRow = o;
    if (ev.type === "order.cancelled") {
      if (o.status !== "completed" && o.status !== "cancelled") {
        const meta = { ...(o.delivery_meta ?? {}), cancelReason: ev.reason?.slice(0, 200) ?? null, cancelledBy: ch.platform };
        const u = await c.query<OrderRow>(
          "UPDATE orders SET status='cancelled', delivery_status='cancelled', payment_status=CASE WHEN payment_status='paid' THEN 'refunded' ELSE payment_status END, delivery_meta=$3, updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *",
          [t.id, o.id, JSON.stringify(meta)],
        );
        next = u.rows[0]!;
        await syncOrderStock(c, t, next);
      }
    } else {
      const ds = ({ "rider.assigned": "rider_assigned", "rider.arrived": "rider_arrived", "order.picked_up": "picked_up", "order.delivered": "delivered" } as Record<string, string>)[ev.type];
      const done = ev.type === "order.picked_up" || ev.type === "order.delivered";
      const u = await c.query<OrderRow>(
        `UPDATE orders SET delivery_status=$3,
            status = CASE WHEN $4 AND status NOT IN ('cancelled') THEN 'completed' ELSE status END,
            updated_at=now()
          WHERE tenant_id=$1 AND id=$2 RETURNING *`,
        [t.id, o.id, ds, done],
      );
      next = u.rows[0]!;
      await syncOrderStock(c, t, next);
    }
    await publishOrder(ctx.bus, c, next, "order.updated");
    return { orderId: o.id };
  });
}

/** After staff move a delivery order, tell the platform (accept, food ready, reject). Never throws. */
export async function notifyPlatform(ctx: AppContext, t: Tenant, o: Pick<OrderRow, "id" | "source"> & { delivery_platform?: string | null; external_order_id?: string | null }, status: OrderStatus): Promise<void> {
  if (o.source !== "delivery" || !o.delivery_platform || !o.external_order_id) return;
  const action = (OUTBOUND_STATUS as Record<string, OutboundAction | undefined>)[status];
  if (!action) return;
  const platform = o.delivery_platform as DeliveryPlatform;
  try {
    const ch = await channelFor(ctx.db, t.id, platform);
    if (!ch) return;
    if (action === "accept") {
      // accept once, even if the kitchen goes straight to preparing
      const prior = await ctx.db.query("SELECT 1 FROM delivery_events WHERE tenant_id=$1 AND order_id=$2 AND direction='out' AND kind='accept' AND ok", [t.id, o.id]);
      if (prior.rows[0]) return;
    }
    const token = ch.api_token_enc ? decryptSecret(ch.api_token_enc, ctx.cfg.APP_SECRET) : null;
    const res = await sendToPlatform(ctx.cfg, platform, token, `/orders/${encodeURIComponent(o.external_order_id)}/${action}`, { storeId: ch.external_store_id });
    await logEvent(ctx.db, t, platform, "out", action, res.ok, res.error ?? null, o.id);
  } catch (e) {
    await logEvent(ctx.db, t, platform, "out", action, false, (e as Error).message, o.id).catch(() => {});
  }
}
