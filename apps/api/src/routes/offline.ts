import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import {
  OFFLINE_MAX_AGE_DAYS,
  OFFLINE_REVIEW_REASONS,
  offlineReviewInput,
  offlineSyncInput,
  type OfflineOrderInput,
  type OfflineReviewReason,
  type OfflineSyncResult,
} from "@parosa/shared";
import { z } from "zod";
import { requireStaff, signOfflinePass, verifyOfflinePass, type StaffClaims } from "../auth";
import { tenantById, type AppContext } from "../context";
import { withTx } from "../db";
import { conflict, HttpError, notFound } from "../errors";
import { getOrder, markOrderPaid, placeOrder, publishOrder, type OrderRow } from "../services/orders";
import { syncOrderStock } from "../services/inventory";
import { afterCancelled, afterPaid } from "../services/rewards";
import { requireModule, type Tenant } from "../tenant";
import { parse } from "../validate";

const CAN_TAKE_PAYMENT = new Set(["owner", "manager", "cashier"]);
/** Device clocks drift a little from the server's. */
const SKEW_MS = 10 * 60_000;
const deviceQuery = z.object({ deviceId: z.string().regex(/^[A-Za-z0-9_-]{6,40}$/) });

type OfflineOrderRow = OrderRow & { offline_key: string | null; offline_device: string | null; offline_meta: unknown; offline_review: string | null };

interface PassRow {
  id: string;
  issued_at: Date;
  expires_at: Date;
  next_at: Date | null;
}

export async function offlineRoutes(app: FastifyInstance, ctx: AppContext) {
  const S = ctx.cfg.APP_SECRET;
  const tillStaff = requireStaff(S, ["manager", "cashier", "waiter"]);
  const managers = requireStaff(S, ["manager"]);

  // what the POS keeps on the device so it can bill with no internet, with a fresh offline pass
  app.get("/api/offline/bundle", { preHandler: tillStaff, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "offline_billing");
    const { deviceId } = parse(deviceQuery, req.query);
    const issuedAt = new Date();
    const until = new Date(issuedAt.getTime() + t.settings.offline.passHours * 3_600_000);
    const passId = randomUUID();
    await ctx.db.query("INSERT INTO offline_passes (id, tenant_id, device_id, user_id, issued_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6)", [
      passId, t.id, deviceId, req.staff!.userId, issuedAt, until,
    ]);
    // passes only matter for bills that can still be synced
    await ctx.db.query("DELETE FROM offline_passes WHERE tenant_id=$1 AND issued_at < now() - make_interval(days => $2)", [t.id, OFFLINE_MAX_AGE_DAYS + 1]);
    const pass = await signOfflinePass({ id: passId, tenantId: t.id, deviceId, issuedAt, until }, S);
    const [cats, items, tables] = await Promise.all([
      ctx.db.query("SELECT id, name, sort, is_active FROM menu_categories WHERE tenant_id=$1 ORDER BY sort, name", [t.id]),
      ctx.db.query(
        `SELECT id, category_id, name, description, price_paise, tax_rate_bp, is_veg, is_available, image_url, sort, addons
           FROM menu_items WHERE tenant_id=$1 AND NOT is_deleted ORDER BY sort, name`,
        [t.id],
      ),
      ctx.db.query("SELECT id, label, seats, is_active, sort FROM dining_tables WHERE tenant_id=$1 AND is_active ORDER BY sort, label", [t.id]),
    ]);
    return { savedAt: issuedAt.toISOString(), pass, passUntil: until.toISOString(), tax: t.settings.tax, categories: cats.rows, items: items.rows, tables: tables.rows };
  });

  app.post("/api/offline/sync", { preHandler: tillStaff, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req) => {
    const input = parse(offlineSyncInput, req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "offline_billing");
    const results: OfflineSyncResult[] = [];
    // in the device's own numbering, so missing numbers show up
    const orders = [...input.orders].sort((a, b) => a.localNumber - b.localNumber);
    for (const o of orders) {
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
    if (made > now + SKEW_MS) throw new HttpError(400, "This bill's time is in the future. Check the device clock.", "bad_request");
    if (made < now - OFFLINE_MAX_AGE_DAYS * 86_400_000) throw new HttpError(400, `Bills older than ${OFFLINE_MAX_AGE_DAYS} days can't be synced`, "bad_request");
    if (o.paidBy && !CAN_TAKE_PAYMENT.has(staff.role)) throw new HttpError(403, "Only cashiers and managers can record payments", "forbidden");

    const reasons = await passReasons(t, deviceId, o, made);
    if (now - made > t.settings.offline.reviewAfterHours * 3_600_000) reasons.push("late_sync");

    try {
      return await saveBill(t, staff, deviceId, o, reasons);
    } catch (e) {
      // the same bill arriving twice at once: the second one loses the race on the unique key
      if ((e as { code?: string }).code === "23505") {
        const r = await ctx.db.query<OrderRow>("SELECT * FROM orders WHERE tenant_id=$1 AND offline_key=$2", [t.id, o.key]);
        if (r.rows[0]) return { key: o.key, ok: true, duplicate: true, orderId: r.rows[0].id, number: r.rows[0].number, totalPaise: r.rows[0].total_paise };
      }
      throw e;
    }
  }

  /**
   * Why a bill doesn't fit the device's offline pass. A forged pass is refused outright; a
   * real pass the bill falls outside of sends the bill to a manager instead, so a bill sold
   * with a wrong device clock isn't lost.
   */
  async function passReasons(t: Tenant, deviceId: string, o: OfflineOrderInput, made: number): Promise<OfflineReviewReason[]> {
    if (!o.pass) return ["no_pass"];
    let p;
    try {
      p = await verifyOfflinePass(o.pass, S);
    } catch {
      throw new HttpError(400, "This bill's offline pass isn't valid", "bad_request");
    }
    if (p.tenantId !== t.id || p.deviceId !== deviceId) throw new HttpError(400, "This bill's offline pass belongs to another device", "bad_request");
    const r = await ctx.db.query<PassRow>(
      `SELECT p.id, p.issued_at, p.expires_at,
              (SELECT min(n.issued_at) FROM offline_passes n WHERE n.tenant_id=p.tenant_id AND n.device_id=p.device_id AND n.issued_at > p.issued_at) AS next_at
         FROM offline_passes p WHERE p.tenant_id=$1 AND p.device_id=$2 AND p.id=$3`,
      [t.id, deviceId, p.id],
    );
    const row = r.rows[0];
    if (!row) throw new HttpError(400, "This bill's offline pass isn't valid", "bad_request");
    const out: OfflineReviewReason[] = [];
    if (made < row.issued_at.getTime() - SKEW_MS) out.push("before_pass");
    if (made > row.expires_at.getTime() + SKEW_MS) out.push("after_pass");
    if (row.next_at && made > row.next_at.getTime() + SKEW_MS) out.push("superseded");
    return out;
  }

  function saveBill(t: Tenant, staff: StaffClaims, deviceId: string, o: OfflineOrderInput, reasons: OfflineReviewReason[]): Promise<OfflineSyncResult> {
    return withTx(ctx.db, async (c) => {
      // the device's own bill numbers must run on, with nothing missing or used twice
      await c.query("INSERT INTO offline_devices (tenant_id, device_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [t.id, deviceId]);
      const dev = (await c.query<{ last_local_number: number; last_bill_at: Date | null }>(
        "SELECT last_local_number, last_bill_at FROM offline_devices WHERE tenant_id=$1 AND device_id=$2 FOR UPDATE",
        [t.id, deviceId],
      )).rows[0]!;
      const made = new Date(o.createdAt);
      if (o.localNumber <= dev.last_local_number) reasons.push("number_reused");
      else {
        if (dev.last_local_number > 0 && o.localNumber > dev.last_local_number + 1) reasons.push("number_gap");
        if (dev.last_bill_at && made.getTime() < dev.last_bill_at.getTime() - SKEW_MS) reasons.push("time_backwards");
        await c.query("UPDATE offline_devices SET last_local_number=$3, last_bill_at=$4 WHERE tenant_id=$1 AND device_id=$2", [t.id, deviceId, o.localNumber, made]);
      }

      const order = await placeOrder(
        c, t,
        { items: o.items, orderType: o.orderType, tableId: o.tableId, customerName: o.customerName, notes: o.notes },
        // it was already sold while offline, so a dish marked sold out since then still counts
        { source: "pos", userId: staff.userId, allowUnavailable: true },
      );
      const mismatch = order.total_paise !== o.clientTotalPaise;
      if (mismatch) reasons.push("mismatch");
      const review = reasons.length > 0;
      await c.query(
        `UPDATE orders SET offline_key=$3, offline_device=$4, created_at=$5, offline_meta=$6,
            kitchen_visible = NOT $7, offline_review=$8
          WHERE tenant_id=$1 AND id=$2`,
        [t.id, order.id, o.key, deviceId, o.createdAt,
          JSON.stringify({ localNumber: o.localNumber, clientTotalPaise: o.clientTotalPaise, mismatch, reasons, syncedBy: staff.userId, syncedAt: new Date().toISOString() }),
          o.served, review ? "pending" : null],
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
      return { key: o.key, ok: true, orderId: full.id, number: full.number, totalPaise: full.total_paise, mismatch, review };
    });
  }

  // ---------- manager check of offline bills that didn't fit ----------
  app.get("/api/offline/review", { preHandler: managers }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "offline_billing");
    const r = await ctx.db.query<OfflineOrderRow & { synced_by_name: string | null }>(
      `SELECT o.*, u.name AS synced_by_name FROM orders o
         LEFT JOIN users u ON u.tenant_id=o.tenant_id AND u.id = (o.offline_meta->>'syncedBy')::uuid
        WHERE o.tenant_id=$1 AND o.offline_review='pending' ORDER BY o.created_at LIMIT 200`,
      [t.id],
    );
    return {
      bills: r.rows.map((o) => {
        const meta = (o.offline_meta ?? {}) as { reasons?: OfflineReviewReason[]; localNumber?: number; syncedAt?: string; clientTotalPaise?: number };
        return {
          orderId: o.id,
          number: o.number,
          device: o.offline_device,
          localNumber: meta.localNumber ?? null,
          madeAt: o.created_at,
          syncedAt: meta.syncedAt ?? null,
          syncedBy: o.synced_by_name,
          totalPaise: o.total_paise,
          deviceTotalPaise: meta.clientTotalPaise ?? null,
          paymentStatus: o.payment_status,
          reasons: (meta.reasons ?? []).map((k) => ({ key: k, text: OFFLINE_REVIEW_REASONS[k] ?? k })),
        };
      }),
    };
  });

  // approve keeps the bill; reject cancels it (marked refunded if it was paid) so it leaves the sales
  app.post<{ Params: { id: string } }>("/api/offline/review/:id", { preHandler: managers }, async (req) => {
    const v = parse(offlineReviewInput, req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "offline_billing");
    return withTx(ctx.db, async (c) => {
      const o = (await c.query<OfflineOrderRow>("SELECT * FROM orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [t.id, req.params.id])).rows[0];
      if (!o || !o.offline_key) throw notFound("Bill not found");
      if (o.offline_review !== "pending") throw conflict("This bill has already been checked");
      if (v.decision === "reject" && o.status !== "cancelled") {
        // a manager voiding the record: allowed from any status, and paid money is marked owed back
        const voided = (await c.query<OrderRow>(
          `UPDATE orders SET status='cancelled', kitchen_visible=false, updated_at=now(),
              payment_status = CASE WHEN payment_status='paid' THEN 'refunded' ELSE payment_status END
            WHERE tenant_id=$1 AND id=$2 RETURNING *`,
          [t.id, o.id],
        )).rows[0]!;
        await syncOrderStock(c, t, voided);
        await afterCancelled(c, t, voided);
      }
      const meta = { ...((o.offline_meta ?? {}) as object), review: { by: req.staff!.userId, at: new Date().toISOString(), decision: v.decision, note: v.note ?? "" } };
      await c.query("UPDATE orders SET offline_review=$3, offline_meta=$4 WHERE tenant_id=$1 AND id=$2", [
        t.id, o.id, v.decision === "approve" ? "approved" : "rejected", JSON.stringify(meta),
      ]);
      const done = (await c.query<OfflineOrderRow>("SELECT * FROM orders WHERE id=$1", [o.id])).rows[0]!;
      await publishOrder(ctx.bus, c, done, "order.updated");
      return { orderId: o.id, review: done.offline_review, status: done.status, paymentStatus: done.payment_status };
    });
  });
}
