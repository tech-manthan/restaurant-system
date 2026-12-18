import Fastify, { type FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import path from "node:path";
import { MODULES, MODULE_KEYS } from "@parosa/shared";
import type { AppContext } from "./context";
import { HttpError } from "./errors";
import { adminRoutes } from "./routes/admin";
import { authRoutes } from "./routes/auth";
import { floorRoutes } from "./routes/floor";
import { inventoryRoutes } from "./routes/inventory";
import { menuRoutes } from "./routes/menu";
import { orderRoutes } from "./routes/orders";
import { publicRoutes } from "./routes/public";
import { reportRoutes } from "./routes/reports";
import { rewardRoutes } from "./routes/rewards";
import { deliveryRoutes } from "./routes/delivery";
import { offlineRoutes } from "./routes/offline";
import { orgRoutes } from "./routes/org";
import { insightRoutes } from "./routes/insights";
import { hardwareRoutes } from "./routes/hardware";
import { accountingRoutes } from "./routes/accounting";
import type { RawSender } from "./hardware/printer";
import { staffingRoutes } from "./routes/staffing";
import { tableRoutes } from "./routes/tables";
import { webhookRoutes } from "./routes/webhooks";

export async function buildApp(ctx: AppContext, opts: { logger?: boolean; sendRaw?: RawSender } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger
      ? {
          level: ctx.cfg.LOG_LEVEL,
          // never log query strings: the live stream carries a token there
          serializers: { req: (r) => ({ method: r.method, url: r.url.split("?")[0], id: r.id }) },
        }
      : false,
    trustProxy: true,
    bodyLimit: 256 * 1024,
  });

  await app.register(rateLimit, { global: false });

  // the phone and desktop apps load the web app from their own origin and call the API here.
  // Logins travel in the Authorization header, never cookies, so no credentials are allowed.
  const appOrigins = new Set(ctx.cfg.APP_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean));
  app.addHook("onRequest", async (req, reply) => {
    const origin = req.headers.origin;
    if (!origin || !appOrigins.has(origin) || !req.url.startsWith("/api/")) return;
    reply.header("access-control-allow-origin", origin);
    reply.header("vary", "Origin");
    reply.header("access-control-expose-headers", "content-disposition, x-invoice-count");
    if (req.method === "OPTIONS") {
      reply.header("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE");
      reply.header("access-control-allow-headers", "authorization, content-type");
      reply.header("access-control-max-age", "600");
      return reply.code(204).send();
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.code, message: err.message });
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ error: "bad_request", message: e.message });
    req.log.error(err);
    return reply.code(500).send({ error: "server_error", message: "Something went wrong. Please try again." });
  });

  app.get("/api/health", async () => {
    await ctx.db.query("SELECT 1");
    return { ok: true };
  });

  app.get("/api/meta", async () => ({
    deployMode: ctx.cfg.DEPLOY_MODE,
    signupAllowed: ctx.cfg.ALLOW_SIGNUP,
    paymentsMode: ctx.cfg.PAYMENTS_MODE,
    publicUrl: ctx.cfg.PUBLIC_URL,
    licence:
      ctx.cfg.DEPLOY_MODE === "selfhost"
        ? { valid: ctx.licence.valid, reason: ctx.licence.reason, licensee: ctx.licence.payload?.licensee, expiresAt: ctx.licence.payload?.expiresAt }
        : null,
    modules: MODULE_KEYS.map((k) => MODULES[k]),
  }));

  await authRoutes(app, ctx);
  await adminRoutes(app, ctx);
  await menuRoutes(app, ctx);
  await tableRoutes(app, ctx);
  await orderRoutes(app, ctx);
  await reportRoutes(app, ctx);
  await inventoryRoutes(app, ctx);
  await floorRoutes(app, ctx);
  await rewardRoutes(app, ctx);
  await deliveryRoutes(app, ctx);
  await offlineRoutes(app, ctx);
  await orgRoutes(app, ctx);
  await insightRoutes(app, ctx);
  await hardwareRoutes(app, ctx, opts.sendRaw);
  await accountingRoutes(app, ctx);
  await staffingRoutes(app, ctx);
  await publicRoutes(app, ctx);
  await webhookRoutes(app, ctx);

  // Serve the built web app in production (single container).
  const webDist = ctx.cfg.WEB_DIST;
  if (webDist && existsSync(path.join(webDist, "index.html"))) {
    await app.register(fastifyStatic, { root: path.resolve(webDist), wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.code(404).send({ error: "not_found", message: "Not found" });
      return reply.sendFile("index.html");
    });
  }

  return app;
}
