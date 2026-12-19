import pg from "pg";
import { EventEmitter } from "node:events";

/**
 * Live order events. Each API instance publishes with Postgres NOTIFY and
 * listens on one connection, so kitchen screens and guests see changes no
 * matter which instance handled the request.
 */
export interface OrderEvent {
  tenantId: string;
  type: "order.created" | "order.updated" | "order.paid" | "floor.changed" | "waiter.called" | "reservation.requested" | "reservation.cancelled" | "stock.low";
  orderId: string;
  publicToken: string;
  status: string;
  paymentStatus: string;
  kitchenVisible: boolean;
  /** For the staff pop-ups: the order's number, table and where it came from. */
  number?: number;
  tableLabel?: string | null;
  source?: string;
  /** For a call from a table: what the guest asked for. */
  callKind?: string;
  /** A short line for the pop-up, made by the server: a platform, a party size, a stock item. */
  detail?: string;
}

const CHANNEL = "rs_events";

/** A change on the floor (a call, a booking, the waitlist) that staff screens should refresh for. */
export function floorEvent(tenantId: string): OrderEvent {
  return { tenantId, type: "floor.changed", orderId: "", publicToken: "", status: "", paymentStatus: "", kitchenVisible: false };
}

/** A guest at a table pressed call waiter, ask for the bill, or another call. */
export function callEvent(tenantId: string, tableLabel: string, callKind: string): OrderEvent {
  return { ...floorEvent(tenantId), type: "waiter.called", tableLabel, callKind };
}

export function reservationEvent(tenantId: string, type: "reservation.requested" | "reservation.cancelled", partySize: number): OrderEvent {
  return { ...floorEvent(tenantId), type, detail: `Party of ${partySize}` };
}

export function stockLowEvent(tenantId: string, itemName: string): OrderEvent {
  return { ...floorEvent(tenantId), type: "stock.low", detail: itemName };
}

const CHANNEL_NAME = "rs_events";
/** Publish from inside a transaction: Postgres delivers it when the transaction commits. */
export async function publishEvent(db: { query: (q: string, v: unknown[]) => Promise<unknown> }, e: OrderEvent): Promise<void> {
  await db.query("SELECT pg_notify($1, $2)", [CHANNEL_NAME, JSON.stringify(e)]);
}

/** What a staff screen is sent about an event. Nothing that only the server should see. */
export function staffView(e: OrderEvent) {
  return {
    type: e.type, orderId: e.orderId, status: e.status, paymentStatus: e.paymentStatus, kitchenVisible: e.kitchenVisible,
    number: e.number, tableLabel: e.tableLabel, source: e.source, callKind: e.callKind, detail: e.detail,
  };
}

/** What a guest's own order page is sent. */
export function guestView(e: OrderEvent) {
  return { type: e.type, status: e.status, paymentStatus: e.paymentStatus };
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
