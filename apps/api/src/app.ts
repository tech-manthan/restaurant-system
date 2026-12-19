import { trustProxySetting } from "./config";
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
import type { CodeSender } from "./messaging";
import type { RawSender } from "./hardware/printer";
import { staffingRoutes } from "./routes/staffing";
import { tableRoutes } from "./routes/tables";
import { licensingRoutes } from "./routes/licensing";
import { liveRoutes } from "./live";
import { webhookRoutes } from "./routes/webhooks";

/** The live-orders socket address of the public site, for browsers that don't read 'self' as covering ws:. */
export function liveSource(publicUrl: string): string {
  try {
    const u = new URL(publicUrl);
    return `${u.protocol === "https:" ? "wss" : "ws"}://${u.host}`;
  } catch {
    return "";
  }
}

/** What the web app's pages may load. */
export const webCsp = (publicUrl: string) => [
  "default-src 'self'",
  "script-src 'self' https://checkout.razorpay.com",
  "frame-src https://api.razorpay.com https://checkout.razorpay.com",
  `connect-src 'self' ${liveSource(publicUrl)} https://*.razorpay.com`.replace("  ", " "),
  "img-src 'self' https: data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export async function buildApp(ctx: AppContext, opts: { logger?: boolean; sendRaw?: RawSender; sendCode?: CodeSender; fetchFn?: typeof fetch } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger
      ? {
          level: ctx.cfg.LOG_LEVEL,
          // never log query strings: the live stream carries a token there
          serializers: { req: (r) => ({ method: r.method, url: r.url.split("?")[0], id: r.id }) },
        }
      : false,
    trustProxy: trustProxySetting(ctx.cfg.TRUST_PROXY),
    bodyLimit: 256 * 1024,
  });

  await app.register(rateLimit, { global: false });

  // every route, so the security tests can sweep them all
  const routes: { method: string; url: string }[] = [];
  app.addHook("onRoute", (r) => {
    for (const m of [r.method].flat()) if (m !== "HEAD") routes.push({ method: m, url: r.url });
  });
  app.decorate("parosaRoutes", routes);
  app.decorate("authDb", ctx.db);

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

  // browser protections: no framing (clickjacking on pay buttons), no sniffing, guest links kept
  // out of the Referer, and pages may only run Parosa's own scripts plus Razorpay's checkout
  const httpsSite = ctx.cfg.PUBLIC_URL.startsWith("https://");
  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "same-origin");
    reply.header("x-frame-options", "DENY");
    if (httpsSite) reply.header("strict-transport-security", "max-age=31536000; includeSubDomains");
    if (req.url.startsWith("/api/")) {
      reply.header("cache-control", "no-store");
    } else if (String(reply.getHeader("content-type") ?? "").includes("text/html")) {
      reply.header("content-security-policy", webCsp(ctx.cfg.PUBLIC_URL));
    }
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.code, message: err.message });
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ error: "bad_request", message: e.message });
    // a malformed id, date or number reaching the database is the request's fault, not a crash
    const code = (err as { code?: string }).code;
    if (code === "22P02" || code === "22007" || code === "22008" || code === "22003") return reply.code(400).send({ error: "bad_request", message: "Something in the request isn't valid" });
    if (code === "23503") return reply.code(404).send({ error: "not_found", message: "Something this refers to wasn't found" });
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
        ? { valid: ctx.licence.valid, reason: ctx.licence.reason, licensee: ctx.licence.payload?.licensee, expiresAt: ctx.licence.payload?.expiresAt, checkedInUntil: ctx.licence.leaseExpiresAt }
        : null,
    modules: MODULE_KEYS.map((k) => MODULES[k]),
  }));

  await liveRoutes(app, ctx);
  await authRoutes(app, ctx);
  await adminRoutes(app, ctx);
  await menuRoutes(app, ctx);
  await tableRoutes(app, ctx);
  await orderRoutes(app, ctx);
  await reportRoutes(app, ctx);
  await inventoryRoutes(app, ctx);
  await floorRoutes(app, ctx);
  await rewardRoutes(app, ctx, opts.fetchFn, opts.sendCode);
  await deliveryRoutes(app, ctx);
  await offlineRoutes(app, ctx);
  await orgRoutes(app, ctx);
  await insightRoutes(app, ctx);
  await hardwareRoutes(app, ctx, opts.sendRaw);
  await accountingRoutes(app, ctx);
  await staffingRoutes(app, ctx);
  await publicRoutes(app, ctx);
  await webhookRoutes(app, ctx);
  await licensingRoutes(app, ctx);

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
