import { useState } from "react";
import { api } from "../lib/api";
import { timeAgo } from "../lib/format";
import { Empty, Loading, useAsync } from "../components/ui";

interface Summary { count: number; rating: number | null; food: number | null; service: number | null; ambience: number | null; unhappy: number }
interface Row { id: string; rating: number; food: number | null; service: number | null; ambience: number | null; comment: string; createdAt: string; orderNumber: number; table: string | null; customerName: string | null }

export const stars = (n: number) => "★".repeat(n) + "☆".repeat(5 - n);
const avg = (n: number | null) => (n == null ? "–" : n.toFixed(1));

export function FeedbackPage() {
  const [days, setDays] = useState(30);
  const res = useAsync(() => api<{ summary: Summary; feedback: Row[] }>(`/api/feedback?days=${days}`), [days]);
  return (
    <div className="stack">
      <div className="page-head">
        <h1>Feedback</h1>
        <select className="input" aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ maxWidth: 160 }}>
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
        </select>
      </div>
      {!res.data ? (
        <Loading error={res.error} />
      ) : (
        <>
          <div className="grid g3">
            <div className="card stat"><div className="l">Overall ({res.data.summary.count} ratings)</div><div className="v">{avg(res.data.summary.rating)}</div></div>
            <div className="card stat"><div className="l">Food · Service · Place</div><div className="v">{avg(res.data.summary.food)} · {avg(res.data.summary.service)} · {avg(res.data.summary.ambience)}</div></div>
            <div className="card stat"><div className="l">Unhappy guests (1 or 2 stars)</div><div className="v">{res.data.summary.unhappy}</div></div>
          </div>
          {res.data.feedback.length === 0 ? (
            <Empty>No ratings in this period. Guests can rate their visit from their order page once their food is served.</Empty>
          ) : (
            <div className="stack">
              {res.data.feedback.map((f) => (
                <div key={f.id} className={`card pad ${f.rating <= 2 ? "fb-low" : ""}`}>
                  <div className="row between">
                    <span aria-label={`${f.rating} out of 5`} className="stars">{stars(f.rating)}</span>
                    <span className="small muted">Order #{f.orderNumber}{f.table ? ` · Table ${f.table}` : ""} · {timeAgo(f.createdAt)}</span>
                  </div>
                  {f.comment && <p style={{ margin: "6px 0 0", whiteSpace: "pre-wrap" }}>{f.comment}</p>}
                  {f.customerName && <div className="small muted">{f.customerName}</div>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
