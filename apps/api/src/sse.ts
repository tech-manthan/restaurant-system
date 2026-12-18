import type { FastifyReply, FastifyRequest } from "fastify";
import type { EventBus, OrderEvent } from "./events";

/** Stream matching order events to the browser as Server-Sent Events. */
export function streamEvents(req: FastifyRequest, reply: FastifyReply, bus: EventBus, filter: (e: OrderEvent) => boolean, map: (e: OrderEvent) => unknown = (e) => e) {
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
  const close = () => {
    clearInterval(ping);
    unsub();
  };
  req.raw.on("close", close);
  res.on("close", close);
}
