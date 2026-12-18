import { useState } from "react";
import { CLASS_LABEL, hourLabel, WEEKDAYS, type ClassifiedDish, type DishClass, type HourCell, type PriceHint } from "@parosa/shared";
import { api } from "../lib/api";
import { inr } from "../lib/format";
import { Empty, Loading, useAsync } from "../components/ui";

interface Insights {
  days: number;
  costsFromRecipes: boolean;
  enoughData: boolean;
  totals: { orders: number; salesPaise: number };
  highlights: string[];
  dishes: ClassifiedDish[];
  notSold: string[];
  hints: PriceHint[];
  heatmap: HourCell[];
  peaks: HourCell[];
  quiet: HourCell[];
  forecast: { day: string; weekday: number; salesPaise: number; orders: number; basedOn: number }[];
  trends: { rising: { name: string; changePct: number; after: number }[]; falling: { name: string; changePct: number; after: number }[] };
}

const ORDER: DishClass[] = ["star", "plowhorse", "puzzle", "dog"];
const short = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

export function InsightsPage() {
  const [days, setDays] = useState(28);
  const res = useAsync(() => api<Insights>(`/api/insights?days=${days}`), [days]);
  return (
    <div className="stack">
      <div className="page-head">
        <h1>Insights</h1>
        <select className="input" style={{ maxWidth: 200 }} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
          <option value={14}>Last 14 days</option>
          <option value={28}>Last 4 weeks</option>
          <option value={90}>Last 3 months</option>
        </select>
      </div>
      {!res.data ? <Loading error={res.error} /> : <Body d={res.data} />}
    </div>
  );
}

function Body({ d }: { d: Insights }) {
  if (!d.totals.orders) return <Empty>No paid orders in this period yet. Insights fill in as you sell.</Empty>;
  const maxDay = Math.max(1, ...d.forecast.map((f) => f.salesPaise));
  return (
    <>
      {!d.enoughData && <div className="notice small">Only {d.totals.orders} paid orders so far, so treat these as early signs.</div>}
      <div className="card pad stack">
        <h2>What stands out</h2>
        <ul className="stack" style={{ gap: 6, margin: 0, paddingLeft: 18 }}>{d.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
      </div>

      <div className="card pad stack">
        <h2>Price and menu ideas</h2>
        {!d.costsFromRecipes && <div className="small muted">Turn on recipe-linked inventory and add recipes to see food cost per dish. Until then margins are judged by price alone.</div>}
        {d.hints.length === 0 ? <Empty>Nothing to suggest yet.</Empty> : (
          <ul className="stack" style={{ gap: 6, margin: 0, paddingLeft: 18 }}>{d.hints.slice(0, 12).map((h) => <li key={h.dishId}>{h.message}</li>)}</ul>
        )}
        <div className="small muted">These are suggestions from your own sales. Check them against what your guests and costs tell you before changing prices.</div>
      </div>

      <div className="grid g2">
        {ORDER.map((c) => {
          const list = d.dishes.filter((x) => x.class === c);
          return (
            <div key={c} className={`card pad stack dish-class ${c}`}>
              <h3>{CLASS_LABEL[c]}</h3>
              {list.length === 0 ? <span className="small muted">None</span> : (
                <table className="data">
                  <tbody>
                    {list.map((x) => (
                      <tr key={x.id}>
                        <td>{x.name}</td>
                        <td className="right num">{x.qty} sold</td>
                        <td className="right num small">{x.foodCostBp !== null ? `${Math.round(x.foodCostBp / 100)}% cost` : inr(x.pricePaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          );
        })}
      </div>
      {d.notSold.length > 0 && <div className="small muted">Not sold in this period: {d.notSold.join(", ")}.</div>}

      <div className="card pad stack">
        <h2>Busy hours</h2>
        <Heatmap cells={d.heatmap} />
      </div>

      <div className="grid g2">
        <div className="card pad stack">
          <h2>Next 7 days</h2>
          <div className="small muted">The average of the same weekday in this period.</div>
          {d.forecast.map((f) => (
            <div key={f.day} className="row" style={{ gap: 8 }}>
              <span style={{ width: 110 }} className="small">{short(f.day)}</span>
              <div className="bar grow"><span style={{ width: `${(f.salesPaise / maxDay) * 100}%` }} /></div>
              <span className="num small" style={{ width: 90, textAlign: "right" }}>{f.basedOn ? inr(f.salesPaise) : "no data"}</span>
            </div>
          ))}
        </div>
        <div className="card pad stack">
          <h2>This week against last</h2>
          {!d.trends.rising.length && !d.trends.falling.length ? <span className="small muted">No big changes.</span> : (
            <table className="data">
              <tbody>
                {d.trends.rising.map((t) => <tr key={t.name}><td>{t.name}</td><td className="right num">up {t.changePct}%</td></tr>)}
                {d.trends.falling.map((t) => <tr key={t.name}><td>{t.name}</td><td className="right num danger-text">down {Math.abs(t.changePct)}%</td></tr>)}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </>
  );
}

function Heatmap({ cells }: { cells: HourCell[] }) {
  const hours = cells.length ? Array.from({ length: Math.max(...cells.map((c) => c.hour)) - Math.min(...cells.map((c) => c.hour)) + 1 }, (_, i) => Math.min(...cells.map((c) => c.hour)) + i) : [];
  const max = Math.max(1, ...cells.map((c) => c.orders));
  const at = (w: number, h: number) => cells.find((c) => c.weekday === w && c.hour === h)?.orders ?? 0;
  const week = [1, 2, 3, 4, 5, 6, 0];
  return (
    <div className="table-wrap">
      <table className="heat" aria-label="Orders by weekday and hour">
        <thead><tr><th />{hours.map((h) => <th key={h} className="small">{hourLabel(h).replace(" ", "")}</th>)}</tr></thead>
        <tbody>
          {week.map((w) => (
            <tr key={w}>
              <th className="small">{WEEKDAYS[w]!.slice(0, 3)}</th>
              {hours.map((h) => {
                const n = at(w, h);
                return <td key={h} title={`${WEEKDAYS[w]} ${hourLabel(h)}: ${n} orders`} style={{ ["--a" as string]: n ? 0.15 + 0.85 * (n / max) : 0 }}>{n || ""}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
