import type { FastifyInstance } from "fastify";
import { ORDER_STATUSES, PAYMENT_METHODS, placeOrderInput, type OrderStatus, type Role } from "@parosa/shared";
import { z } from "zod";
import { requireStaff, signStreamTicket, verifyStreamTicket } from "../auth";
import { tenantById, type AppContext } from "../context";
import { withTx } from "../db";
import { forbidden, unauthorized } from "../errors";
import { streamEvents } from "../sse";
import { getInvoice, issueInvoice } from "../services/invoices";
import { recordCounterPayment } from "../services/payments";
import { getOrder, loadOrders, placeOrder, publishOrder, setOrderStatus, type OrderRow } from "../services/orders";
import { syncOrderStock } from "../services/inventory";
import { afterCancelled } from "../services/rewards";
import { notifyPlatform } from "../delivery/service";
import { requireModule } from "../tenant";
import { parse } from "../validate";

/** Which roles may move an order into each status. */
const STATUS_ROLES: Record<OrderStatus, Role[]> = {
  placed: [],
  accepted: ["manager", "cashier", "kitchen", "waiter"],
  preparing: ["manager", "cashier", "kitchen"],
  ready: ["manager", "cashier", "kitchen"],
  served: ["manager", "cashier", "waiter"],
  completed: ["manager", "cashier"],
  cancelled: ["manager", "cashier"],
};

export async function orderRoutes(app: FastifyInstance, ctx: AppContext) {
  const S = ctx.cfg.APP_SECRET;
  const anyStaff = requireStaff(S, ["manager", "cashier", "kitchen", "waiter"]);
  const tillStaff = requireStaff(S, ["manager", "cashier", "waiter"]);
  const cashiers = requireStaff(S, ["manager", "cashier"]);

  const listQuery = z.object({
    status: z.string().optional(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    active: z.enum(["true", "false"]).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  });

  app.get("/api/orders", { preHandler: anyStaff }, async (req) => {
    const q = parse(listQuery, req.query);
    const t = await tenantById(ctx, req.staff!.tenantId);
    const where = ["o.tenant_id=$1"];
    const vals: unknown[] = [t.id];
    if (q.status) {
      const sts = q.status.split(",").filter((s) => (ORDER_STATUSES as readonly string[]).includes(s));
      vals.push(sts);
      where.push(`o.status = ANY($${vals.length}::text[])`);
    }
    if (q.active === "true") where.push("o.status NOT IN ('completed','cancelled')");
    if (q.date) {
      vals.push(q.date, t.settings.timezone);
      where.push(`(o.created_at AT TIME ZONE $${vals.length})::date = $${vals.length - 1}::date`);
    }
    vals.push(q.limit);
    const r = await ctx.db.query<OrderRow & { invoice_id: string | null }>(
      `SELECT o.*, i.id AS invoice_id FROM orders o LEFT JOIN invoices i ON i.order_id=o.id
        WHERE ${where.join(" AND ")} ORDER BY o.created_at DESC LIMIT $${vals.length}`,
      vals,
    );
    return { orders: await loadOrders(ctx.db, r.rows) };
  });

  app.get<{ Params: { id: string } }>("/api/orders/:id", { preHandler: anyStaff }, async (req) => getOrder(ctx.db, req.staff!.tenantId, req.params.id));

  // POS / waiter order entry
  app.post("/api/orders", { preHandler: tillStaff }, async (req, reply) => {
    const input = parse(placeOrderInput, req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "pos");
    const order = await withTx(ctx.db, async (c) => {
      const o = await placeOrder(c, t, input, { source: "pos", userId: req.staff!.userId });
      await publishOrder(ctx.bus, c, o, "order.created");
      return o;
    });
    reply.code(201);
    return order;
  });

  app.post<{ Params: { id: string } }>("/api/orders/:id/status", { preHandler: anyStaff }, async (req) => {
    const { status } = parse(z.object({ status: z.enum(ORDER_STATUSES) }), req.body);
    const role = req.staff!.role;
    if (role !== "owner" && !STATUS_ROLES[status].includes(role)) throw forbidden(`Your role can't mark orders ${status}`);
    const t = await tenantById(ctx, req.staff!.tenantId);
    const o = await withTx(ctx.db, async (c) => {
      if (status === "cancelled" && role !== "owner" && role !== "manager") {
        // cancelling a paid bill takes the money out of the books, so it's a manager's call
        const cur = await c.query<{ payment_status: string }>("SELECT payment_status FROM orders WHERE tenant_id=$1 AND id=$2", [req.staff!.tenantId, req.params.id]);
        if (cur.rows[0]?.payment_status === "paid") throw forbidden("Only a manager can cancel a paid order");
      }
      const updated = await setOrderStatus(c, req.staff!.tenantId, req.params.id, status);
      await syncOrderStock(c, t, updated);
      if (updated.status === "cancelled") await afterCancelled(c, t, updated);
      await publishOrder(ctx.bus, c, updated, "order.updated");
      return updated;
    });
    await notifyPlatform(ctx, t, o, o.status);
    return getOrder(ctx.db, o.tenant_id, o.id);
  });

  app.post<{ Params: { id: string } }>("/api/orders/:id/payments", { preHandler: cashiers }, async (req) => {
    const { method, splitId } = parse(z.object({ method: z.enum(PAYMENT_METHODS).exclude(["online"]), splitId: z.uuid().optional() }), req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    const r = await recordCounterPayment(ctx, t, req.params.id, method, req.staff!.userId, splitId);
    return { order: await getOrder(ctx.db, t.id, r.order.id), invoice: r.invoice };
  });

  app.post<{ Params: { id: string } }>("/api/orders/:id/invoice", { preHandler: cashiers }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "invoices");
    return withTx(ctx.db, (c) => issueInvoice(c, t, req.params.id));
  });

  // ---- kitchen display ----
  app.get("/api/kitchen/orders", { preHandler: anyStaff }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "kds");
    const r = await ctx.db.query<OrderRow>(
      `SELECT * FROM orders WHERE tenant_id=$1 AND kitchen_visible AND
         (status IN ('placed','accepted','preparing') OR (status='ready' AND updated_at > now() - interval '30 minutes'))
       ORDER BY created_at`,
      [t.id],
    );
    const orders = await loadOrders(ctx.db, r.rows);
    // a kitchen station (say the bar) sees only its own dishes
    const stationId = (req.query as { station?: string }).station;
    const station = stationId ? t.settings.hardware.stations.find((s) => s.id === stationId) : undefined;
    if (!station?.categoryIds.length) return { orders };
    const cats = await ctx.db.query<{ id: string }>("SELECT id FROM menu_items WHERE tenant_id=$1 AND category_id = ANY($2::uuid[])", [t.id, station.categoryIds]);
    const mine = new Set(cats.rows.map((c) => c.id));
    return {
      orders: orders
        .map((o) => ({ ...o, items: o.items.filter((i) => i.menu_item_id && mine.has(i.menu_item_id)) }))
        .filter((o) => o.items.length > 0),
    };
  });

  // live events for POS / kitchen / dashboard. EventSource can't send headers, so the app first
  // swaps its login for a two-minute ticket and opens the stream with that; the login never sits in a URL.
  app.post("/api/stream/ticket", { preHandler: anyStaff }, async (req) => ({ ticket: await signStreamTicket(req.staff!, S) }));

  app.get("/api/stream", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const ticket = (req.query as { ticket?: string }).ticket;
    if (!ticket) throw unauthorized();
    let t: { userId: string; tenantId: string };
    try {
      t = await verifyStreamTicket(ticket, S);
    } catch {
      throw unauthorized("Your session has expired. Please sign in again.");
    }
    const ok = await ctx.db.query("SELECT 1 FROM users u JOIN tenants x ON x.id=u.tenant_id WHERE u.id=$1 AND u.tenant_id=$2 AND u.is_active AND x.status='active'", [t.userId, t.tenantId]);
    if (!ok.rows[0]) throw unauthorized("Your session has ended. Please sign in again.");
    streamEvents(req, reply, ctx.bus, (e) => e.tenantId === t.tenantId, (e) => ({
      type: e.type, orderId: e.orderId, status: e.status, paymentStatus: e.paymentStatus, kitchenVisible: e.kitchenVisible,
    }));
  });

  // ---- invoices ----
  app.get("/api/invoices", { preHandler: cashiers }, async (req) => {
    const r = await ctx.db.query(
      `SELECT i.id, i.invoice_no, i.total_paise, i.issued_at, i.order_id, o.number AS order_number
         FROM invoices i JOIN orders o ON o.id=i.order_id WHERE i.tenant_id=$1 ORDER BY i.issued_at DESC LIMIT 200`,
      [req.staff!.tenantId],
    );
    return { invoices: r.rows };
  });

  app.get<{ Params: { id: string } }>("/api/invoices/:id", { preHandler: anyStaff }, async (req) => getInvoice(ctx.db, req.staff!.tenantId, req.params.id));
}
