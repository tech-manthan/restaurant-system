import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  RESERVATION_FLOW,
  RESERVATION_STATUSES,
  WAITLIST_STATUSES,
  layoutInput,
  reservationInput,
  splitInput,
  waitlistInput,
  type ModuleKey,
  type ReservationStatus,
} from "@parosa/shared";
import { z } from "zod";
import { requireStaff } from "../auth";
import { tenantById, type AppContext } from "../context";
import { nextCounter, withTx, type Queryable } from "../db";
import { floorEvent } from "../events";
import { badRequest, conflict, notFound } from "../errors";
import { randomToken } from "../security";
import { publishOrder, type OrderRow } from "../services/orders";
import { clearSplits, createSplits, listSplits } from "../services/splits";
import { requireModule } from "../tenant";
import { parse, parsePatch } from "../validate";

const uuid = z.uuid();
const idParam = z.object({ id: uuid });

export interface ReservationRow {
  id: string;
  number: number;
  guest_name: string;
  phone: string;
  party_size: number;
  starts_at: Date;
  duration_min: number;
  table_id: string | null;
  status: ReservationStatus;
}

/** Refuse a booking that overlaps another live booking on the same table. */
export async function assertTableFree(db: Queryable, tenantId: string, tableId: string, startsAt: Date, durationMin: number, exceptId?: string) {
  const t = await db.query("SELECT 1 FROM dining_tables WHERE tenant_id=$1 AND id=$2", [tenantId, tableId]);
  if (!t.rowCount) throw badRequest("That table isn't in this restaurant");
  const r = await db.query<{ number: number }>(
    `SELECT number FROM reservations
      WHERE tenant_id=$1 AND table_id=$2 AND status IN ('requested','booked','seated') AND id IS DISTINCT FROM $5
        AND starts_at < $3::timestamptz + make_interval(mins => $4) AND $3::timestamptz < starts_at + make_interval(mins => duration_min)
      LIMIT 1`,
    [tenantId, tableId, startsAt.toISOString(), durationMin, exceptId ?? null],
  );
  if (r.rows[0]) throw conflict(`That table is already booked then (booking #${r.rows[0].number})`);
}

export async function floorRoutes(app: FastifyInstance, ctx: AppContext) {
  const S = ctx.cfg.APP_SECRET;
  const anyStaff = requireStaff(S, ["manager", "cashier", "kitchen", "waiter"]);
  const floorStaff = requireStaff(S, ["manager", "cashier", "waiter"]);
  const managers = requireStaff(S, ["manager"]);

  async function gate(req: FastifyRequest, key: ModuleKey) {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, key);
    return t;
  }
  const notify = (tenantId: string) => ctx.bus.publish(ctx.db, floorEvent(tenantId));

  // ---------- floor plan ----------
  app.get("/api/floor", { preHandler: anyStaff }, async (req) => {
    const t = await gate(req, "tables_waiter");
    const tables = await ctx.db.query(
      `SELECT dt.id, dt.label, dt.seats, dt.area, dt.pos_x, dt.pos_y, dt.shape, dt.sort,
              coalesce(o.open_orders, 0)::int AS open_orders, coalesce(o.open_total, 0)::int AS open_total_paise, o.oldest_at,
              coalesce(o.unpaid, 0)::int AS unpaid_orders
         FROM dining_tables dt
         LEFT JOIN LATERAL (
           SELECT count(*) AS open_orders, sum(total_paise) AS open_total, min(created_at) AS oldest_at,
                  count(*) FILTER (WHERE payment_status <> 'paid') AS unpaid
             FROM orders
            WHERE table_id = dt.id AND status NOT IN ('cancelled')
              AND (status <> 'completed' OR payment_status <> 'paid')
              AND created_at > now() - interval '18 hours'
         ) o ON true
        WHERE dt.tenant_id=$1 AND dt.is_active
        ORDER BY dt.area, dt.sort, dt.label`,
      [t.id],
    );
    const calls = await ctx.db.query(
      `SELECT c.id, c.table_id, dt.label AS table_label, c.kind, c.status, c.created_at, c.acknowledged_at, u.name AS acknowledged_by_name
         FROM waiter_calls c JOIN dining_tables dt ON dt.id=c.table_id LEFT JOIN users u ON u.id=c.acknowledged_by
        WHERE c.tenant_id=$1 AND c.status <> 'resolved' ORDER BY c.created_at`,
      [t.id],
    );
    const upcoming = t.enabled.includes("reservations")
      ? (
          await ctx.db.query(
            `SELECT id, number, guest_name, party_size, starts_at, table_id, status FROM reservations
              WHERE tenant_id=$1 AND table_id IS NOT NULL AND status IN ('booked','seated')
                AND starts_at < now() + interval '60 minutes' AND starts_at + make_interval(mins => duration_min) > now()`,
            [t.id],
          )
        ).rows
      : [];
    const callsBy = new Map<string, number>();
    for (const c of calls.rows as { table_id: string; status: string }[]) if (c.status === "open") callsBy.set(c.table_id, (callsBy.get(c.table_id) ?? 0) + 1);
    const resBy = new Map((upcoming as { table_id: string }[]).map((r) => [r.table_id, r]));
    return {
      tables: (tables.rows as { id: string; open_orders: number }[]).map((tb) => ({
        ...tb,
        open_calls: callsBy.get(tb.id) ?? 0,
        reservation: resBy.get(tb.id) ?? null,
        state: callsBy.get(tb.id) ? "attention" : tb.open_orders > 0 ? "occupied" : resBy.has(tb.id) ? "reserved" : "free",
      })),
      calls: calls.rows,
    };
  });

  app.put("/api/floor/layout", { preHandler: managers }, async (req) => {
    const t = await gate(req, "tables_waiter");
    const input = parse(layoutInput, req.body);
    await withTx(ctx.db, async (c) => {
      for (const tb of input.tables) {
        const r = await c.query("UPDATE dining_tables SET area=$3, pos_x=$4, pos_y=$5, shape=$6 WHERE tenant_id=$1 AND id=$2", [
          t.id, tb.id, tb.area, tb.posX, tb.posY, tb.shape,
        ]);
        if (!r.rowCount) throw notFound("Table not found");
      }
    });
    await notify(t.id);
    return { ok: true };
  });

  for (const [action, sql] of [
    ["acknowledge", "status='acknowledged', acknowledged_by=$3, acknowledged_at=now() WHERE tenant_id=$1 AND id=$2 AND status='open'"],
    ["resolve", "status='resolved', resolved_at=now(), acknowledged_by=coalesce(acknowledged_by,$3) WHERE tenant_id=$1 AND id=$2 AND status<>'resolved'"],
  ] as const) {
    app.post<{ Params: { id: string } }>(`/api/floor/calls/:id/${action}`, { preHandler: floorStaff }, async (req) => {
      const t = await gate(req, "tables_waiter");
      const { id } = parse(idParam, req.params);
      const r = await ctx.db.query(`UPDATE waiter_calls SET ${sql} RETURNING id, status`, [t.id, id, req.staff!.userId]);
      if (!r.rows[0]) {
        const e = await ctx.db.query("SELECT status FROM waiter_calls WHERE tenant_id=$1 AND id=$2", [t.id, id]);
        if (!e.rows[0]) throw notFound("Call not found");
        return e.rows[0];
      }
      await notify(t.id);
      return r.rows[0];
    });
  }

  // Move an order to another table (guests changed seats).
  app.post<{ Params: { id: string } }>("/api/orders/:id/move", { preHandler: floorStaff }, async (req) => {
    const t = await gate(req, "tables_waiter");
    const { id } = parse(idParam, req.params);
    const { tableId } = parse(z.object({ tableId: uuid }), req.body);
    return withTx(ctx.db, async (c) => {
      const tb = await c.query<{ label: string }>("SELECT label FROM dining_tables WHERE tenant_id=$1 AND id=$2 AND is_active", [t.id, tableId]);
      if (!tb.rows[0]) throw notFound("Table not found");
      const r = await c.query<OrderRow>(
        `UPDATE orders SET table_id=$3, table_label=$4, updated_at=now()
          WHERE tenant_id=$1 AND id=$2 AND status NOT IN ('cancelled','completed') RETURNING *`,
        [t.id, id, tableId, tb.rows[0].label],
      );
      if (!r.rows[0]) throw notFound("Open order not found");
      await publishOrder(ctx.bus, c, r.rows[0], "order.updated");
      return { id: r.rows[0].id, tableId, tableLabel: tb.rows[0].label };
    });
  });

  // ---------- split bills ----------
  app.get<{ Params: { id: string } }>("/api/orders/:id/splits", { preHandler: floorStaff }, async (req) => {
    const t = await gate(req, "split_bills");
    const { id } = parse(idParam, req.params);
    const o = await ctx.db.query("SELECT 1 FROM orders WHERE tenant_id=$1 AND id=$2", [t.id, id]);
    if (!o.rowCount) throw notFound("Order not found");
    return { splits: await listSplits(ctx.db, t.id, id) };
  });

  app.put<{ Params: { id: string } }>("/api/orders/:id/splits", { preHandler: floorStaff }, async (req) => {
    const t = await gate(req, "split_bills");
    const { id } = parse(idParam, req.params);
    const input = parse(splitInput, req.body);
    return { splits: await withTx(ctx.db, (c) => createSplits(c, t.id, id, input)) };
  });

  app.delete<{ Params: { id: string } }>("/api/orders/:id/splits", { preHandler: floorStaff }, async (req) => {
    const t = await gate(req, "split_bills");
    const { id } = parse(idParam, req.params);
    await withTx(ctx.db, (c) => clearSplits(c, t.id, id));
    return { splits: [] };
  });

  // ---------- reservations ----------
  const listQ = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), status: z.enum(RESERVATION_STATUSES).optional() });
  const RES_COLS = `r.id, r.number, r.guest_name, r.phone, r.party_size, r.starts_at, r.duration_min, r.table_id, dt.label AS table_label,
                    r.status, r.source, r.notes, r.created_at`;

  app.get("/api/reservations", { preHandler: floorStaff }, async (req) => {
    const t = await gate(req, "reservations");
    const q = parse(listQ, req.query);
    const r = await ctx.db.query(
      `SELECT ${RES_COLS} FROM reservations r LEFT JOIN dining_tables dt ON dt.id=r.table_id
        WHERE r.tenant_id=$1 AND ($2::date IS NULL OR (r.starts_at AT TIME ZONE $3)::date = $2::date)
          AND ($4::text IS NULL OR r.status=$4)
          AND ($2::date IS NOT NULL OR $4::text IS NOT NULL OR r.starts_at > now() - interval '12 hours')
        ORDER BY r.starts_at LIMIT 300`,
      [t.id, q.date ?? null, t.settings.timezone, q.status ?? null],
    );
    return { reservations: r.rows };
  });

  app.post("/api/reservations", { preHandler: floorStaff }, async (req, reply) => {
    const t = await gate(req, "reservations");
    const input = parse(reservationInput, req.body);
    const startsAt = new Date(input.startsAt);
    const row = await withTx(ctx.db, async (c) => {
      if (input.tableId) await assertTableFree(c, t.id, input.tableId, startsAt, input.durationMin);
      const number = await nextCounter(c, t.id, "reservation");
      const r = await c.query(
        `INSERT INTO reservations (tenant_id, number, guest_name, phone, party_size, starts_at, duration_min, table_id, notes, public_token, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [t.id, number, input.guestName, input.phone, input.partySize, startsAt, input.durationMin, input.tableId, input.notes, randomToken(12), req.staff!.userId],
      );
      return r.rows[0] as { id: string };
    });
    await notify(t.id);
    reply.code(201);
    return getReservation(ctx.db, t.id, row.id);
  });

  app.patch<{ Params: { id: string } }>("/api/reservations/:id", { preHandler: floorStaff }, async (req) => {
    const t = await gate(req, "reservations");
    const { id } = parse(idParam, req.params);
    const input = parsePatch(reservationInput, req.body);
    await withTx(ctx.db, async (c) => {
      const cur = (await c.query<ReservationRow>("SELECT * FROM reservations WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [t.id, id])).rows[0];
      if (!cur) throw notFound("Booking not found");
      if (!["requested", "booked"].includes(cur.status)) throw conflict("Only upcoming bookings can be changed");
      const startsAt = input.startsAt ? new Date(input.startsAt) : cur.starts_at;
      const duration = input.durationMin ?? cur.duration_min;
      const tableId = input.tableId === undefined ? cur.table_id : input.tableId;
      if (tableId) await assertTableFree(c, t.id, tableId, startsAt, duration, id);
      await c.query(
        `UPDATE reservations SET guest_name=coalesce($3,guest_name), phone=coalesce($4,phone), party_size=coalesce($5,party_size),
                starts_at=$6, duration_min=$7, table_id=$8, notes=coalesce($9,notes), updated_at=now()
          WHERE tenant_id=$1 AND id=$2`,
        [t.id, id, input.guestName ?? null, input.phone ?? null, input.partySize ?? null, startsAt, duration, tableId, input.notes ?? null],
      );
    });
    await notify(t.id);
    return getReservation(ctx.db, t.id, id);
  });

  app.post<{ Params: { id: string } }>("/api/reservations/:id/status", { preHandler: floorStaff }, async (req) => {
    const t = await gate(req, "reservations");
    const { id } = parse(idParam, req.params);
    const { status, tableId } = parse(z.object({ status: z.enum(RESERVATION_STATUSES), tableId: uuid.optional() }), req.body);
    await withTx(ctx.db, async (c) => {
      const cur = (await c.query<ReservationRow>("SELECT * FROM reservations WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [t.id, id])).rows[0];
      if (!cur) throw notFound("Booking not found");
      if (!RESERVATION_FLOW[cur.status].includes(status)) throw conflict(`A ${cur.status} booking can't be marked ${status}`);
      const table = tableId ?? cur.table_id;
      if (tableId && tableId !== cur.table_id) await assertTableFree(c, t.id, tableId, cur.starts_at, cur.duration_min, id);
      await c.query("UPDATE reservations SET status=$3, table_id=$4, updated_at=now() WHERE tenant_id=$1 AND id=$2", [t.id, id, status, table]);
    });
    await notify(t.id);
    return getReservation(ctx.db, t.id, id);
  });

  // ---------- waitlist ----------
  const WL_COLS = `w.id, w.guest_name, w.phone, w.party_size, w.quoted_min, w.status, w.table_id, dt.label AS table_label, w.notes,
                   w.public_token, w.notified_at, w.seated_at, w.created_at`;

  app.get("/api/waitlist", { preHandler: floorStaff }, async (req) => {
    const t = await gate(req, "reservations");
    const r = await ctx.db.query(
      `SELECT ${WL_COLS} FROM waitlist w LEFT JOIN dining_tables dt ON dt.id=w.table_id
        WHERE w.tenant_id=$1 AND (w.status IN ('waiting','notified') OR w.created_at > now() - interval '12 hours')
        ORDER BY (w.status IN ('waiting','notified')) DESC, w.created_at`,
      [t.id],
    );
    return { waitlist: r.rows };
  });

  app.post("/api/waitlist", { preHandler: floorStaff }, async (req, reply) => {
    const t = await gate(req, "reservations");
    const input = parse(waitlistInput, req.body);
    const r = await ctx.db.query(
      `INSERT INTO waitlist (tenant_id, guest_name, phone, party_size, quoted_min, notes, public_token)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [t.id, input.guestName, input.phone, input.partySize, input.quotedMin, input.notes, randomToken(12)],
    );
    await notify(t.id);
    reply.code(201);
    return (await ctx.db.query(`SELECT ${WL_COLS} FROM waitlist w LEFT JOIN dining_tables dt ON dt.id=w.table_id WHERE w.id=$1`, [r.rows[0]!.id])).rows[0];
  });

  app.post<{ Params: { id: string } }>("/api/waitlist/:id/status", { preHandler: floorStaff }, async (req) => {
    const t = await gate(req, "reservations");
    const { id } = parse(idParam, req.params);
    const { status, tableId } = parse(z.object({ status: z.enum(WAITLIST_STATUSES), tableId: uuid.optional() }), req.body);
    if (tableId) {
      const tb = await ctx.db.query("SELECT 1 FROM dining_tables WHERE tenant_id=$1 AND id=$2", [t.id, tableId]);
      if (!tb.rowCount) throw badRequest("That table isn't in this restaurant");
    }
    const r = await ctx.db.query(
      `UPDATE waitlist SET status=$3, table_id=coalesce($4, table_id),
              notified_at = CASE WHEN $3='notified' THEN now() ELSE notified_at END,
              seated_at = CASE WHEN $3='seated' THEN now() ELSE seated_at END
        WHERE tenant_id=$1 AND id=$2 AND status IN ('waiting','notified') RETURNING id`,
      [t.id, id, status, tableId ?? null],
    );
    if (!r.rowCount) throw notFound("Waiting guest not found");
    await notify(t.id);
    return (await ctx.db.query(`SELECT ${WL_COLS} FROM waitlist w LEFT JOIN dining_tables dt ON dt.id=w.table_id WHERE w.id=$1`, [id])).rows[0];
  });
}

export async function getReservation(db: Queryable, tenantId: string, id: string) {
  const r = await db.query(
    `SELECT r.id, r.number, r.guest_name, r.phone, r.party_size, r.starts_at, r.duration_min, r.table_id, dt.label AS table_label,
            r.status, r.source, r.notes, r.created_at
       FROM reservations r LEFT JOIN dining_tables dt ON dt.id=r.table_id WHERE r.tenant_id=$1 AND r.id=$2`,
    [tenantId, id],
  );
  if (!r.rows[0]) throw notFound("Booking not found");
  return r.rows[0];
}
