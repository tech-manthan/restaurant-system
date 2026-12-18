import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireStaff } from "../auth";
import type { AppContext } from "../context";
import { conflict, notFound } from "../errors";
import { randomToken } from "../security";
import { parse, parsePatch } from "../validate";

const tableInput = z.object({
  label: z.string().min(1).max(40),
  seats: z.number().int().min(1).max(50).default(4),
  sort: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

function withUrl(publicUrl: string, slug: string) {
  return (t: { qr_token: string }) => ({ ...t, qr_url: `${publicUrl.replace(/\/$/, "")}/r/${slug}/t/${t.qr_token}` });
}

export async function tableRoutes(app: FastifyInstance, ctx: AppContext) {
  const S = ctx.cfg.APP_SECRET;
  const anyStaff = requireStaff(S, ["manager", "cashier", "kitchen", "waiter"]);
  const managers = requireStaff(S, ["manager"]);

  async function slugOf(tenantId: string) {
    return (await ctx.db.query<{ slug: string }>("SELECT slug FROM tenants WHERE id=$1", [tenantId])).rows[0]!.slug;
  }

  app.get("/api/tables", { preHandler: anyStaff }, async (req) => {
    const r = await ctx.db.query<{ qr_token: string }>(
      "SELECT id, label, seats, qr_token, is_active, sort FROM dining_tables WHERE tenant_id=$1 ORDER BY sort, label",
      [req.staff!.tenantId],
    );
    return { tables: r.rows.map(withUrl(ctx.cfg.PUBLIC_URL, await slugOf(req.staff!.tenantId))) };
  });

  app.post("/api/tables", { preHandler: managers }, async (req, reply) => {
    const input = parse(tableInput, req.body);
    try {
      const r = await ctx.db.query<{ qr_token: string }>(
        "INSERT INTO dining_tables (tenant_id, label, seats, sort, is_active, qr_token) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, label, seats, qr_token, is_active, sort",
        [req.staff!.tenantId, input.label, input.seats, input.sort, input.isActive, randomToken(12)],
      );
      reply.code(201);
      return withUrl(ctx.cfg.PUBLIC_URL, await slugOf(req.staff!.tenantId))(r.rows[0]!);
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw conflict("A table with that name already exists");
      throw e;
    }
  });

  app.patch<{ Params: { id: string } }>("/api/tables/:id", { preHandler: managers }, async (req) => {
    const input = parsePatch(tableInput, req.body);
    const r = await ctx.db.query<{ qr_token: string }>(
      `UPDATE dining_tables SET label=coalesce($3,label), seats=coalesce($4,seats), sort=coalesce($5,sort), is_active=coalesce($6,is_active)
        WHERE tenant_id=$1 AND id=$2 RETURNING id, label, seats, qr_token, is_active, sort`,
      [req.staff!.tenantId, req.params.id, input.label ?? null, input.seats ?? null, input.sort ?? null, input.isActive ?? null],
    );
    if (!r.rows[0]) throw notFound("Table not found");
    return withUrl(ctx.cfg.PUBLIC_URL, await slugOf(req.staff!.tenantId))(r.rows[0]);
  });

  // a new QR token stops old printed codes (e.g. a photographed one) from working
  app.post<{ Params: { id: string } }>("/api/tables/:id/rotate-qr", { preHandler: managers }, async (req) => {
    const r = await ctx.db.query<{ qr_token: string }>(
      "UPDATE dining_tables SET qr_token=$3 WHERE tenant_id=$1 AND id=$2 RETURNING id, label, seats, qr_token, is_active, sort",
      [req.staff!.tenantId, req.params.id, randomToken(12)],
    );
    if (!r.rows[0]) throw notFound("Table not found");
    return withUrl(ctx.cfg.PUBLIC_URL, await slugOf(req.staff!.tenantId))(r.rows[0]);
  });

  app.delete<{ Params: { id: string } }>("/api/tables/:id", { preHandler: managers }, async (req) => {
    const r = await ctx.db.query("DELETE FROM dining_tables WHERE tenant_id=$1 AND id=$2", [req.staff!.tenantId, req.params.id]);
    if (!r.rowCount) throw notFound("Table not found");
    return { ok: true };
  });
}
