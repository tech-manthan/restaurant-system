import type { FastifyInstance } from "fastify";
import { isModuleKey, MODULES, mergeSettings, ROLES, type ModuleState } from "@parosa/shared";
import { z } from "zod";
import { requireStaff } from "../auth";
import { tenantById, type AppContext } from "../context";
import { badRequest, conflict, forbidden, notFound } from "../errors";
import { encryptSecret, hashPassword } from "../security";
import { moduleView, requireModule } from "../tenant";
import { parse } from "../validate";

export async function adminRoutes(app: FastifyInstance, ctx: AppContext) {
  const S = ctx.cfg.APP_SECRET;
  const managers = requireStaff(S, ["manager"]);
  const ownerOnly = requireStaff(S, []);

  app.get("/api/tenant", { preHandler: managers }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    const rz = t.secrets.razorpay as { keyId?: string; webhookSecretEnc?: string } | undefined;
    return {
      id: t.id,
      slug: t.slug,
      name: t.name,
      plan: t.plan,
      settings: t.settings,
      modules: moduleView(t),
      payments: {
        mode: ctx.cfg.PAYMENTS_MODE,
        razorpayKeyId: rz?.keyId ?? null,
        webhookConfigured: Boolean(rz?.webhookSecretEnc),
        usingPlatformKeys: !rz?.keyId && Boolean(ctx.cfg.RAZORPAY_KEY_ID),
        webhookUrl: `/api/webhooks/razorpay/${t.slug}`,
      },
    };
  });

  const tenantPatch = z.object({ name: z.string().min(2).max(120).optional(), settings: z.record(z.string(), z.unknown()).optional() });

  app.patch("/api/tenant", { preHandler: managers }, async (req) => {
    const input = parse(tenantPatch, req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    let settings;
    try {
      settings = mergeSettings(t.settings, input.settings ?? {});
    } catch (e) {
      const issue = (e as { issues?: { path: string[]; message: string }[] }).issues?.[0];
      throw badRequest(issue ? `${issue.path.join(".")}: ${issue.message}` : "Invalid settings");
    }
    await ctx.db.query("UPDATE tenants SET name=coalesce($2, name), settings=$3 WHERE id=$1", [t.id, input.name ?? null, JSON.stringify(settings)]);
    return { ok: true, settings };
  });

  const modulesPatch = z.record(z.string(), z.boolean());

  app.patch("/api/tenant/modules", { preHandler: ownerOnly }, async (req) => {
    const patch = parse(modulesPatch, req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    const next: ModuleState = { ...t.modules };
    for (const [k, v] of Object.entries(patch)) {
      if (!isModuleKey(k)) throw badRequest(`Unknown module ${k}`);
      if (v && MODULES[k].status !== "available") throw conflict(`${MODULES[k].name} is coming soon`);
      if (v && t.allowed && !t.allowed.includes(k)) throw forbidden(`${MODULES[k].name} isn't included in your plan`);
      next[k] = v;
    }
    await ctx.db.query("UPDATE tenants SET modules=$2 WHERE id=$1", [t.id, JSON.stringify(next)]);
    const updated = await tenantById(ctx, t.id);
    return { modules: moduleView(updated) };
  });

  const keysInput = z.object({
    keyId: z.string().regex(/^rzp_(test|live)_[A-Za-z0-9]+$/, "Razorpay key ids start with rzp_test_ or rzp_live_"),
    keySecret: z.string().min(8).max(200),
    webhookSecret: z.string().min(8).max(200).optional(),
  });

  app.put("/api/tenant/payment-keys", { preHandler: ownerOnly }, async (req) => {
    const input = parse(keysInput, req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    const razorpay = {
      keyId: input.keyId,
      keySecretEnc: encryptSecret(input.keySecret, S),
      webhookSecretEnc: input.webhookSecret ? encryptSecret(input.webhookSecret, S) : undefined,
    };
    await ctx.db.query("UPDATE tenants SET secrets = secrets || $2::jsonb WHERE id=$1", [t.id, JSON.stringify({ razorpay })]);
    return { ok: true, razorpayKeyId: input.keyId };
  });

  app.delete("/api/tenant/payment-keys", { preHandler: ownerOnly }, async (req) => {
    await ctx.db.query("UPDATE tenants SET secrets = secrets - 'razorpay' WHERE id=$1", [req.staff!.tenantId]);
    return { ok: true };
  });

  // ---- staff accounts ----
  app.get("/api/staff", { preHandler: managers }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "staff");
    const r = await ctx.db.query(
      "SELECT id, email, name, role, is_active, created_at FROM users WHERE tenant_id=$1 ORDER BY created_at",
      [t.id],
    );
    return { staff: r.rows };
  });

  const staffInput = z.object({
    name: z.string().min(1).max(80),
    email: z.string().email().max(200),
    role: z.enum(ROLES),
    password: z.string().min(8).max(200),
  });

  app.post("/api/staff", { preHandler: managers }, async (req, reply) => {
    const input = parse(staffInput, req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "staff");
    if (input.role === "owner" && req.staff!.role !== "owner") throw forbidden("Only an owner can add another owner");
    // a manager adds the people who work under them; managers are the owner's to add
    if (input.role === "manager" && req.staff!.role !== "owner") throw forbidden("Only the owner can add a manager");
    try {
      const r = await ctx.db.query(
        "INSERT INTO users (tenant_id, email, name, password_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id, email, name, role, is_active",
        [t.id, input.email.toLowerCase(), input.name, await hashPassword(input.password), input.role],
      );
      reply.code(201);
      return r.rows[0];
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw conflict("Someone here already uses that email");
      throw e;
    }
  });

  const staffPatch = z.object({
    name: z.string().min(1).max(80).optional(),
    role: z.enum(ROLES).optional(),
    isActive: z.boolean().optional(),
    password: z.string().min(8).max(200).optional(),
  });

  app.patch<{ Params: { id: string } }>("/api/staff/:id", { preHandler: managers }, async (req) => {
    const input = parse(staffPatch, req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "staff");
    const target = await ctx.db.query<{ role: string }>("SELECT role FROM users WHERE tenant_id=$1 AND id=$2", [t.id, req.params.id]);
    if (!target.rows[0]) throw notFound("Staff member not found");
    const touchesOwner = target.rows[0].role === "owner" || input.role === "owner";
    if (touchesOwner && req.staff!.role !== "owner") throw forbidden("Only an owner can change an owner account");
    // one manager can't reset another's password and work under their name
    const touchesManager = (target.rows[0].role === "manager" && req.params.id !== req.staff!.userId) || (input.role === "manager" && target.rows[0].role !== "manager");
    if (touchesManager && req.staff!.role !== "owner") throw forbidden("Only the owner can change a manager's account");
    if (req.params.id === req.staff!.userId && (input.isActive === false || (input.role && input.role !== req.staff!.role))) {
      throw conflict("You can't switch off or change the role of your own account");
    }
    const r = await ctx.db.query(
      `UPDATE users SET name=coalesce($3,name), role=coalesce($4,role), is_active=coalesce($5,is_active),
              password_hash=coalesce($6,password_hash),
              -- a new password, a new role or switching off signs this person out everywhere
              token_version = token_version + CASE WHEN $6::text IS NOT NULL OR ($4::text IS NOT NULL AND $4 <> role) OR $5 = false THEN 1 ELSE 0 END
        WHERE tenant_id=$1 AND id=$2 RETURNING id, email, name, role, is_active`,
      [t.id, req.params.id, input.name ?? null, input.role ?? null, input.isActive ?? null, input.password ? await hashPassword(input.password) : null],
    );
    return r.rows[0];
  });
}
