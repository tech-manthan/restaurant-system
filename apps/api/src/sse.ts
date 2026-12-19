import type { FastifyReply, FastifyRequest } from "fastify";
import type { EventBus, OrderEvent } from "./events";

/**
 * Open live connections (event streams and WebSockets together) one address may hold. A live
 * connection stays open, so a rate limit alone doesn't stop a flood of them.
 */
export const STREAMS_PER_ADDRESS = 30;
const open = new Map<string, number>();

/** Take one of an address's live connection places; false when it has none left. */
export function takeStreamSlot(ip: string): boolean {
  const n = open.get(ip) ?? 0;
  if (n >= STREAMS_PER_ADDRESS) return false;
  open.set(ip, n + 1);
  return true;
}

export function releaseStreamSlot(ip: string) {
  const left = (open.get(ip) ?? 1) - 1;
  if (left <= 0) open.delete(ip);
  else open.set(ip, left);
}

/** Stream matching order events to the browser as Server-Sent Events. */
export function streamEvents(req: FastifyRequest, reply: FastifyReply, bus: EventBus, filter: (e: OrderEvent) => boolean, map: (e: OrderEvent) => unknown = (e) => e) {
  const ip = req.ip;
  if (!takeStreamSlot(ip)) {
    void reply.code(429).send({ error: "too_many", message: "Too many live screens open from this address" });
    return;
  }
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.write("retry: 3000\n\n");
  res.write(`event: ready\ndata: {}\n\n`);
  const unsub = bus.subscribe((e) => {
    if (!filter(e)) return;
    res.write(`event: order\ndata: ${JSON.stringify(map(e))}\n\n`);
  });
  const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(ping);
    unsub();
    releaseStreamSlot(ip);
  };
  req.raw.on("close", close);
  res.on("close", close);
}
