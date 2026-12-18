import { useState } from "react";
import { api } from "../lib/api";
import { inr, today } from "../lib/format";
import { useSession } from "../session";
import { Empty, Loading, useAsync } from "../components/ui";

interface Report {
  from: string;
  to: string;
  totals: { orders: number; cancelled: number; sales_paise: number; tax_paise: number; unpaid_paise: number; avg_order_paise: number };
  byMethod: { method: string; orders: number; amount_paise: number }[];
  topItems: { name: string; qty: number; amount_paise: number }[];
  byHour: { hour: number; orders: number; sales_paise: number }[];
  byDay: { day: string; orders: number; sales_paise: number }[];
}

function shift(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function Bars({ rows, label }: { rows: { key: string; value: number; text: string }[]; label: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="stack" style={{ gap: 4 }} role="list" aria-label={label}>
      {rows.map((r) => (
        <div key={r.key} className="row" role="listitem" style={{ gap: 8, flexWrap: "nowrap" }}>
          <span className="small muted" style={{ width: 64, flex: "none" }}>{r.key}</span>
          <div style={{ flex: 1, background: "var(--bg)", borderRadius: 4, height: 18 }}>
            <div style={{ width: `${(r.value / max) * 100}%`, background: "var(--brand)", height: 18, borderRadius: 4, minWidth: r.value ? 2 : 0 }} />
          </div>
          <span className="small num" style={{ width: 90, textAlign: "right", flex: "none" }}>{r.text}</span>
        </div>
      ))}
    </div>
  );
}

const METHOD: Record<string, string> = { cash: "Cash", card: "Card", upi: "UPI", online: "Online (Razorpay)" };

export function ReportsPage() {
  const { me } = useSession();
  const t0 = today(me?.tenant.settings.timezone);
  const [from, setFrom] = useState(t0);
  const [to, setTo] = useState(t0);
  const res = useAsync(() => api<Report>(`/api/reports/summary?from=${from}&to=${to}`), [from, to]);
  const preset = (days: number) => {
    setTo(t0);
    setFrom(shift(t0, -(days - 1)));
  };

  const r = res.data;
  return (
    <div className="stack">
      <div className="page-head">
        <h1>Reports</h1>
        <div className="row">
          <button className="btn sm" onClick={() => preset(1)}>Today</button>
          <button className="btn sm" onClick={() => preset(7)}>Last 7 days</button>
          <button className="btn sm" onClick={() => preset(30)}>Last 30 days</button>
          <input className="input" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} style={{ width: "auto" }} aria-label="From" />
          <span className="muted">to</span>
          <input className="input" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} style={{ width: "auto" }} aria-label="To" />
        </div>
      </div>
      {!r ? (
        <Loading error={res.error} />
      ) : (
        <>
          <div className="grid g4">
            <div className="card stat"><div className="l">Paid sales</div><div className="v">{inr(r.totals.sales_paise)}</div></div>
            <div className="card stat"><div className="l">Orders</div><div className="v">{r.totals.orders}</div></div>
            <div className="card stat"><div className="l">Average order</div><div className="v">{inr(r.totals.avg_order_paise)}</div></div>
            <div className="card stat"><div className="l">GST collected</div><div className="v">{inr(r.totals.tax_paise)}</div></div>
          </div>
          {(r.totals.unpaid_paise > 0 || r.totals.cancelled > 0) && (
            <div className="notice">
              {r.totals.unpaid_paise > 0 && <>Still unpaid: {inr(r.totals.unpaid_paise)}. </>}
              {r.totals.cancelled > 0 && <>{r.totals.cancelled} order{r.totals.cancelled > 1 ? "s" : ""} cancelled.</>}
            </div>
          )}
          <div className="grid g2">
            <div className="card pad stack">
              <h2>How guests paid</h2>
              {r.byMethod.length === 0 ? <Empty>No paid orders yet.</Empty> : (
                <table className="data">
                  <tbody>
                    {r.byMethod.map((m) => (
                      <tr key={m.method}><td>{METHOD[m.method] ?? m.method}</td><td className="right">{m.orders}</td><td className="right num">{inr(m.amount_paise)}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="card pad stack">
              <h2>Top dishes</h2>
              {r.topItems.length === 0 ? <Empty>No dishes sold yet.</Empty> : (
                <table className="data">
                  <tbody>
                    {r.topItems.map((i) => (
                      <tr key={i.name}><td>{i.name}</td><td className="right">{i.qty} sold</td><td className="right num">{inr(i.amount_paise)}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="card pad stack">
              <h2>Busy hours</h2>
              {r.byHour.length === 0 ? <Empty>No orders yet.</Empty> : (
                <Bars label="Orders by hour" rows={r.byHour.map((h) => ({ key: `${String(h.hour).padStart(2, "0")}:00`, value: h.orders, text: `${h.orders} orders` }))} />
              )}
            </div>
            {r.byDay.length > 1 && (
              <div className="card pad stack">
                <h2>Sales by day</h2>
                <Bars label="Sales by day" rows={r.byDay.map((d) => ({ key: d.day.slice(5), value: d.sales_paise, text: inr(d.sales_paise) }))} />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
