import { useState, type FormEvent } from "react";
import { api } from "../lib/api";
import { inr, timeAgo } from "../lib/format";
import { useSession } from "../session";
import { Empty, Field, Loading, Modal, useAsync } from "../components/ui";

interface Guest { id: string; phone: string; name: string; points: number; pendingPoints?: number; verified?: boolean; visits: number; spentPaise: number; lastVisitAt: string | null }
interface LedgerRow { id: string; kind: string; points: number; note: string; createdAt: string; orderNumber: number | null; by: string | null }

const KIND_LABEL: Record<string, string> = { earn: "Earned", redeem: "Used", reverse_earn: "Taken back (cancelled)", reverse_redeem: "Given back", adjust: "Adjusted" };
const showPhone = (p: string) => (p.length === 12 && p.startsWith("91") ? `+91 ${p.slice(2, 7)} ${p.slice(7)}` : p);

export function CustomersPage() {
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const res = useAsync(() => api<{ customers: Guest[] }>(`/api/customers${search ? `?q=${encodeURIComponent(search)}` : ""}`), [search]);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="stack">
      <div className="page-head"><h1>Guests</h1></div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); }}>
        <input className="input" aria-label="Search guests" placeholder="Name or phone" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 260 }} />
        <button className="btn">Search</button>
      </form>
      {!res.data ? (
        <Loading error={res.error} />
      ) : res.data.customers.length === 0 ? (
        <Empty>{search ? "No guests match that." : "Guests show up here once they pay a bill with their phone number on it."}</Empty>
      ) : (
        <div className="table-wrap card">
          <table className="data">
            <thead><tr><th>Guest</th><th className="right">Points</th><th className="right">Visits</th><th className="right">Spent</th><th>Last visit</th></tr></thead>
            <tbody>
              {res.data.customers.map((c) => (
                <tr key={c.id} className="click" onClick={() => setOpen(c.id)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setOpen(c.id)}>
                  <td>{c.name || "Guest"}<div className="small muted">{showPhone(c.phone)}</div></td>
                  <td className="right num">{c.points}{(c.pendingPoints ?? 0) > 0 && <div className="small muted">+{c.pendingPoints} waiting</div>}</td>
                  <td className="right num">{c.visits}</td>
                  <td className="right num">{inr(c.spentPaise)}</td>
                  <td className="small">{c.lastVisitAt ? timeAgo(c.lastVisitAt) : "Not yet"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <GuestDetail id={open} onClose={() => { setOpen(null); res.reload(); }} />}
    </div>
  );
}

function GuestDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useSession();
  const res = useAsync(() => api<Guest & { firstVisitAt: string | null; ledger: LedgerRow[] }>(`/api/customers/${id}`), [id]);
  const [points, setPoints] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  async function adjust(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api(`/api/customers/${id}/adjust`, { body: { points: Number(points), note }, ok: "Points updated" });
      setPoints("");
      setNote("");
      res.reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  const g = res.data;
  return (
    <Modal title={g ? g.name || showPhone(g.phone) : "Guest"} onClose={onClose}>
      {!g ? (
        <Loading error={res.error} />
      ) : (
        <div className="stack">
          <div className="grid g3">
            <div className="card stat">
              <div className="l">Points</div>
              <div className="v">{g.points}</div>
              {(g.pendingPoints ?? 0) > 0 && <div className="small muted">{g.pendingPoints} more once the guest checks their number</div>}
              {g.verified === false && !g.pendingPoints && <div className="small muted">Number not checked yet</div>}
            </div>
            <div className="card stat"><div className="l">Visits</div><div className="v">{g.visits}</div></div>
            <div className="card stat"><div className="l">Spent</div><div className="v">{inr(g.spentPaise)}</div></div>
          </div>
          <table className="data">
            <tbody>
              {g.ledger.map((l) => (
                <tr key={l.id}>
                  <td>{KIND_LABEL[l.kind] ?? l.kind}{l.orderNumber ? ` · order #${l.orderNumber}` : ""}{l.note && <div className="small muted">{l.note}{l.by ? ` (${l.by})` : ""}</div>}</td>
                  <td className="right num">{l.points > 0 ? `+${l.points}` : l.points}</td>
                  <td className="small muted right">{timeAgo(l.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {can("manager") && (
            <form className="stack" onSubmit={adjust}>
              <div className="grid g2">
                <Field label="Add or remove points" hint="Use a minus sign to remove"><input className="input" inputMode="numeric" value={points} onChange={(e) => setPoints(e.target.value.replace(/[^\d-]/g, ""))} /></Field>
                <Field label="Reason"><input className="input" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} /></Field>
              </div>
              {error && <div className="error" role="alert">{error}</div>}
              <div className="row"><button className="btn" disabled={!points || points === "-" || !note.trim()}>Save points</button></div>
            </form>
          )}
        </div>
      )}
    </Modal>
  );
}
