import pg from "pg";
import { EventEmitter } from "node:events";

/**
 * Live order events. Each API instance publishes with Postgres NOTIFY and
 * listens on one connection, so kitchen screens and guests see changes no
 * matter which instance handled the request.
 */
export interface OrderEvent {
  tenantId: string;
  type: "order.created" | "order.updated" | "order.paid" | "floor.changed";
  orderId: string;
  publicToken: string;
  status: string;
  paymentStatus: string;
  kitchenVisible: boolean;
}

const CHANNEL = "rs_events";

/** A change on the floor (a call, a booking, the waitlist) that staff screens should refresh for. */
export function floorEvent(tenantId: string): OrderEvent {
  return { tenantId, type: "floor.changed", orderId: "", publicToken: "", status: "", paymentStatus: "", kitchenVisible: false };
}

export class EventBus {
  private emitter = new EventEmitter();
  private client: pg.Client | null = null;

  constructor(private url: string) {
    this.emitter.setMaxListeners(0);
  }

  async start(): Promise<void> {
    const c = new pg.Client({ connectionString: this.url });
    c.on("error", () => {
      // reconnect after a dropped connection
      this.client = null;
      setTimeout(() => this.start().catch(() => {}), 2000);
    });
    await c.connect();
    c.on("notification", (msg) => {
      if (msg.channel !== CHANNEL || !msg.payload) return;
      try {
        this.emitter.emit("event", JSON.parse(msg.payload) as OrderEvent);
      } catch {
        /* ignore malformed payloads */
      }
    });
    await c.query(`LISTEN ${CHANNEL}`);
    this.client = c;
  }

  async publish(db: { query: (q: string, v: unknown[]) => Promise<unknown> }, e: OrderEvent): Promise<void> {
    await db.query("SELECT pg_notify($1, $2)", [CHANNEL, JSON.stringify(e)]);
  }

  subscribe(fn: (e: OrderEvent) => void): () => void {
    this.emitter.on("event", fn);
    return () => this.emitter.off("event", fn);
  }

  async stop(): Promise<void> {
    const c = this.client;
    this.client = null;
    if (c) {
      c.removeAllListeners("error");
      c.on("error", () => {});
      await c.end().catch(() => {});
    }
  }
}
