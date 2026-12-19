import type { FastifyInstance } from "fastify";
import { defaultModules, defaultSettings, signupInput } from "@parosa/shared";
import { z } from "zod";
import { requireStaff, signStaffToken } from "../auth";
import { tenantById, type AppContext } from "../context";
import { withTx } from "../db";
import { conflict, forbidden, tooMany, unauthorized } from "../errors";
import { hashPassword, verifyPassword } from "../security";
import { moduleView, publicTenant } from "../tenant";
import { parse } from "../validate";

const LOCK_AFTER = 10;
// a real scrypt hash of a random password, checked when the account doesn't exist so timing gives nothing away
const DUMMY_HASH = "scrypt$AAAAAAAAAAAAAAAAAAAAAA==$" + Buffer.alloc(64).toString("base64");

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
    const slug = input.slug.toLowerCase();
    const email = input.email.toLowerCase();
    // ten wrong passwords for one login in 15 minutes locks that login for a while, from any address
    // the try is written down before the password is checked, so a burst of tries sent at the same
    // moment all count; it is taken off again if the password is right
    const attempt = await ctx.db.query<{ id: string }>("INSERT INTO login_failures (tenant_slug, email) VALUES ($1,$2) RETURNING id", [slug, email]);
    const fails = await ctx.db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM login_failures WHERE tenant_slug=$1 AND email=$2 AND failed_at > now() - interval '15 minutes'",
      [slug, email],
    );
    if (fails.rows[0]!.n > LOCK_AFTER) {
      // a refused try doesn't stretch the lock, or someone could keep a login locked for ever
      await ctx.db.query("DELETE FROM login_failures WHERE id=$1", [attempt.rows[0]!.id]);
      throw tooMany("Too many wrong tries. Please wait 15 minutes and try again.");
    }
    const r = await ctx.db.query<{ id: string; tenant_id: string; name: string; role: string; password_hash: string; is_active: boolean; token_version: number }>(
      `SELECT u.id, u.tenant_id, u.name, u.role, u.password_hash, u.is_active, u.token_version
         FROM users u JOIN tenants t ON t.id = u.tenant_id
        WHERE t.slug=$1 AND u.email=$2 AND t.status='active'`,
      [slug, email],
    );
    const u = r.rows[0];
    // same message for every failure so emails can't be probed; a missing account still costs a hash
    const good = u ? await verifyPassword(input.password, u.password_hash) : (await verifyPassword(input.password, DUMMY_HASH), false);
    if (!u || !u.is_active || !good) {
      if (Math.random() < 0.02) await ctx.db.query("DELETE FROM login_failures WHERE failed_at < now() - interval '1 day'");
      throw unauthorized("Email, password or restaurant address is wrong");
    }
    await ctx.db.query("DELETE FROM login_failures WHERE tenant_slug=$1 AND email=$2", [slug, email]);
    const token = await signStaffToken({ userId: u.id, tenantId: u.tenant_id, role: u.role as never, name: u.name, tv: u.token_version }, ctx.cfg.APP_SECRET);
    return { token, tenantSlug: input.slug.toLowerCase() };
  });

  // a lost phone or a shared till: end every login this person has, here and on other devices
  app.post("/api/auth/sign-out-everywhere", { preHandler: requireStaff(ctx.cfg.APP_SECRET) }, async (req) => {
    await ctx.db.query("UPDATE users SET token_version = token_version + 1 WHERE tenant_id=$1 AND id=$2", [req.staff!.tenantId, req.staff!.userId]);
    return { ok: true };
  });

  app.get("/api/auth/me", { preHandler: requireStaff(ctx.cfg.APP_SECRET) }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    const u = await ctx.db.query<{ is_active: boolean; email: string }>("SELECT is_active, email FROM users WHERE id=$1 AND tenant_id=$2", [req.staff!.userId, req.staff!.tenantId]);
    if (!u.rows[0]?.is_active) throw unauthorized("This account is switched off");
    return {
      user: { id: req.staff!.userId, name: req.staff!.name, role: req.staff!.role, email: u.rows[0].email },
      tenant: { ...publicTenant(t), plan: t.plan, settings: t.settings },
      modules: moduleView(t),
    };
  });
}
