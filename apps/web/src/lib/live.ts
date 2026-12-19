import { api, getToken } from "./api";
import { apiUrl } from "./server";
import { toast } from "./toast";

/** What the server sends about an order, a call from a table, a booking or low stock. */
export interface LiveEvent {
  type: "order.created" | "order.updated" | "order.paid" | "floor.changed" | "waiter.called" | "reservation.requested" | "reservation.cancelled" | "stock.low";
  orderId?: string;
  status?: string;
  paymentStatus?: string;
  kitchenVisible?: boolean;
  number?: number;
  tableLabel?: string | null;
  source?: string;
  callKind?: string;
  detail?: string;
}

export interface LiveOptions {
  /** WebSocket path, for example /api/ws or /api/public/orders/<token>/ws. */
  wsPath: string;
  /** Event stream path used when a WebSocket can't connect. */
  ssePath: string;
  /** Staff screens swap their login for a two-minute ticket, so the login never sits in an address. */
  staff?: boolean;
  onEvent: (e: LiveEvent) => void;
  /** Called with false when the connection drops and true when it is back. */
  onLink?: (up: boolean) => void;
  /** Tests only: the WebSocket and EventSource to use. */
  WS?: typeof WebSocket;
  ES?: typeof EventSource;
}

const PING_MS = 20_000;
const SILENT_MS = 50_000;
const BACKOFF = [1000, 2000, 5000, 10_000, 15_000];

export function wsUrl(path: string): string {
  const full = apiUrl(path);
  if (/^https?:\/\//.test(full)) return full.replace(/^http/, "ws");
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${full}`;
}

/**
 * Live updates: a WebSocket first, with a keep-alive and reconnects; if a WebSocket can't
 * connect at all (an old proxy, a strict network), the event stream instead. Returns a stop function.
 */
export function openLive(o: LiveOptions): () => void {
  const WS = o.WS ?? (typeof WebSocket !== "undefined" ? WebSocket : undefined);
  const ES = o.ES ?? (typeof EventSource !== "undefined" ? EventSource : undefined);
  let stopped = false;
  let ws: WebSocket | null = null;
  let es: EventSource | null = null;
  let tries = 0;
  let wsFailures = 0;
  let useSse = !WS;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let ping: ReturnType<typeof setInterval> | undefined;
  let up = false;

  const link = (v: boolean) => {
    if (v !== up) {
      up = v;
      o.onLink?.(v);
    }
  };
  const later = () => {
    if (stopped) return;
    link(false);
    const wait = BACKOFF[Math.min(tries++, BACKOFF.length - 1)]! + Math.floor(Math.random() * 500);
    retry = setTimeout(() => void connect(), wait);
  };
  const handle = (raw: string) => {
    if (raw === "pong") return;
    try {
      const e = JSON.parse(raw) as LiveEvent | { type: "ready" };
      if (e.type === "ready") return;
      o.onEvent(e as LiveEvent);
    } catch {
      /* not ours */
    }
  };

  async function ticketQuery(): Promise<string> {
    if (!o.staff) return "";
    const { ticket } = await api<{ ticket: string }>("/api/stream/ticket", { body: {}, quiet: true, ok: false });
    return `?ticket=${encodeURIComponent(ticket)}`;
  }

  async function connect() {
    if (stopped) return;
    if (o.staff && !getToken()) return;
    let q: string;
    try {
      q = await ticketQuery();
    } catch {
      return later();
    }
    if (stopped) return;
    if (!useSse && WS) {
      let opened = false;
      let heard = Date.now();
      const sock = new WS(wsUrl(o.wsPath + q));
      ws = sock;
      sock.onopen = () => {
        opened = true;
        tries = 0;
        wsFailures = 0;
        link(true);
        ping = setInterval(() => {
          if (Date.now() - heard > SILENT_MS) return sock.close();
          try {
            sock.send("ping");
          } catch {
            /* closing */
          }
        }, PING_MS);
      };
      sock.onmessage = (m) => {
        heard = Date.now();
        handle(String(m.data));
      };
      sock.onclose = (c) => {
        clearInterval(ping);
        if (stopped) return;
        if (c.code === 4401) {
          link(false);
          toast.warning("Your session has ended. Please sign in again.");
          return;
        }
        if (!opened && ++wsFailures >= 2 && ES) useSse = true; // never got through: use the event stream
        later();
      };
      return;
    }
    if (!ES) return;
    const src = new ES(apiUrl(o.ssePath + q));
    es = src;
    src.addEventListener("ready", () => {
      tries = 0;
      link(true);
    });
    src.addEventListener("order", (m) => handle(String((m as MessageEvent).data)));
    src.onerror = () => {
      src.close();
      later();
    };
  }

  void connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    clearInterval(ping);
    ws?.close();
    es?.close();
  };
}

// ---- one shared connection for all the staff screens open in this tab ----
const staffListeners = new Set<(e: LiveEvent) => void>();
let stopStaff: (() => void) | null = null;
let droppedToast: ReturnType<typeof setTimeout> | undefined;
let toldDropped = false;

export function onStaffLive(fn: (e: LiveEvent) => void): () => void {
  staffListeners.add(fn);
  if (!stopStaff) {
    stopStaff = openLive({
      wsPath: "/api/ws",
      ssePath: "/api/stream",
      staff: true,
      onEvent: (e) => staffListeners.forEach((l) => l(e)),
      onLink: (live) => {
        clearTimeout(droppedToast);
        if (!live) {
          // only say so if it stays down a little while; a quick reconnect needs no fuss
          droppedToast = setTimeout(() => {
            toldDropped = true;
            toast.warning("Live updates paused", { detail: "Reconnecting. New orders show up once it's back." });
          }, 8000);
        } else if (toldDropped) {
          toldDropped = false;
          toast.success("Live updates are back");
        }
      },
    });
  }
  return () => {
    staffListeners.delete(fn);
    if (!staffListeners.size && stopStaff) {
      stopStaff();
      stopStaff = null;
      clearTimeout(droppedToast);
    }
  };
}
