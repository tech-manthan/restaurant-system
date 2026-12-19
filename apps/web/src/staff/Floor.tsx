import { useRef, useState, type PointerEvent } from "react";
import { CALL_LABEL, type CallKind, type TableState } from "@parosa/shared";
import { api } from "../lib/api";
import { clock, inr, timeAgo } from "../lib/format";
import type { Order } from "../lib/types";
import { useOrderEvents } from "../lib/useLiveOrders";
import { useSession } from "../session";
import { Empty, Loading, PayBadge, StatusBadge, useAsync } from "../components/ui";
import { OrderDetail } from "./OrderCard";

export interface FloorTable {
  id: string;
  label: string;
  seats: number;
  area: string;
  pos_x: number;
  pos_y: number;
  shape: "square" | "round" | "long";
  open_orders: number;
  open_total_paise: number;
  unpaid_orders: number;
  oldest_at: string | null;
  open_calls: number;
  reservation: { number: number; guest_name: string; party_size: number; starts_at: string } | null;
  state: TableState;
}
interface Call {
  id: string;
  table_id: string;
  table_label: string;
  kind: CallKind;
  status: "open" | "acknowledged";
  created_at: string;
  acknowledged_by_name: string | null;
}

const STATE_LABEL: Record<TableState, string> = { free: "Free", occupied: "Seated", reserved: "Reserved soon", attention: "Needs you" };

/** Tables without a saved spot are laid out on a simple grid. */
export function placed(tables: FloorTable[]) {
  const unset = tables.every((t) => t.pos_x === 0 && t.pos_y === 0);
  if (!unset) return tables;
  const cols = Math.max(1, Math.ceil(Math.sqrt(tables.length)));
  return tables.map((t, i) => ({ ...t, pos_x: 8 + (i % cols) * Math.floor(84 / Math.max(cols - 1, 1)), pos_y: 10 + Math.floor(i / cols) * 18 }));
}

export function FloorPage() {
  const { can } = useSession();
  const res = useAsync(() => api<{ tables: FloorTable[]; calls: Call[] }>("/api/floor"), []);
  useOrderEvents(() => void res.reload());
  const [area, setArea] = useState<string>("");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<FloorTable[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<string | null>(null);

  if (!res.data) return <Loading error={res.error} />;
  const all = placed(draft ?? res.data.tables);
  const areas = [...new Set(all.map((t) => t.area))].sort();
  const shown = all.filter((t) => !area || t.area === area);
  const calls = res.data.calls;

  function startEdit() {
    setDraft(placed(res.data!.tables));
    setEditing(true);
    setSelected(null);
  }
  function onMove(e: PointerEvent) {
    if (!editing || !drag.current || !box.current) return;
    const r = box.current.getBoundingClientRect();
    const x = Math.round(Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)));
    const y = Math.round(Math.min(100, Math.max(0, ((e.clientY - r.top) / r.height) * 100)));
    const id = drag.current;
    setDraft((d) => d!.map((t) => (t.id === id ? { ...t, pos_x: x, pos_y: y } : t)));
  }
  async function saveLayout() {
    try {
      setError(null);
      await api("/api/floor/layout", { method: "PUT", body: { tables: draft!.map((t) => ({ id: t.id, area: t.area, posX: t.pos_x, posY: t.pos_y, shape: t.shape })) } });
      setEditing(false);
      setDraft(null);
      void res.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const patchDraft = (id: string, p: Partial<FloorTable>) => setDraft((d) => d!.map((t) => (t.id === id ? { ...t, ...p } : t)));
  async function callAction(c: Call, action: "acknowledge" | "resolve") {
    await api(`/api/floor/calls/${c.id}/${action}`, { method: "POST", body: {}, ok: "Call updated" });
    void res.reload();
  }
  const sel = all.find((t) => t.id === selected) ?? null;

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Floor</h1>
        {can("manager") && (editing ? (
          <div className="row">
            <button className="btn" onClick={() => { setEditing(false); setDraft(null); }}>Cancel</button>
            <button className="btn primary" onClick={saveLayout}>Save layout</button>
          </div>
        ) : (
          <button className="btn" onClick={startEdit}>Edit layout</button>
        ))}
      </div>
      {error && <div className="error" role="alert">{error}</div>}

      {calls.length > 0 && (
        <div className="stack" style={{ gap: 6 }} aria-live="polite">
          {calls.map((c) => (
            <div key={c.id} className={`call-row ${c.status}`}>
              <div><b>Table {c.table_label}</b> {CALL_LABEL[c.kind].toLowerCase()} <span className="small muted">{timeAgo(c.created_at)}{c.acknowledged_by_name ? ` · ${c.acknowledged_by_name} is on it` : ""}</span></div>
              <div className="row">
                {c.status === "open" && <button className="btn sm" onClick={() => callAction(c, "acknowledge")}>I'm on it</button>}
                <button className="btn sm primary" onClick={() => callAction(c, "resolve")}>Done</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {areas.length > 1 && (
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={!area} className={!area ? "on" : ""} onClick={() => setArea("")}>All areas</button>
          {areas.map((a) => <button key={a} role="tab" aria-selected={area === a} className={area === a ? "on" : ""} onClick={() => setArea(a)}>{a || "No area"}</button>)}
        </div>
      )}

      {all.length === 0 ? (
        <div className="card"><Empty>Add tables first, under Tables & QR codes.</Empty></div>
      ) : (
        <>
          <div className="row small">
            {(Object.keys(STATE_LABEL) as TableState[]).map((s) => <span key={s} className="row" style={{ gap: 4 }}><span className={`dot ${s}`} /> {STATE_LABEL[s]}</span>)}
          </div>
          <div
            ref={box}
            className={`floor ${editing ? "editing" : ""}`}
            onPointerMove={onMove}
            onPointerUp={() => (drag.current = null)}
            onPointerLeave={() => (drag.current = null)}
          >
            {shown.map((t) => (
              <button
                key={t.id}
                className={`ftable ${t.shape} ${t.state} ${selected === t.id ? "sel" : ""}`}
                style={{ left: `${t.pos_x}%`, top: `${t.pos_y}%` }}
                onPointerDown={(e) => {
                  if (!editing) return;
                  drag.current = t.id;
                  (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
                }}
                onClick={() => setSelected(t.id)}
                aria-label={`Table ${t.label}, ${STATE_LABEL[t.state]}`}
              >
                <b>{t.label}</b>
                <span className="small">{t.open_orders ? inr(t.open_total_paise) : `${t.seats} seats`}</span>
                {t.open_calls > 0 && <span className="ping" aria-hidden>!</span>}
              </button>
            ))}
          </div>
        </>
      )}

      {sel && editing && (
        <div className="card pad row">
          <b>Table {sel.label}</b>
          <label className="row small">Area <input className="input" value={sel.area} maxLength={40} onChange={(e) => patchDraft(sel.id, { area: e.target.value })} style={{ width: 140 }} /></label>
          <label className="row small">Shape
            <select className="input" value={sel.shape} onChange={(e) => patchDraft(sel.id, { shape: e.target.value as FloorTable["shape"] })}>
              <option value="square">Square</option><option value="round">Round</option><option value="long">Long</option>
            </select>
          </label>
          <span className="small muted">Drag tables to where they stand.</span>
        </div>
      )}
      {sel && !editing && <TablePanel table={sel} onChanged={() => void res.reload()} />}
    </div>
  );
}

function TablePanel({ table, onChanged }: { table: FloorTable; onChanged: () => void }) {
  const res = useAsync(() => api<{ orders: (Order & { table_id: string })[] }>("/api/orders?active=true&limit=200"), [table.id, table.open_orders, table.open_total_paise]);
  const [open, setOpen] = useState<Order | null>(null);
  const orders = (res.data?.orders ?? []).filter((o) => o.table_id === table.id);
  return (
    <div className="card pad stack">
      <div className="row between">
        <h2 style={{ margin: 0 }}>Table {table.label}</h2>
        <span className="small muted">{table.seats} seats{table.area ? ` · ${table.area}` : ""}</span>
      </div>
      {table.reservation && (
        <div className="notice">Booked for {table.reservation.guest_name}, party of {table.reservation.party_size}, at {clock(table.reservation.starts_at)}</div>
      )}
      {!res.data ? <Loading error={res.error} /> : orders.length === 0 ? <div className="muted small">No open orders.</div> : (
        <table className="data">
          <tbody>
            {orders.map((o) => (
              <tr key={o.id} className="click" tabIndex={0} onClick={() => setOpen(o)} onKeyDown={(e) => e.key === "Enter" && setOpen(o)}>
                <td><b>#{o.number}</b> <span className="small muted">{clock(o.created_at)}</span></td>
                <td><StatusBadge status={o.status} /> <PayBadge status={o.payment_status} /></td>
                <td className="right num">{inr(o.total_paise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && <OrderDetail order={open} onClose={() => setOpen(null)} onChanged={(o) => { setOpen(o); void res.reload(); onChanged(); }} />}
    </div>
  );
}
