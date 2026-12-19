import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { RESERVATION_LABEL, type ReservationStatus } from "@parosa/shared";
import { api } from "../lib/api";
import { Field, Loading, useAsync } from "../components/ui";
import { useBrand, type PublicRestaurant } from "./types";

const pad = (n: number) => String(n).padStart(2, "0");
function localDate(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Guest booking form at /r/:slug/book. */
export function BookTable() {
  const { slug = "" } = useParams();
  const nav = useNavigate();
  const res = useAsync(() => api<PublicRestaurant>(`/api/public/r/${slug}`, { auth: false }), [slug]);
  const r = res.data;
  useBrand(r?.branding.primaryColor);
  const now = new Date();
  const [guestName, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [partySize, setParty] = useState(2);
  const [date, setDate] = useState(localDate(now));
  const [time, setTime] = useState("19:30");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (r) document.title = `Book a table · ${r.branding.displayName || r.name}`;
  }, [r]);

  if (!r) return <div className="guest"><Loading error={res.error} /></div>;
  const name = r.branding.displayName || r.name;
  const cfg = r.reservations;
  const last = new Date(now.getTime() + (cfg?.maxDaysAhead ?? 30) * 86_400_000);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const startsAt = new Date(`${date}T${time}:00`).toISOString();
      const out = await api<{ token: string }>(`/api/public/r/${slug}/reservations`, { body: { guestName, phone, partySize, startsAt, notes }, auth: false, ok: "Booking request sent" });
      nav(`/b/${out.token}`, { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="guest">
      <header className="g-hero">
        <div className="name">{name}</div>
        <div className="small muted">Book a table</div>
      </header>
      <div className="pad stack">
        {!cfg?.allowOnline ? (
          <div className="notice">{name} takes bookings by phone. Please call them to book.</div>
        ) : (
          <form className="stack" onSubmit={submit}>
            {error && <div className="error" role="alert">{error}</div>}
            <Field label="Your name"><input className="input" value={guestName} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="name" required /></Field>
            <Field label="Phone" hint="The restaurant uses this to confirm your booking."><input className="input" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} pattern="\+?[0-9 \-]{8,16}" autoComplete="tel" required /></Field>
            <Field label="People" hint={`For more than ${cfg.maxPartySize}, please call.`}>
              <input className="input" type="number" min={1} max={cfg.maxPartySize} value={partySize} onChange={(e) => setParty(Number(e.target.value) || 1)} required />
            </Field>
            <div className="grid g2">
              <Field label="Day"><input className="input" type="date" min={localDate(now)} max={localDate(last)} value={date} onChange={(e) => setDate(e.target.value)} required /></Field>
              <Field label="Time"><input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} required /></Field>
            </div>
            <Field label="Anything we should know?"><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} placeholder="Birthday, high chair…" /></Field>
            <button className="btn primary lg" disabled={busy}>{busy ? "Sending…" : "Request booking"}</button>
            <p className="small muted" style={{ margin: 0 }}>The restaurant confirms your booking. You can check it on the next page.</p>
          </form>
        )}
        <Link className="small" to={`/r/${slug}`} style={{ textAlign: "center" }}>See the menu</Link>
      </div>
    </div>
  );
}

interface PublicBooking { number: number; guest_name: string; party_size: number; starts_at: string; status: ReservationStatus }

const GUEST_STATUS: Partial<Record<ReservationStatus, string>> = {
  requested: "Waiting for the restaurant to confirm",
  booked: "Your table is booked",
  seated: "Enjoy your meal",
  completed: "Thanks for visiting",
  cancelled: "This booking is cancelled",
  no_show: "This booking was missed",
};

/** Booking status at /b/:token. */
export function BookingStatus() {
  const { token = "" } = useParams();
  const res = useAsync(() => api<{ reservation: PublicBooking; restaurant: PublicRestaurant }>(`/api/public/reservations/${token}`, { auth: false }), [token]);
  const [error, setError] = useState<string | null>(null);
  useBrand(res.data?.restaurant.branding.primaryColor);
  if (!res.data) return <div className="guest"><Loading error={res.error} /></div>;
  const { reservation: b, restaurant: r } = res.data;
  async function cancelBooking() {
    if (!window.confirm("Cancel this booking?")) return;
    try {
      await api(`/api/public/reservations/${token}/cancel`, { body: {}, auth: false, ok: "Booking cancelled" });
      void res.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <div className="guest">
      <header className="g-hero">
        <div className="small muted">{r.branding.displayName || r.name}</div>
        <div className="name">Booking #{b.number}</div>
      </header>
      <div className="pad stack">
        <h1 aria-live="polite">{GUEST_STATUS[b.status] ?? RESERVATION_LABEL[b.status]}</h1>
        <div className="card pad stack" style={{ gap: 4 }}>
          <div>{b.guest_name}, {b.party_size} {b.party_size === 1 ? "person" : "people"}</div>
          <div><b>{new Date(b.starts_at).toLocaleString("en-IN", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" })}</b></div>
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        {(b.status === "requested" || b.status === "booked") && <button className="btn danger" onClick={cancelBooking}>Cancel booking</button>}
        <Link className="small" to={`/r/${r.slug}`} style={{ textAlign: "center" }}>See the menu</Link>
      </div>
    </div>
  );
}

interface WaitEntry { guestName: string; partySize: number; status: "waiting" | "notified" | "seated" | "left"; quotedMin: number; joinedAt: string; ahead: number }

/** Waitlist place at /w/:token. Refreshes every 20 seconds. */
export function WaitlistStatus() {
  const { token = "" } = useParams();
  const res = useAsync(() => api<{ entry: WaitEntry; restaurant: PublicRestaurant }>(`/api/public/waitlist/${token}`, { auth: false }), [token]);
  useEffect(() => {
    const id = setInterval(() => void res.reload(), 20_000);
    return () => clearInterval(id);
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps
  useBrand(res.data?.restaurant.branding.primaryColor);
  if (!res.data) return <div className="guest"><Loading error={res.error} /></div>;
  const { entry: w, restaurant: r } = res.data;
  const headline =
    w.status === "notified" ? "Your table is ready. Please come to the front." :
    w.status === "seated" ? "You're seated. Enjoy!" :
    w.status === "left" ? "You're off the waitlist" :
    w.ahead === 0 ? "You're next" : `${w.ahead} ${w.ahead === 1 ? "party" : "parties"} ahead of you`;
  return (
    <div className="guest">
      <header className="g-hero">
        <div className="small muted">{r.branding.displayName || r.name}</div>
        <div className="name">Waitlist</div>
      </header>
      <div className="pad stack">
        <h1 aria-live="polite">{headline}</h1>
        <div className="card pad small">{w.guestName}, {w.partySize} {w.partySize === 1 ? "person" : "people"} · quoted about {w.quotedMin} min</div>
        <Link className="btn" to={`/r/${r.slug}`}>Look at the menu while you wait</Link>
      </div>
    </div>
  );
}
