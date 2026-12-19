import { useState, type FormEvent } from "react";
import { RESERVATION_FLOW, RESERVATION_LABEL, type ReservationStatus } from "@parosa/shared";
import { api } from "../lib/api";
import { clock, timeAgo, today } from "../lib/format";
import type { DiningTable } from "../lib/types";
import { useOrderEvents } from "../lib/useLiveOrders";
import { Empty, Field, Loading, Modal, useAsync } from "../components/ui";

export interface Reservation {
  id: string;
  number: number;
  guest_name: string;
  phone: string;
  party_size: number;
  starts_at: string;
  duration_min: number;
  table_id: string | null;
  table_label: string | null;
  status: ReservationStatus;
  source: "staff" | "online";
  notes: string;
}
interface WaitingGuest {
  id: string;
  guest_name: string;
  phone: string;
  party_size: number;
  quoted_min: number;
  status: "waiting" | "notified" | "seated" | "left";
  table_label: string | null;
  notes: string;
  public_token: string;
  created_at: string;
}

const ACTION_LABEL: Partial<Record<ReservationStatus, string>> = {
  booked: "Confirm",
  seated: "Seat",
  completed: "Done",
  cancelled: "Cancel",
  no_show: "No-show",
};

/** A date and time typed in the restaurant's local time, as an ISO string with its offset. */
export function localToIso(date: string, time: string): string {
  return new Date(`${date}T${time}:00`).toISOString();
}
function isoToLocal(iso: string) {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

export function ReservationsPage() {
  const [tab, setTab] = useState<"bookings" | "waitlist">("bookings");
  return (
    <div className="stack">
      <div className="page-head"><h1>Reservations</h1></div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "bookings"} className={tab === "bookings" ? "on" : ""} onClick={() => setTab("bookings")}>Bookings</button>
        <button role="tab" aria-selected={tab === "waitlist"} className={tab === "waitlist" ? "on" : ""} onClick={() => setTab("waitlist")}>Waitlist</button>
      </div>
      {tab === "bookings" ? <Bookings /> : <Waitlist />}
    </div>
  );
}

function useTables() {
  return useAsync(() => api<{ tables: DiningTable[] }>("/api/tables"), []);
}

function Bookings() {
  const [date, setDate] = useState(today());
  const res = useAsync(() => api<{ reservations: Reservation[] }>(`/api/reservations?date=${date}`), [date]);
  const requested = useAsync(() => api<{ reservations: Reservation[] }>("/api/reservations?status=requested"), []);
  const tables = useTables();
  useOrderEvents(() => { void res.reload(); void requested.reload(); });
  const [editing, setEditing] = useState<Reservation | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function move(r: Reservation, status: ReservationStatus) {
    try {
      setError(null);
      await api(`/api/reservations/${r.id}/status`, { method: "POST", body: { status }, ok: "Booking updated" });
      void res.reload();
      void requested.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const pending = requested.data?.reservations ?? [];
  const rows = res.data?.reservations ?? [];

  return (
    <div className="stack">
      {error && <div className="error" role="alert">{error}</div>}
      {pending.length > 0 && (
        <div className="card pad stack">
          <h2 style={{ margin: 0 }}>Online requests to confirm</h2>
          {pending.map((r) => (
            <div key={r.id} className="row between">
              <div><b>{r.guest_name}</b>, {r.party_size} people, {new Date(r.starts_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}{r.notes && <span className="small muted"> · {r.notes}</span>}</div>
              <div className="row">
                <button className="btn sm" onClick={() => setEditing(r)}>Pick a table</button>
                <button className="btn sm primary" onClick={() => move(r, "booked")}>Confirm</button>
                <button className="btn sm danger" onClick={() => move(r, "cancelled")}>Decline</button>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="row between">
        <label className="row">Day <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <button className="btn primary" onClick={() => setEditing("new")}>New booking</button>
      </div>
      <div className="card">
        {!res.data ? <Loading error={res.error} /> : rows.length === 0 ? <Empty>No bookings on this day.</Empty> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Time</th><th>Guest</th><th>People</th><th>Table</th><th>Status</th><th /></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="num">{clock(r.starts_at)}</td>
                    <td><b>{r.guest_name}</b>{r.phone && <div className="small muted">{r.phone}</div>}{r.notes && <div className="small muted">{r.notes}</div>}</td>
                    <td className="num">{r.party_size}</td>
                    <td>{r.table_label ?? <span className="muted">Not set</span>}</td>
                    <td><span className={`badge res-${r.status}`}>{RESERVATION_LABEL[r.status]}</span>{r.source === "online" && <span className="small muted"> online</span>}</td>
                    <td className="right">
                      <div className="row" style={{ justifyContent: "flex-end" }}>
                        {["requested", "booked"].includes(r.status) && <button className="btn sm" onClick={() => setEditing(r)}>Edit</button>}
                        {RESERVATION_FLOW[r.status].map((s) => (
                          <button key={s} className={`btn sm ${s === "cancelled" || s === "no_show" ? "danger" : ""}`} onClick={() => move(r, s)}>{ACTION_LABEL[s]}</button>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {editing && (
        <BookingForm
          booking={editing === "new" ? null : editing}
          defaultDate={date}
          tables={tables.data?.tables.filter((t) => t.is_active) ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void res.reload(); void requested.reload(); }}
        />
      )}
    </div>
  );
}

export function BookingForm(props: { booking: Reservation | null; defaultDate: string; tables: DiningTable[]; onClose: () => void; onSaved: () => void }) {
  const b = props.booking;
  const start = b ? isoToLocal(b.starts_at) : { date: props.defaultDate, time: "19:30" };
  const [guestName, setName] = useState(b?.guest_name ?? "");
  const [phone, setPhone] = useState(b?.phone ?? "");
  const [partySize, setParty] = useState(b?.party_size ?? 2);
  const [date, setDate] = useState(start.date);
  const [time, setTime] = useState(start.time);
  const [durationMin, setDuration] = useState(b?.duration_min ?? 90);
  const [tableId, setTable] = useState<string>(b?.table_id ?? "");
  const [notes, setNotes] = useState(b?.notes ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body = { guestName, phone, partySize, startsAt: localToIso(date, time), durationMin, tableId: tableId || null, notes };
    try {
      if (b) await api(`/api/reservations/${b.id}`, { method: "PATCH", body });
      else await api("/api/reservations", { method: "POST", body });
      props.onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const fits = props.tables.filter((t) => t.seats >= partySize);
  return (
    <Modal title={b ? `Booking #${b.number}` : "New booking"} onClose={props.onClose}>
      <form className="stack" onSubmit={save}>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="grid g2">
          <Field label="Guest name"><input className="input" value={guestName} onChange={(e) => setName(e.target.value)} maxLength={80} required /></Field>
          <Field label="Phone"><input className="input" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={16} /></Field>
          <Field label="People"><input className="input" type="number" min={1} max={100} value={partySize} onChange={(e) => setParty(Number(e.target.value) || 1)} required /></Field>
          <Field label="Length (minutes)"><input className="input" type="number" min={15} max={600} step={15} value={durationMin} onChange={(e) => setDuration(Number(e.target.value) || 90)} /></Field>
          <Field label="Day"><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field>
          <Field label="Time"><input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} required /></Field>
        </div>
        <Field label="Table" hint={fits.length < props.tables.length ? "Only tables with enough seats are shown." : undefined}>
          <select className="input" value={tableId} onChange={(e) => setTable(e.target.value)}>
            <option value="">Decide later</option>
            {fits.map((t) => <option key={t.id} value={t.id}>{t.label} ({t.seats} seats)</option>)}
          </select>
        </Field>
        <Field label="Notes"><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="Birthday, high chair, window seat…" /></Field>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" onClick={props.onClose}>Close</button>
          <button className="btn primary" disabled={busy}>{b ? "Save" : "Add booking"}</button>
        </div>
      </form>
    </Modal>
  );
}

function Waitlist() {
  const res = useAsync(() => api<{ waitlist: WaitingGuest[] }>("/api/waitlist"), []);
  const tables = useTables();
  useOrderEvents(() => void res.reload());
  const [adding, setAdding] = useState(false);
  const [seating, setSeating] = useState<WaitingGuest | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function setStatus(w: WaitingGuest, status: WaitingGuest["status"], tableId?: string) {
    try {
      setError(null);
      await api(`/api/waitlist/${w.id}/status`, { method: "POST", body: { status, tableId }, ok: "Waitlist updated" });
      setSeating(null);
      void res.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function copy(w: WaitingGuest) {
    const url = `${location.origin}/w/${w.public_token}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(w.id);
    } catch {
      window.prompt("Copy this link for the guest", url);
    }
  }
  const active = (res.data?.waitlist ?? []).filter((w) => w.status === "waiting" || w.status === "notified");
  const done = (res.data?.waitlist ?? []).filter((w) => w.status === "seated" || w.status === "left");

  return (
    <div className="stack">
      {error && <div className="error" role="alert">{error}</div>}
      <div className="row between">
        <span className="muted">{active.length} waiting</span>
        <button className="btn primary" onClick={() => setAdding(true)}>Add to waitlist</button>
      </div>
      <div className="card">
        {!res.data ? <Loading error={res.error} /> : active.length === 0 ? <Empty>Nobody is waiting.</Empty> : (
          <table className="data">
            <tbody>
              {active.map((w, i) => (
                <tr key={w.id}>
                  <td className="num">{i + 1}</td>
                  <td><b>{w.guest_name}</b>, {w.party_size} people{w.phone && <div className="small muted">{w.phone}</div>}{w.notes && <div className="small muted">{w.notes}</div>}</td>
                  <td className="small">Waiting {timeAgo(w.created_at)}<div className="muted">Told {w.quoted_min} min</div></td>
                  <td>{w.status === "notified" ? <span className="badge res-booked">Table ready, told</span> : <span className="badge">Waiting</span>}</td>
                  <td className="right">
                    <div className="row" style={{ justifyContent: "flex-end" }}>
                      <button className="btn sm" onClick={() => copy(w)}>{copied === w.id ? "Link copied" : "Copy guest link"}</button>
                      {w.status === "waiting" && <button className="btn sm" onClick={() => setStatus(w, "notified")}>Table ready</button>}
                      <button className="btn sm primary" onClick={() => setSeating(w)}>Seat</button>
                      <button className="btn sm danger" onClick={() => setStatus(w, "left")}>Left</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {done.length > 0 && <div className="small muted">Earlier today: {done.map((w) => `${w.guest_name} (${w.status === "seated" ? `seated${w.table_label ? ` at ${w.table_label}` : ""}` : "left"})`).join(", ")}</div>}
      {adding && <WaitlistForm onClose={() => setAdding(false)} onSaved={() => { setAdding(false); void res.reload(); }} />}
      {seating && (
        <Modal title={`Seat ${seating.guest_name}`} onClose={() => setSeating(null)}>
          <div className="stack">
            <div className="grid g3">
              {(tables.data?.tables ?? []).filter((t) => t.is_active).map((t) => (
                <button key={t.id} className="btn" disabled={t.seats < seating.party_size} onClick={() => setStatus(seating, "seated", t.id)}>{t.label} · {t.seats}</button>
              ))}
            </div>
            <button className="btn" onClick={() => setStatus(seating, "seated")}>Seat without picking a table</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function WaitlistForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [guestName, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [partySize, setParty] = useState(2);
  const [quotedMin, setQuoted] = useState(15);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api("/api/waitlist", { method: "POST", body: { guestName, phone, partySize, quotedMin, notes }, ok: "Added to the waitlist" });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <Modal title="Add to waitlist" onClose={onClose}>
      <form className="stack" onSubmit={save}>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="grid g2">
          <Field label="Guest name"><input className="input" value={guestName} onChange={(e) => setName(e.target.value)} maxLength={80} required /></Field>
          <Field label="Phone"><input className="input" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={16} /></Field>
          <Field label="People"><input className="input" type="number" min={1} max={100} value={partySize} onChange={(e) => setParty(Number(e.target.value) || 1)} /></Field>
          <Field label="Wait you quoted (minutes)"><input className="input" type="number" min={0} max={600} step={5} value={quotedMin} onChange={(e) => setQuoted(Number(e.target.value) || 0)} /></Field>
        </div>
        <Field label="Notes"><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} /></Field>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button className="btn primary">Add</button>
        </div>
      </form>
    </Modal>
  );
}
