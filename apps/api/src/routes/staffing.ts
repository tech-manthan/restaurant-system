import type { FastifyInstance } from "fastify";
import { attendanceEditInput, formatINR, shareTips, shiftInput, tipInput } from "@parosa/shared";
import { z } from "zod";
import { requireStaff } from "../auth";
import { tenantById, type AppContext } from "../context";
import { withTx, type Queryable } from "../db";
import { badRequest, conflict, forbidden, notFound } from "../errors";
import { requireModule, type Tenant } from "../tenant";
import { parse } from "../validate";

const range = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
}).refine((r) => new Date(r.to) > new Date(r.from), { message: "The end must be after the start", path: ["to"] })
  .refine((r) => new Date(r.to).getTime() - new Date(r.from).getTime() <= 62 * 86400_000, { message: "Pick at most two months", path: ["to"] });

async function assertTeammate(db: AppContext["db"], t: Tenant, userId: string) {
  const r = await db.query("SELECT 1 FROM users WHERE tenant_id=$1 AND id=$2 AND is_active", [t.id, userId]);
  if (!r.rowCount) throw badRequest("That person isn't on your team");
}

/** Minutes each person was clocked in inside [from, to). Open shifts count up to now. */
async function workedMinutes(db: AppContext["db"], t: Tenant, from: string, to: string, roles: string[]) {
  const r = await db.query<{ user_id: string; name: string; role: string; minutes: number }>(
    `SELECT a.user_id, u.name, u.role,
            floor(sum(extract(epoch FROM least(coalesce(a.clock_out_at, now()), $3::timestamptz) - greatest(a.clock_in_at, $2::timestamptz))) / 60)::int AS minutes
       FROM attendance a JOIN users u ON u.id=a.user_id
      WHERE a.tenant_id=$1 AND a.clock_in_at < $3 AND coalesce(a.clock_out_at, now()) > $2 AND u.role = ANY($4::text[])
      GROUP BY a.user_id, u.name, u.role`,
    [t.id, from, to, roles],
  );
  return r.rows.filter((x) => x.minutes > 0);
}

export async function staffingRoutes(app: FastifyInstance, ctx: AppContext) {
  const S = ctx.cfg.APP_SECRET;
  const managers = requireStaff(S, ["manager"]);
  const anyStaff = requireStaff(S, ["manager", "cashier", "kitchen", "waiter"]);
  const cashiers = requireStaff(S, ["manager", "cashier"]);

  const staffTenant = async (tenantId: string) => {
    const t = await tenantById(ctx, tenantId);
    requireModule(t, "staff_shifts");
    return t;
  };

  // ---------------- roster ----------------
  app.get("/api/shifts", { preHandler: anyStaff }, async (req) => {
    const q = parse(range, req.query);
    const t = await staffTenant(req.staff!.tenantId);
    const r = await ctx.db.query(
      `SELECT s.id, s.user_id AS "userId", u.name, u.role, s.starts_at AS "startsAt", s.ends_at AS "endsAt", s.notes
         FROM shifts s JOIN users u ON u.id=s.user_id
        WHERE s.tenant_id=$1 AND s.starts_at < $3 AND s.ends_at > $2 ORDER BY s.starts_at`,
      [t.id, q.from, q.to],
    );
    return { shifts: r.rows };
  });

  const overlap = async (t: Tenant, userId: string, startsAt: string, endsAt: string, exceptId?: string) => {
    const r = await ctx.db.query(
      "SELECT 1 FROM shifts WHERE tenant_id=$1 AND user_id=$2 AND starts_at < $4 AND ends_at > $3 AND ($5::uuid IS NULL OR id <> $5)",
      [t.id, userId, startsAt, endsAt, exceptId ?? null],
    );
    if (r.rowCount) throw conflict("This person already has a shift at that time");
  };

  app.post("/api/shifts", { preHandler: managers }, async (req, reply) => {
    const v = parse(shiftInput, req.body);
    const t = await staffTenant(req.staff!.tenantId);
    await assertTeammate(ctx.db, t, v.userId);
    await overlap(t, v.userId, v.startsAt, v.endsAt);
    const r = await ctx.db.query(
      `INSERT INTO shifts (tenant_id, user_id, starts_at, ends_at, notes) VALUES ($1,$2,$3,$4,$5)
       RETURNING id, user_id AS "userId", starts_at AS "startsAt", ends_at AS "endsAt", notes`,
      [t.id, v.userId, v.startsAt, v.endsAt, v.notes],
    );
    reply.code(201);
    return r.rows[0];
  });

  app.put<{ Params: { id: string } }>("/api/shifts/:id", { preHandler: managers }, async (req) => {
    const v = parse(shiftInput, req.body);
    const t = await staffTenant(req.staff!.tenantId);
    await assertTeammate(ctx.db, t, v.userId);
    await overlap(t, v.userId, v.startsAt, v.endsAt, req.params.id);
    const r = await ctx.db.query(
      `UPDATE shifts SET user_id=$3, starts_at=$4, ends_at=$5, notes=$6 WHERE tenant_id=$1 AND id=$2
       RETURNING id, user_id AS "userId", starts_at AS "startsAt", ends_at AS "endsAt", notes`,
      [t.id, req.params.id, v.userId, v.startsAt, v.endsAt, v.notes],
    );
    if (!r.rows[0]) throw notFound("Shift not found");
    return r.rows[0];
  });

  app.delete<{ Params: { id: string } }>("/api/shifts/:id", { preHandler: managers }, async (req) => {
    const t = await staffTenant(req.staff!.tenantId);
    const r = await ctx.db.query("DELETE FROM shifts WHERE tenant_id=$1 AND id=$2", [t.id, req.params.id]);
    if (!r.rowCount) throw notFound("Shift not found");
    return { ok: true };
  });

  // ---------------- attendance ----------------
  app.get("/api/me/attendance", { preHandler: anyStaff }, async (req) => {
    const t = await staffTenant(req.staff!.tenantId);
    const open = await ctx.db.query(
      `SELECT id, clock_in_at AS "clockInAt" FROM attendance WHERE tenant_id=$1 AND user_id=$2 AND clock_out_at IS NULL`,
      [t.id, req.staff!.userId],
    );
    const next = await ctx.db.query(
      `SELECT id, starts_at AS "startsAt", ends_at AS "endsAt", notes FROM shifts WHERE tenant_id=$1 AND user_id=$2 AND ends_at > now() ORDER BY starts_at LIMIT 5`,
      [t.id, req.staff!.userId],
    );
    return { open: open.rows[0] ?? null, upcoming: next.rows };
  });

  app.post("/api/attendance/clock-in", { preHandler: anyStaff }, async (req, reply) => {
    const t = await staffTenant(req.staff!.tenantId);
    try {
      const r = await ctx.db.query(
        `INSERT INTO attendance (tenant_id, user_id, clock_in_at) VALUES ($1,$2,now()) RETURNING id, clock_in_at AS "clockInAt"`,
        [t.id, req.staff!.userId],
      );
      reply.code(201);
      return r.rows[0];
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw conflict("You're already clocked in");
      throw e;
    }
  });

  app.post("/api/attendance/clock-out", { preHandler: anyStaff }, async (req) => {
    const t = await staffTenant(req.staff!.tenantId);
    const r = await ctx.db.query(
      `UPDATE attendance SET clock_out_at = greatest(now(), clock_in_at + interval '1 second')
        WHERE tenant_id=$1 AND user_id=$2 AND clock_out_at IS NULL RETURNING id, clock_in_at AS "clockInAt", clock_out_at AS "clockOutAt"`,
      [t.id, req.staff!.userId],
    );
    if (!r.rows[0]) throw conflict("You aren't clocked in");
    return r.rows[0];
  });

  app.get("/api/attendance", { preHandler: managers }, async (req) => {
    const q = parse(range, req.query);
    const t = await staffTenant(req.staff!.tenantId);
    const r = await ctx.db.query(
      `SELECT a.id, a.user_id AS "userId", u.name, u.role, a.clock_in_at AS "clockInAt", a.clock_out_at AS "clockOutAt", a.notes,
              e.name AS "editedBy"
         FROM attendance a JOIN users u ON u.id=a.user_id LEFT JOIN users e ON e.id=a.edited_by
        WHERE a.tenant_id=$1 AND a.clock_in_at < $3 AND coalesce(a.clock_out_at, now()) > $2 ORDER BY a.clock_in_at DESC`,
      [t.id, q.from, q.to],
    );
    return { attendance: r.rows };
  });

  app.patch<{ Params: { id: string } }>("/api/attendance/:id", { preHandler: managers }, async (req) => {
    const v = parse(attendanceEditInput, req.body);
    const t = await staffTenant(req.staff!.tenantId);
    try {
      const r = await ctx.db.query(
        `UPDATE attendance SET clock_in_at=$3, clock_out_at=$4, notes=$5, edited_by=$6 WHERE tenant_id=$1 AND id=$2
         RETURNING id, clock_in_at AS "clockInAt", clock_out_at AS "clockOutAt", notes`,
        [t.id, req.params.id, v.clockInAt, v.clockOutAt, v.notes, req.staff!.userId],
      );
      if (!r.rows[0]) throw notFound("Attendance entry not found");
      return r.rows[0];
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw conflict("This person already has an open clock-in");
      throw e;
    }
  });

  // ---------------- tips ----------------
  app.post("/api/tips", { preHandler: cashiers }, async (req, reply) => {
    const v = parse(tipInput, req.body);
    const t = await staffTenant(req.staff!.tenantId);
    // a made-up tip is paid out of the till at payout time, so big ones are a manager's call
    if (req.staff!.role === "cashier" && v.amountPaise > t.settings.tips.cashierMaxPaise) {
      throw forbidden(`Tips over ${formatINR(t.settings.tips.cashierMaxPaise)} need a manager to record them`);
    }
    if (v.orderId) {
      const o = await ctx.db.query<{ total_paise: number; status: string }>("SELECT total_paise, status FROM orders WHERE tenant_id=$1 AND id=$2", [t.id, v.orderId]);
      if (!o.rowCount) throw badRequest("That order wasn't found");
      if (o.rows[0]!.status === "cancelled") throw badRequest("That order was cancelled");
    }
    const r = await ctx.db.query(
      `INSERT INTO tips (tenant_id, order_id, amount_paise, method, note, recorded_by) VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id, amount_paise AS "amountPaise", method, note, created_at AS "createdAt"`,
      [t.id, v.orderId, v.amountPaise, v.method, v.note, req.staff!.userId],
    );
    reply.code(201);
    return r.rows[0];
  });

  const tipSummary = async (t: Tenant, from: string, to: string, db: Queryable = ctx.db) => {
    const tips = await db.query<{ total: number; count: number }>(
      `SELECT coalesce(sum(amount_paise),0)::float8 AS total, count(*)::int AS count FROM tips
        WHERE tenant_id=$1 AND payout_id IS NULL AND created_at >= $2 AND created_at < $3`,
      [t.id, from, to],
    );
    const worked = await workedMinutes(ctx.db, t, from, to, t.settings.tips.roles);
    const shares = shareTips(tips.rows[0]!.total, worked.map((w) => ({ userId: w.user_id, minutes: w.minutes })), t.settings.tips.pool);
    return {
      totalPaise: tips.rows[0]!.total,
      tipCount: tips.rows[0]!.count,
      pool: t.settings.tips.pool,
      shares: worked.map((w) => ({ userId: w.user_id, name: w.name, role: w.role, minutes: w.minutes, sharePaise: shares.get(w.user_id) ?? 0 })),
    };
  };

  app.get("/api/tips/summary", { preHandler: managers }, async (req) => {
    const q = parse(range, req.query);
    const t = await staffTenant(req.staff!.tenantId);
    const payouts = await ctx.db.query(
      `SELECT id, period_from AS "from", period_to AS "to", total_paise AS "totalPaise", pool, shares, created_at AS "createdAt"
         FROM tip_payouts WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 20`,
      [t.id],
    );
    return { ...(await tipSummary(t, q.from, q.to)), payouts: payouts.rows };
  });

  app.post("/api/tips/payouts", { preHandler: managers }, async (req, reply) => {
    const q = parse(range, req.body);
    const t = await staffTenant(req.staff!.tenantId);
    return withTx(ctx.db, async (c) => {
      // hold new tips back for the moment this takes, so the total shared is exactly the tips marked paid
      await c.query("LOCK TABLE tips IN SHARE ROW EXCLUSIVE MODE");
      const s = await tipSummary(t, q.from, q.to, c);
      if (s.totalPaise <= 0) throw conflict("There are no tips to share in this period");
      if (!s.shares.length) throw conflict("Nobody in the tip pool clocked in during this period");
      const p = await c.query<{ id: string }>(
        `INSERT INTO tip_payouts (tenant_id, period_from, period_to, total_paise, pool, shares, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [t.id, q.from, q.to, s.totalPaise, s.pool, JSON.stringify(s.shares), req.staff!.userId],
      );
      await c.query("UPDATE tips SET payout_id=$4 WHERE tenant_id=$1 AND payout_id IS NULL AND created_at >= $2 AND created_at < $3", [t.id, q.from, q.to, p.rows[0]!.id]);
      reply.code(201);
      return { id: p.rows[0]!.id, ...s };
    });
  });
}
