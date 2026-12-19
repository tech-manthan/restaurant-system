import { useState, type FormEvent } from "react";
import { api } from "../lib/api";
import { clock, inr, ROLE_LABEL } from "../lib/format";
import { useSession } from "../session";
import { Empty, Field, Loading, Modal, MoneyInput, useAsync } from "../components/ui";
import { localToIso } from "./Reservations";

interface Shift { id: string; userId: string; name: string; role: string; startsAt: string; endsAt: string; notes: string }
interface Attendance { id: string; userId: string; name: string; role: string; clockInAt: string; clockOutAt: string | null; notes: string; editedBy: string | null }
interface TipShare { userId: string; name: string; role: string; minutes: number; sharePaise: number }
interface TipSummary { totalPaise: number; tipCount: number; pool: "hours" | "equal"; shares: TipShare[]; payouts: { id: string; from: string; to: string; totalPaise: number; createdAt: string }[] }
interface StaffMember { id: string; name: string; role: string; is_active: boolean }

const day = (d: Date) => d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
const hm = (min: number) => `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, "0")}m`;
function startOfDay(offsetDays = 0) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  return d;
}
const q = (from: Date, to: Date) => `from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`;

export function StaffTimePage() {
  const { can } = useSession();
  const [tab, setTab] = useState<"me" | "roster" | "attendance" | "tips">("me");
  const tabs: [typeof tab, string, boolean][] = [
    ["me", "My time", true],
    ["roster", "Roster", true],
    ["attendance", "Attendance", can("manager")],
    ["tips", "Tips", can("manager", "cashier")],
  ];
  return (
    <div className="stack">
      <div className="page-head"><h1>Staff time</h1></div>
      <div className="tabs" role="tablist">
        {tabs.filter((t) => t[2]).map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>
      {tab === "me" && <MyTime />}
      {tab === "roster" && <Roster />}
      {tab === "attendance" && <AttendanceTab />}
      {tab === "tips" && <Tips />}
    </div>
  );
}

export function MyTime() {
  const res = useAsync(() => api<{ open: { id: string; clockInAt: string } | null; upcoming: { id: string; startsAt: string; endsAt: string; notes: string }[] }>("/api/me/attendance"), []);
  const [error, setError] = useState<string | null>(null);
  if (!res.data) return <Loading error={res.error} />;
  const act = async (what: "clock-in" | "clock-out") => {
    setError(null);
    try {
      await api(`/api/attendance/${what}`, { method: "POST", body: {}, ok: what === "clock-in" ? "Clocked in. Have a good shift." : "Clocked out" });
      res.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const { open, upcoming } = res.data;
  return (
    <div className="stack">
      <div className="card pad row between">
        <div>
          <b>{open ? "You're clocked in" : "You're clocked out"}</b>
          {open && <div className="small muted">Since {clock(open.clockInAt)}</div>}
        </div>
        {open ? <button className="btn" onClick={() => act("clock-out")}>Clock out</button> : <button className="btn primary" onClick={() => act("clock-in")}>Clock in</button>}
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <h3>Your next shifts</h3>
      {upcoming.length === 0 ? <Empty>No shifts planned for you yet.</Empty> : (
        <ul className="stack" style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {upcoming.map((s) => <li key={s.id} className="card pad">{day(new Date(s.startsAt))}, {clock(s.startsAt)} to {clock(s.endsAt)}{s.notes && <span className="muted"> · {s.notes}</span>}</li>)}
        </ul>
      )}
    </div>
  );
}

function Roster() {
  const { can } = useSession();
  const [week, setWeek] = useState(0);
  const from = startOfDay(week * 7);
  const to = startOfDay(week * 7 + 7);
  const res = useAsync(() => api<{ shifts: Shift[] }>(`/api/shifts?${q(from, to)}`), [week]);
  const [edit, setEdit] = useState<Shift | "new" | null>(null);
  const days = Array.from({ length: 7 }, (_, i) => startOfDay(week * 7 + i));
  return (
    <div className="stack">
      <div className="row between">
        <div className="row">
          <button className="btn sm" onClick={() => setWeek(week - 1)} aria-label="Previous week">‹</button>
          <b>{day(from)} to {day(startOfDay(week * 7 + 6))}</b>
          <button className="btn sm" onClick={() => setWeek(week + 1)} aria-label="Next week">›</button>
        </div>
        {can("manager") && <button className="btn primary" onClick={() => setEdit("new")}>Add shift</button>}
      </div>
      {!res.data ? <Loading error={res.error} /> : (
        <div className="stack">
          {days.map((d) => {
            const list = res.data!.shifts.filter((s) => new Date(s.startsAt).toDateString() === d.toDateString());
            return (
              <div key={d.toISOString()} className="card pad">
                <b>{day(d)}</b>
                {list.length === 0 ? <div className="small muted">No shifts</div> : list.map((s) => (
                  <div key={s.id} className="row between" style={{ marginTop: 6 }}>
                    <span>{s.name} <span className="muted small">{ROLE_LABEL[s.role] ?? s.role}</span></span>
                    <span className="row">
                      <span className="num">{clock(s.startsAt)} to {clock(s.endsAt)}</span>
                      {can("manager") && <button className="btn sm" onClick={() => setEdit(s)}>Edit</button>}
                    </span>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
      {edit && <ShiftForm shift={edit === "new" ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); res.reload(); }} />}
    </div>
  );
}

function ShiftForm({ shift, onClose, onSaved }: { shift: Shift | null; onClose: () => void; onSaved: () => void }) {
  const staff = useAsync(() => api<{ staff: StaffMember[] }>("/api/staff"), []);
  const pad = (n: number) => String(n).padStart(2, "0");
  const local = (iso: string | undefined, fallbackHour: number) => {
    const d = iso ? new Date(iso) : startOfDay(1);
    if (!iso) d.setHours(fallbackHour);
    return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
  };
  const s0 = local(shift?.startsAt, 10);
  const e0 = local(shift?.endsAt, 18);
  const [f, setF] = useState({ userId: shift?.userId ?? "", date: s0.date, start: s0.time, end: e0.time, notes: shift?.notes ?? "" });
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const startsAt = localToIso(f.date, f.start);
    let endsAt = localToIso(f.date, f.end);
    if (new Date(endsAt) <= new Date(startsAt)) endsAt = new Date(new Date(endsAt).getTime() + 86400_000).toISOString(); // past midnight
    try {
      const body = { userId: f.userId, startsAt, endsAt, notes: f.notes };
      if (shift) await api(`/api/shifts/${shift.id}`, { method: "PUT", body });
      else await api("/api/shifts", { body });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  async function remove() {
    if (!shift || !confirm("Delete this shift?")) return;
    await api(`/api/shifts/${shift.id}`, { method: "DELETE" });
    onSaved();
  }
  return (
    <Modal title={shift ? "Edit shift" : "Add shift"} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <Field label="Who">
          <select className="input" required value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })}>
            <option value="">Pick someone</option>
            {(staff.data?.staff ?? []).filter((s) => s.is_active).map((s) => <option key={s.id} value={s.id}>{s.name} ({ROLE_LABEL[s.role] ?? s.role})</option>)}
          </select>
        </Field>
        <div className="grid g3">
          <Field label="Day"><input className="input" type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Starts"><input className="input" type="time" required value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
          <Field label="Ends"><input className="input" type="time" required value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
        </div>
        <Field label="Note"><input className="input" maxLength={200} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="row">
          <button className="btn primary">Save shift</button>
          {shift && <button type="button" className="btn danger" onClick={remove}>Delete</button>}
        </div>
      </form>
    </Modal>
  );
}

function AttendanceTab() {
  const [days, setDays] = useState(7);
  const res = useAsync(() => api<{ attendance: Attendance[] }>(`/api/attendance?${q(startOfDay(-days + 1), startOfDay(1))}`), [days]);
  const [edit, setEdit] = useState<Attendance | null>(null);
  if (!res.data) return <Loading error={res.error} />;
  const totals = new Map<string, { name: string; min: number }>();
  for (const a of res.data.attendance) {
    const min = Math.max(0, Math.round(((a.clockOutAt ? new Date(a.clockOutAt).getTime() : Date.now()) - new Date(a.clockInAt).getTime()) / 60000));
    const t = totals.get(a.userId) ?? { name: a.name, min: 0 };
    t.min += min;
    totals.set(a.userId, t);
  }
  return (
    <div className="stack">
      <select className="input" aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ maxWidth: 160 }}>
        <option value={1}>Today</option>
        <option value={7}>Last 7 days</option>
        <option value={30}>Last 30 days</option>
      </select>
      {totals.size > 0 && (
        <div className="row" style={{ flexWrap: "wrap" }}>
          {[...totals.values()].map((t) => <span key={t.name} className="badge">{t.name}: {hm(t.min)}</span>)}
        </div>
      )}
      {res.data.attendance.length === 0 ? <Empty>Nobody clocked in during this period.</Empty> : (
        <div className="table-wrap card">
          <table className="data">
            <thead><tr><th>Who</th><th>In</th><th>Out</th><th /></tr></thead>
            <tbody>
              {res.data.attendance.map((a) => (
                <tr key={a.id}>
                  <td>{a.name}{a.editedBy && <div className="small muted">Changed by {a.editedBy}</div>}</td>
                  <td className="small">{day(new Date(a.clockInAt))}, {clock(a.clockInAt)}</td>
                  <td className="small">{a.clockOutAt ? clock(a.clockOutAt) : <span className="badge">Still in</span>}</td>
                  <td className="right"><button className="btn sm" onClick={() => setEdit(a)}>Fix times</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <AttendanceForm entry={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); res.reload(); }} />}
    </div>
  );
}

function AttendanceForm({ entry, onClose, onSaved }: { entry: Attendance; onClose: () => void; onSaved: () => void }) {
  const toLocal = (iso: string | null) => {
    if (!iso) return "";
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const [cin, setIn] = useState(toLocal(entry.clockInAt));
  const [cout, setOut] = useState(toLocal(entry.clockOutAt));
  const [notes, setNotes] = useState(entry.notes);
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`/api/attendance/${entry.id}`, { method: "PATCH", body: { clockInAt: new Date(cin).toISOString(), clockOutAt: cout ? new Date(cout).toISOString() : null, notes } });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <Modal title={`Fix times for ${entry.name}`} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <div className="grid g2">
          <Field label="Clocked in"><input className="input" type="datetime-local" required value={cin} onChange={(e) => setIn(e.target.value)} /></Field>
          <Field label="Clocked out" hint="Leave empty if still working"><input className="input" type="datetime-local" value={cout} onChange={(e) => setOut(e.target.value)} /></Field>
        </div>
        <Field label="Reason"><input className="input" maxLength={200} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="row"><button className="btn primary">Save times</button></div>
      </form>
    </Modal>
  );
}

function Tips() {
  const { can } = useSession();
  const [amount, setAmount] = useState(0);
  const [method, setMethod] = useState<"cash" | "card" | "upi">("cash");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [days, setDays] = useState(7);
  const from = startOfDay(-days + 1);
  const to = startOfDay(1);
  const sum = useAsync(() => (can("manager") ? api<TipSummary>(`/api/tips/summary?${q(from, to)}`) : Promise.resolve(null)), [days]);

  async function record(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    try {
      await api("/api/tips", { body: { amountPaise: amount, method }, ok: "Tip recorded" });
      setMsg({ ok: true, text: `Tip of ${inr(amount)} added.` });
      setAmount(0);
      sum.reload();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    }
  }
  async function payout() {
    if (!sum.data || !confirm(`Share ${inr(sum.data.totalPaise)} between ${sum.data.shares.length} people? These tips will be marked as paid out.`)) return;
    try {
      await api("/api/tips/payouts", { body: { from: from.toISOString(), to: to.toISOString() }, ok: "Tips shared out" });
      sum.reload();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    }
  }
  return (
    <div className="stack">
      <form className="card pad row" onSubmit={record} style={{ flexWrap: "wrap" }}>
        <Field label="Tip received"><MoneyInput value={amount} onChange={setAmount} /></Field>
        <Field label="Paid by">
          <select className="input" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
            <option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option>
          </select>
        </Field>
        <button className="btn primary" disabled={amount <= 0}>Add tip</button>
      </form>
      {msg && <div className={msg.ok ? "success" : "error"} role={msg.ok ? "status" : "alert"}>{msg.text}</div>}
      {can("manager") && (
        <>
          <div className="row between">
            <h3 style={{ margin: 0 }}>Tip pool</h3>
            <select className="input" aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ maxWidth: 160 }}>
              <option value={1}>Today</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option>
            </select>
          </div>
          {!sum.data ? <Loading error={sum.error} /> : (
            <div className="card pad stack">
              <div>{inr(sum.data.totalPaise)} from {sum.data.tipCount} tips not paid out yet, shared {sum.data.pool === "hours" ? "by hours worked" : "equally"}.</div>
              {sum.data.shares.length === 0 ? <div className="small muted">Nobody in the tip pool clocked in during this period.</div> : (
                <table className="data">
                  <tbody>
                    {sum.data.shares.map((s) => (
                      <tr key={s.userId}><td>{s.name} <span className="small muted">{ROLE_LABEL[s.role] ?? s.role}</span></td><td className="num">{hm(s.minutes)}</td><td className="right num"><b>{inr(s.sharePaise)}</b></td></tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div className="row"><button className="btn" disabled={sum.data.totalPaise <= 0 || sum.data.shares.length === 0} onClick={payout}>Mark as paid out</button></div>
              {sum.data.payouts.length > 0 && <div className="small muted">Last paid out: {inr(sum.data.payouts[0]!.totalPaise)} on {day(new Date(sum.data.payouts[0]!.createdAt))}</div>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
