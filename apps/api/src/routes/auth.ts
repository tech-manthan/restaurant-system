import type { FastifyInstance } from "fastify";
import { defaultModules, defaultSettings, signupInput } from "@parosa/shared";
import { z } from "zod";
import { requireStaff, signStaffToken } from "../auth";
import { tenantById, type AppContext } from "../context";
import { withTx } from "../db";
import { conflict, forbidden, unauthorized } from "../errors";
import { hashPassword, verifyPassword } from "../security";
import { moduleView, publicTenant } from "../tenant";
import { parse } from "../validate";

export const RESERVED = new Set(["admin", "api", "app", "www", "login", "signup", "static", "assets", "r", "invoice", "help"]);

export async function authRoutes(app: FastifyInstance, ctx: AppContext) {
  app.post("/api/auth/signup", { config: { rateLimit: { max: 10, timeWindow: "1 hour" } } }, async (req, reply) => {
    if (!ctx.cfg.ALLOW_SIGNUP) throw forbidden("New restaurant sign-up is closed on this server");
    const input = parse(signupInput, req.body);
    if (RESERVED.has(input.slug)) throw conflict("That web address is reserved. Please pick another.");
    if (ctx.cfg.DEPLOY_MODE === "selfhost") {
      const count = (await ctx.db.query<{ n: number }>("SELECT count(*)::int AS n FROM tenants")).rows[0]!.n;
      const max = ctx.licence.valid ? ctx.licence.payload!.maxTenants : 1;
      if (count >= max) throw forbidden(`This installation's licence allows ${max} restaurant${max === 1 ? "" : "s"}`);
    }
    const passwordHash = await hashPassword(input.password);
    const settings = defaultSettings();
    settings.branding.displayName = input.restaurantName;
    const result = await withTx(ctx.db, async (c) => {
      const exists = await c.query("SELECT 1 FROM tenants WHERE slug=$1", [input.slug]);
      if (exists.rowCount) throw conflict("That web address is taken. Please pick another.");
      const t = await c.query<{ id: string }>(
        "INSERT INTO tenants (slug, name, settings, modules) VALUES ($1,$2,$3,$4) RETURNING id",
        [input.slug, input.restaurantName, JSON.stringify(settings), JSON.stringify(defaultModules())],
      );
      const u = await c.query<{ id: string }>(
        "INSERT INTO users (tenant_id, email, name, password_hash, role) VALUES ($1,$2,$3,$4,'owner') RETURNING id",
        [t.rows[0]!.id, input.email.toLowerCase(), input.ownerName, passwordHash],
      );
      return { tenantId: t.rows[0]!.id, userId: u.rows[0]!.id };
    });
    const token = await signStaffToken({ ...result, role: "owner", name: input.ownerName }, ctx.cfg.APP_SECRET);
    reply.code(201);
    return { token, tenantSlug: input.slug };
  });

  const loginInput = z.object({ slug: z.string().min(1).max(60), email: z.string().email(), password: z.string().min(1).max(200) });

  app.post("/api/auth/login", { config: { rateLimit: { max: 20, timeWindow: "15 minutes" } } }, async (req) => {
    const input = parse(loginInput, req.body);
    const r = await ctx.db.query<{ id: string; tenant_id: string; name: string; role: string; password_hash: string; is_active: boolean }>(
      `SELECT u.id, u.tenant_id, u.name, u.role, u.password_hash, u.is_active
         FROM users u JOIN tenants t ON t.id = u.tenant_id
        WHERE t.slug=$1 AND u.email=$2 AND t.status='active'`,
      [input.slug.toLowerCase(), input.email.toLowerCase()],
    );
    const u = r.rows[0];
    // same message for every failure so emails can't be probed
    if (!u || !u.is_active || !(await verifyPassword(input.password, u.password_hash))) {
      throw unauthorized("Email, password or restaurant address is wrong");
    }
    const token = await signStaffToken({ userId: u.id, tenantId: u.tenant_id, role: u.role as never, name: u.name }, ctx.cfg.APP_SECRET);
    return { token, tenantSlug: input.slug.toLowerCase() };
  });

  app.get("/api/auth/me", { preHandler: requireStaff(ctx.cfg.APP_SECRET) }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    const u = await ctx.db.query<{ is_active: boolean; email: string }>("SELECT is_active, email FROM users WHERE id=$1", [req.staff!.userId]);
    if (!u.rows[0]?.is_active) throw unauthorized("This account is switched off");
    return {
      user: { id: req.staff!.userId, name: req.staff!.name, role: req.staff!.role, email: u.rows[0].email },
      tenant: { ...publicTenant(t), plan: t.plan, settings: t.settings },
      modules: moduleView(t),
    };
  });
}
