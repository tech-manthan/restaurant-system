export { formatINR as inr } from "@parosa/shared";

export function pct(bp: number): string {
  return `${(bp / 100).toFixed(bp % 100 ? 1 : 0)}%`;
}

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
}

export function today(tz = "Asia/Kolkata"): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
}

export const STATUS_LABEL: Record<string, string> = {
  placed: "New",
  accepted: "Accepted",
  preparing: "Preparing",
  ready: "Ready",
  served: "Served",
  completed: "Completed",
  cancelled: "Cancelled",
};

export const ROLE_LABEL: Record<string, string> = {
  owner: "Owner",
  manager: "Manager",
  cashier: "Cashier",
  kitchen: "Kitchen",
  waiter: "Waiter",
};

const PLATFORM: Record<string, string> = { swiggy: "Swiggy", zomato: "Zomato" };
const RIDER: Record<string, string> = { placed: "", rider_assigned: "rider assigned", rider_arrived: "rider waiting", picked_up: "picked up", delivered: "delivered", cancelled: "cancelled" };

type Where = { table_label: string | null; order_type: string; source: string; delivery_platform?: string | null; external_order_id?: string | null; delivery_status?: string | null };

/** Where an order is going: a table, takeaway, the counter or a delivery platform. */
export function orderWhere(o: Where): string {
  if (o.source === "delivery") {
    const rider = RIDER[o.delivery_status ?? ""] ?? "";
    return `${PLATFORM[o.delivery_platform ?? ""] ?? "Delivery"} ${o.external_order_id ?? ""}${rider ? ` · ${rider}` : ""}`.trim();
  }
  return o.table_label ? `Table ${o.table_label}` : o.order_type === "takeaway" ? "Takeaway" : "Counter";
}

export function orderSource(o: Where): string {
  return o.source === "qr" ? "QR" : o.source === "delivery" ? PLATFORM[o.delivery_platform ?? ""] ?? "Delivery" : "POS";
}
