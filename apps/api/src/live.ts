import websocket from "@fastify/websocket";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket } from "@fastify/websocket";
import { verifyStreamTicket } from "./auth";
import type { AppContext } from "./context";
import { forbidden, tooMany, unauthorized } from "./errors";
import { guestView, staffView, type OrderEvent } from "./events";
import { getOrderByToken } from "./services/orders";
import { releaseStreamSlot, takeStreamSlot } from "./sse";

/** How often the server checks a socket is still there. Two missed answers and it is closed. */
export const PING_MS = 25_000;
/** How often a staff socket checks that its login is still good. */
export const RECHECK_MS = 60_000;

/** Close codes the app reads: 4401 means sign in again, 4429 means too many open. */
export const CLOSE = { signIn: 4401, tooMany: 4429 } as const;

declare module "fastify" {
  interface FastifyRequest {
    live?: { tenantId: string; userId?: string; orderId?: string };
  }
}

/**
 * Web pages may open a staff socket only from Parosa's own address or its apps. A ticket is
 * needed too, but this stops another site's page using someone's browser to listen in.
 */
export function originAllowed(origin: string | undefined, publicUrl: string, appOrigins: string, host?: string): boolean {
  if (!origin) return true; // not a browser: the ticket alone decides
  // the page came from this very server (a self-host reached by its local address, say)
  try {
    if (host && new URL(origin).host === host) return true;
  } catch {
    return false;
  }
  const allowed = new Set(appOrigins.split(",").map((s) => s.trim()).filter(Boolean));
  try {
    allowed.add(new URL(publicUrl).origin);
  } catch {
    /* no public address set */
  }
  return allowed.has(origin);
}

async function staffStillOk(ctx: AppContext, userId: string, tenantId: string): Promise<boolean> {
  const r = await ctx.db.query(
    "SELECT 1 FROM users u JOIN tenants x ON x.id=u.tenant_id WHERE u.id=$1 AND u.tenant_id=$2 AND u.is_active AND x.status='active'",
    [userId, tenantId],
  );
  return Boolean(r.rows[0]);
}

/**
 * Live orders over WebSockets. The server pushes events; the only thing a client may send
 * is "ping", answered with "pong", so a page can tell a dead connection from a quiet one.
 */
export async function liveRoutes(app: FastifyInstance, ctx: AppContext) {
  await app.register(websocket, { options: { maxPayload: 1024 } });

  function pipe(socket: WebSocket, req: FastifyRequest, filter: (e: OrderEvent) => boolean, view: (e: OrderEvent) => unknown, recheck?: () => Promise<boolean>) {
    const ip = req.ip;
    let alive = true;
    const send = (data: unknown) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(data));
    };
    send({ type: "ready" });
    const unsub = ctx.bus.subscribe((e) => {
      if (filter(e)) send(view(e));
    });
    socket.on("pong", () => (alive = true));
    socket.on("message", (data: Buffer, isBinary: boolean) => {
      if (!isBinary && data.toString() === "ping") socket.send("pong");
    });
    const ping = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, PING_MS);
    const check = recheck
      ? setInterval(() => {
          void recheck().then((ok) => {
            if (!ok) socket.close(CLOSE.signIn, "Please sign in again");
          }, () => undefined);
        }, RECHECK_MS)
      : undefined;
    let done = false;
    const close = () => {
      if (done) return;
      done = true;
      clearInterval(ping);
      if (check) clearInterval(check);
      unsub();
      releaseStreamSlot(ip);
    };
    socket.on("close", close);
    socket.on("error", close);
  }

  // staff screens: dashboard, POS, kitchen, floor. Opened with the same two-minute ticket as the event stream.
  app.get("/api/ws", {
    websocket: true,
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    preValidation: async (req) => {
      if (!originAllowed(req.headers.origin, ctx.cfg.PUBLIC_URL, ctx.cfg.APP_ORIGINS, req.headers.host)) throw forbidden("Live updates can't be opened from this site");
      const ticket = (req.query as { ticket?: string }).ticket;
      if (!ticket) throw unauthorized();
      let t: { userId: string; tenantId: string };
      try {
        t = await verifyStreamTicket(ticket, ctx.cfg.APP_SECRET);
      } catch {
        throw unauthorized("Your session has expired. Please sign in again.");
      }
      if (!(await staffStillOk(ctx, t.userId, t.tenantId))) throw unauthorized("Your session has ended. Please sign in again.");
      if (!takeStreamSlot(req.ip)) throw tooMany("Too many live screens open from this address");
      req.live = { tenantId: t.tenantId, userId: t.userId };
    },
  }, (socket, req) => {
    const { tenantId, userId } = req.live!;
    pipe(socket, req, (e) => e.tenantId === tenantId, staffView, () => staffStillOk(ctx, userId!, tenantId));
  });

  // a guest's own order page
  app.get<{ Params: { token: string } }>("/api/public/orders/:token/ws", {
    websocket: true,
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    preValidation: async (req) => {
      const o = await getOrderByToken(ctx.db, (req.params as { token: string }).token);
      if (!takeStreamSlot(req.ip)) throw tooMany("Too many live screens open from this address");
      req.live = { tenantId: o.tenant_id, orderId: o.id };
    },
  }, (socket, req) => {
    const { orderId } = req.live!;
    pipe(socket, req, (e) => e.orderId === orderId, guestView);
  });
}
