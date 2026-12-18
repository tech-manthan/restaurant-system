import { useState } from "react";
import { api } from "../lib/api";
import { clock, inr, orderSource, orderWhere, today } from "../lib/format";
import type { Order } from "../lib/types";
import { useOrderEvents } from "../lib/useLiveOrders";
import { useSession } from "../session";
import { Empty, Loading, PayBadge, StatusBadge, useAsync } from "../components/ui";
import { OrderDetail } from "./OrderCard";

const FILTERS = [
  { key: "active", label: "Open" },
  { key: "ready", label: "Ready" },
  { key: "unpaid", label: "Unpaid" },
  { key: "completed", label: "Completed" },
  { key: "cancelled", label: "Cancelled" },
  { key: "all", label: "All" },
] as const;

export function OrdersPage() {
  const { me } = useSession();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("active");
  const [date, setDate] = useState(today(me?.tenant.settings.timezone));
  const [open, setOpen] = useState<Order | null>(null);

  const q = new URLSearchParams({ limit: "200" });
  if (filter === "active") q.set("active", "true");
  else if (filter === "ready" || filter === "completed" || filter === "cancelled") q.set("status", filter);
  if (filter !== "active" && date) q.set("date", date);
  const qs = q.toString();
  const res = useAsync(() => api<{ orders: Order[] }>(`/api/orders?${qs}`), [qs]);
  useOrderEvents(() => void res.reload());

  let list = res.data?.orders ?? [];
  if (filter === "unpaid") list = list.filter((o) => o.payment_status !== "paid" && o.status !== "cancelled");

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Orders</h1>
        {filter !== "active" && (
          <label className="row small">
            Day <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} style={{ width: "auto" }} />
          </label>
        )}
      </div>
      <div className="chips">
        {FILTERS.map((f) => (
          <button key={f.key} className={`chip ${filter === f.key ? "on" : ""}`} onClick={() => setFilter(f.key)}>{f.label}</button>
        ))}
      </div>
      <div className="card">
        {res.loading && !res.data ? (
          <Loading error={res.error} />
        ) : list.length === 0 ? (
          <Empty>No orders here.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>#</th><th>Where</th><th>Source</th><th>Items</th><th>Status</th><th>Payment</th><th className="right">Total</th><th>Time</th></tr></thead>
              <tbody>
                {list.map((o) => (
                  <tr key={o.id} className="click" onClick={() => setOpen(o)}>
                    <td><b>{o.number}</b></td>
                    <td>{o.source === "delivery" ? orderWhere(o) : o.table_label ?? (o.order_type === "takeaway" ? "Takeaway" : "Counter")}</td>
                    <td className="small">{orderSource(o)}</td>
                    <td className="small">{o.items.map((i) => `${i.qty}× ${i.name}`).join(", ")}</td>
                    <td><StatusBadge status={o.status} /></td>
                    <td><PayBadge status={o.payment_status} />{o.payment_method && <span className="small muted"> {o.payment_method.toUpperCase()}</span>}</td>
                    <td className="right num">{inr(o.total_paise)}</td>
                    <td className="muted small">{clock(o.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {open && <OrderDetail order={open} onClose={() => setOpen(null)} onChanged={(o) => { setOpen(o); void res.reload(); }} />}
    </div>
  );
}
