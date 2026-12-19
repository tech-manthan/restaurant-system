import { useState } from "react";
import { api } from "../lib/api";
import { inr } from "../lib/format";
import type { Order } from "../lib/types";
import { useSession } from "../session";
import { useAsync } from "../components/ui";

export interface Split {
  id: string;
  position: number;
  label: string;
  amount_paise: number;
  items: { orderItemId: string; name: string; qty: number }[];
  status: "open" | "pending" | "paid";
  payment_method: string | null;
}

const STATUS: Record<Split["status"], string> = { open: "To pay", pending: "Paying online", paid: "Paid" };

/** Split an unpaid bill equally or by item, then take each part separately. */
export function SplitBill({ order, onPaid }: { order: Order; onPaid: (o: Order) => void }) {
  const { can } = useSession();
  const res = useAsync(() => api<{ splits: Split[] }>(`/api/orders/${order.id}/splits`), [order.id]);
  const [mode, setMode] = useState<null | "equal" | "items">(null);
  const [parts, setParts] = useState(2);
  // for each unit of each line, which guest pays it (0-based)
  const units = order.items.flatMap((i) => Array.from({ length: i.qty }, (_, n) => ({ key: `${i.id}:${n}`, itemId: i.id, name: i.name, each: Math.round(i.total_paise / i.qty) })));
  const [who, setWho] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!res.data) return null;
  const splits = res.data.splits;
  const anyPaid = splits.some((s) => s.status !== "open");

  const saveEqual = () =>
    run(async () => {
      res.setData(await api<{ splits: Split[] }>(`/api/orders/${order.id}/splits`, { method: "PUT", body: { mode: "equal", parts } }));
      setMode(null);
    });
  const saveItems = () =>
    run(async () => {
      const groups: { orderItemId: string; qty: number }[][] = Array.from({ length: parts }, () => []);
      for (const u of units) {
        const g = groups[who[u.key] ?? 0]!;
        const e = g.find((x) => x.orderItemId === u.itemId);
        if (e) e.qty++;
        else g.push({ orderItemId: u.itemId, qty: 1 });
      }
      if (groups.some((g) => !g.length)) throw new Error("Give every guest at least one item, or use fewer guests");
      res.setData(await api<{ splits: Split[] }>(`/api/orders/${order.id}/splits`, { method: "PUT", body: { mode: "items", groups } }));
      setMode(null);
    });
  const clear = () =>
    run(async () => {
      res.setData(await api<{ splits: Split[] }>(`/api/orders/${order.id}/splits`, { method: "DELETE" }));
    });
  const pay = (s: Split, method: "cash" | "upi" | "card") =>
    run(async () => {
      const r = await api<{ order: Order }>(`/api/orders/${order.id}/payments`, { body: { method, splitId: s.id }, ok: `${s.label} paid` });
      await res.reload();
      onPaid(r.order);
    });

  const guestTotals = Array.from({ length: parts }, (_, g) => units.filter((u) => (who[u.key] ?? 0) === g).reduce((s, u) => s + u.each, 0));

  return (
    <div className="stack" style={{ gap: 8 }}>
      {error && <div className="error" role="alert">{error}</div>}
      {splits.length > 0 ? (
        <>
          <span className="label">Split bill</span>
          {splits.map((s) => (
            <div key={s.id} className="row between card pad" style={{ padding: "8px 12px" }}>
              <div>
                <b>{s.label}</b> · {inr(s.amount_paise)} <span className={`badge ${s.status === "paid" ? "paid" : ""}`}>{STATUS[s.status]}{s.payment_method ? ` (${s.payment_method})` : ""}</span>
                {s.items.length > 0 && <div className="small muted">{s.items.map((i) => `${i.qty} × ${i.name}`).join(", ")}</div>}
              </div>
              {s.status === "open" && can("manager", "cashier") && (
                <div className="row">
                  <button className="btn sm" disabled={busy} onClick={() => pay(s, "cash")} aria-label={`${s.label} paid by cash`}>Cash</button>
                  <button className="btn sm" disabled={busy} onClick={() => pay(s, "upi")} aria-label={`${s.label} paid by UPI`}>UPI</button>
                  <button className="btn sm" disabled={busy} onClick={() => pay(s, "card")} aria-label={`${s.label} paid by card`}>Card</button>
                </div>
              )}
            </div>
          ))}
          {!anyPaid && <button className="btn sm" disabled={busy} onClick={clear}>Remove split</button>}
        </>
      ) : mode === null ? (
        <div className="row">
          <button className="btn sm" onClick={() => setMode("equal")}>Split equally</button>
          {units.length > 1 && <button className="btn sm" onClick={() => setMode("items")}>Split by item</button>}
        </div>
      ) : (
        <div className="stack card pad" style={{ gap: 8 }}>
          <label className="row">
            <span>Guests</span>
            <input className="input" type="number" min={2} max={20} value={parts} style={{ width: 80 }} onChange={(e) => setParts(Math.min(20, Math.max(2, Number(e.target.value) || 2)))} aria-label="Number of guests" />
          </label>
          {mode === "equal" ? (
            <div className="small muted">About {inr(Math.ceil(order.total_paise / parts))} each</div>
          ) : (
            <>
              {units.map((u) => (
                <div key={u.key} className="row between">
                  <span className="small">{u.name}</span>
                  <select className="input" style={{ width: 120 }} aria-label={`Who pays for ${u.name}`} value={who[u.key] ?? 0} onChange={(e) => setWho({ ...who, [u.key]: Number(e.target.value) })}>
                    {Array.from({ length: parts }, (_, g) => <option key={g} value={g}>Guest {g + 1}</option>)}
                  </select>
                </div>
              ))}
              <div className="small muted">{guestTotals.map((t, g) => `Guest ${g + 1}: ${inr(t)}`).join(" · ")} (tax and round-off settle on the last guest)</div>
            </>
          )}
          <div className="row">
            <button className="btn sm primary" disabled={busy} onClick={mode === "equal" ? saveEqual : saveItems}>Save split</button>
            <button className="btn sm" onClick={() => setMode(null)}>Back</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Move an open order to another table. */
export function MoveTable({ order, onMoved }: { order: Order; onMoved: () => void }) {
  const tables = useAsync(() => api<{ tables: { id: string; label: string; is_active: boolean }[] }>("/api/tables"), []);
  const [error, setError] = useState<string | null>(null);
  if (!tables.data) return null;
  return (
    <div className="row">
      <label className="small" htmlFor={`move-${order.id}`}>Move to table</label>
      <select
        id={`move-${order.id}`}
        className="input"
        style={{ width: 140 }}
        value={order.table_id ?? ""}
        onChange={async (e) => {
          try {
            setError(null);
            await api(`/api/orders/${order.id}/move`, { body: { tableId: e.target.value }, ok: "Order moved" });
            onMoved();
          } catch (err) {
            setError((err as Error).message);
          }
        }}
      >
        {!order.table_id && <option value="">No table</option>}
        {tables.data.tables.filter((t) => t.is_active).map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
      </select>
      {error && <span className="error small">{error}</span>}
    </div>
  );
}
