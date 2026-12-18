import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { clock, inr, today } from "../lib/format";
import type { Order } from "../lib/types";
import { useOrderEvents } from "../lib/useLiveOrders";
import { useSession } from "../session";
import { Empty, Loading, PayBadge, StatusBadge, useAsync } from "../components/ui";
import { OrderDetail } from "./OrderCard";

interface Summary { totals: { orders: number; sales_paise: number; unpaid_paise: number; avg_order_paise: number } }

export function Dashboard() {
  const { me, has, can } = useSession();
  const tz = me?.tenant.settings.timezone;
  const day = today(tz);
  const orders = useAsync(() => api<{ orders: Order[] }>(`/api/orders?active=true&limit=50`), []);
  const summary = useAsync(
    () => (has("reports") && can("manager") ? api<Summary>(`/api/reports/summary?from=${day}&to=${day}`) : Promise.resolve(null)),
    [day],
  );
  const [open, setOpen] = useState<Order | null>(null);
  useOrderEvents(() => {
    void orders.reload();
    void summary.reload();
  });

  const list = orders.data?.orders ?? [];
  const t = summary.data?.totals;
  return (
    <div className="stack">
      <div className="page-head">
        <h1>Today</h1>
        <div className="row">
          {has("pos") && can("manager", "cashier", "waiter") && <Link className="btn primary" to="/app/pos">New order</Link>}
          {has("kds") && <Link className="btn" to="/kitchen">Kitchen screen</Link>}
        </div>
      </div>
      {!me?.tenant.settings.ordering.acceptingOrders && <div className="notice">QR ordering is paused. Turn it back on in Settings.</div>}
      {t && (
        <div className="grid g4">
          <div className="card stat"><div className="l">Sales</div><div className="v">{inr(t.sales_paise)}</div></div>
          <div className="card stat"><div className="l">Orders</div><div className="v">{t.orders}</div></div>
          <div className="card stat"><div className="l">Average order</div><div className="v">{inr(t.avg_order_paise)}</div></div>
          <div className="card stat"><div className="l">Still unpaid</div><div className="v">{inr(t.unpaid_paise)}</div></div>
        </div>
      )}
      <div className="card">
        <div className="pad row between"><h2>Open orders</h2><span className="muted small">{list.length} open</span></div>
        {orders.loading && !orders.data ? (
          <Loading error={orders.error} />
        ) : list.length === 0 ? (
          <Empty>No open orders right now. New QR and POS orders show up here as they come in.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>#</th><th>Where</th><th>Items</th><th>Status</th><th>Payment</th><th className="right">Total</th><th>Time</th></tr></thead>
              <tbody>
                {list.map((o) => (
                  <tr key={o.id} className="click" onClick={() => setOpen(o)}>
                    <td><b>{o.number}</b></td>
                    <td>{o.table_label ?? (o.order_type === "takeaway" ? "Takeaway" : "Counter")}</td>
                    <td className="small">{o.items.map((i) => `${i.qty}× ${i.name}`).join(", ")}</td>
                    <td><StatusBadge status={o.status} /></td>
                    <td><PayBadge status={o.payment_status} /></td>
                    <td className="right num">{inr(o.total_paise)}</td>
                    <td className="muted small">{clock(o.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {open && (
        <OrderDetail
          order={open}
          onClose={() => setOpen(null)}
          onChanged={(o) => {
            setOpen(o);
            void orders.reload();
            void summary.reload();
          }}
        />
      )}
    </div>
  );
}
