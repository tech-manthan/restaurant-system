import type { FastifyInstance } from "fastify";
import { OFFLINE_MAX_AGE_DAYS, offlineSyncInput, type OfflineOrderInput, type OfflineSyncResult } from "@parosa/shared";
import { requireStaff, type StaffClaims } from "../auth";
import { tenantById, type AppContext } from "../context";
import { withTx } from "../db";
import { HttpError } from "../errors";
import { getOrder, markOrderPaid, placeOrder, publishOrder, type OrderRow } from "../services/orders";
import { syncOrderStock } from "../services/inventory";
import { afterPaid } from "../services/rewards";
import { requireModule, type Tenant } from "../tenant";
import { parse } from "../validate";

const CAN_TAKE_PAYMENT = new Set(["owner", "manager", "cashier"]);

export async function offlineRoutes(app: FastifyInstance, ctx: AppContext) {
  const tillStaff = requireStaff(ctx.cfg.APP_SECRET, ["manager", "cashier", "waiter"]);

  // what the POS keeps on the device so it can bill with no internet
  app.get("/api/offline/bundle", { preHandler: tillStaff }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "offline_billing");
    const [cats, items, tables] = await Promise.all([
      ctx.db.query("SELECT id, name, sort, is_active FROM menu_categories WHERE tenant_id=$1 ORDER BY sort, name", [t.id]),
      ctx.db.query(
        `SELECT id, category_id, name, description, price_paise, tax_rate_bp, is_veg, is_available, image_url, sort, addons
           FROM menu_items WHERE tenant_id=$1 AND NOT is_deleted ORDER BY sort, name`,
        [t.id],
      ),
      ctx.db.query("SELECT id, label, seats, is_active, sort FROM dining_tables WHERE tenant_id=$1 AND is_active ORDER BY sort, label", [t.id]),
    ]);
    return { savedAt: new Date().toISOString(), tax: t.settings.tax, categories: cats.rows, items: items.rows, tables: tables.rows };
  });

  app.post("/api/offline/sync", { preHandler: tillStaff, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req) => {
    const input = parse(offlineSyncInput, req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "offline_billing");
    const results: OfflineSyncResult[] = [];
    for (const o of input.orders) {
      try {
        results.push(await syncOne(t, req.staff!, input.deviceId, o));
      } catch (e) {
        const msg = e instanceof HttpError ? e.message : "This bill couldn't be saved";
        if (!(e instanceof HttpError)) req.log.error(e);
        results.push({ key: o.key, ok: false, error: msg });
      }
    }
    return { results };
  });

  async function syncOne(t: Tenant, staff: StaffClaims, deviceId: string, o: OfflineOrderInput): Promise<OfflineSyncResult> {
    const prior = await ctx.db.query<OrderRow>("SELECT * FROM orders WHERE tenant_id=$1 AND offline_key=$2", [t.id, o.key]);
    if (prior.rows[0]) return { key: o.key, ok: true, duplicate: true, orderId: prior.rows[0].id, number: prior.rows[0].number, totalPaise: prior.rows[0].total_paise };

    const made = new Date(o.createdAt).getTime();
    const now = Date.now();
    if (made > now + 5 * 60_000) throw new HttpError(400, "This bill's time is in the future. Check the device clock.", "bad_request");
    if (made < now - OFFLINE_MAX_AGE_DAYS * 86_400_000) throw new HttpError(400, `Bills older than ${OFFLINE_MAX_AGE_DAYS} days can't be synced`, "bad_request");
    if (o.paidBy && !CAN_TAKE_PAYMENT.has(staff.role)) throw new HttpError(403, "Only cashiers and managers can record payments", "forbidden");

    try {
      return await saveBill(t, staff, deviceId, o);
    } catch (e) {
      // the same bill arriving twice at once: the second one loses the race on the unique key
      if ((e as { code?: string }).code === "23505") {
        const r = await ctx.db.query<OrderRow>("SELECT * FROM orders WHERE tenant_id=$1 AND offline_key=$2", [t.id, o.key]);
        if (r.rows[0]) return { key: o.key, ok: true, duplicate: true, orderId: r.rows[0].id, number: r.rows[0].number, totalPaise: r.rows[0].total_paise };
      }
      throw e;
    }
  }

  function saveBill(t: Tenant, staff: StaffClaims, deviceId: string, o: OfflineOrderInput): Promise<OfflineSyncResult> {
    return withTx(ctx.db, async (c) => {
      const order = await placeOrder(
        c, t,
        { items: o.items, orderType: o.orderType, tableId: o.tableId, customerName: o.customerName, notes: o.notes },
        // it was already sold while offline, so a dish marked sold out since then still counts
        { source: "pos", userId: staff.userId, allowUnavailable: true },
      );
      const mismatch = order.total_paise !== o.clientTotalPaise;
      await c.query(
        `UPDATE orders SET offline_key=$3, offline_device=$4, created_at=$5, offline_meta=$6,
            kitchen_visible = NOT $7
          WHERE tenant_id=$1 AND id=$2`,
        [t.id, order.id, o.key, deviceId, o.createdAt,
          JSON.stringify({ localNumber: o.localNumber, clientTotalPaise: o.clientTotalPaise, mismatch, syncedAt: new Date().toISOString() }),
          o.served],
      );
      if (o.paidBy) {
        await c.query(
          `INSERT INTO payments (tenant_id, order_id, provider, method, amount_paise, status, recorded_by, created_at)
           VALUES ($1,$2,'counter',$3,$4,'captured',$5,$6)`,
          [t.id, order.id, o.paidBy, order.total_paise, staff.userId, o.createdAt],
        );
        await markOrderPaid(c, t.id, order.id, o.paidBy);
        await afterPaid(c, t, order.id);
      }
      if (o.served) {
        const status = o.paidBy ? "completed" : "served";
        await c.query("UPDATE orders SET status=$3, kitchen_visible=false, updated_at=now() WHERE tenant_id=$1 AND id=$2", [t.id, order.id, status]);
      }
      const final = (await c.query<OrderRow>("SELECT * FROM orders WHERE id=$1", [order.id])).rows[0]!;
      await syncOrderStock(c, t, final);
      await publishOrder(ctx.bus, c, final, "order.created");
      const full = await getOrder(c, t.id, order.id);
      return { key: o.key, ok: true, orderId: full.id, number: full.number, totalPaise: full.total_paise, mismatch };
    });
  }
}
