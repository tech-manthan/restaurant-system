import { useState, type FormEvent } from "react";
import { api } from "../lib/api";
import { inr } from "../lib/format";

export function GuestCoupon({ token, onApplied }: { token: string; onApplied: () => void }) {
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function apply(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ discountPaise: number }>(`/api/public/orders/${token}/coupon`, { auth: false, body: { code: code.trim() }, ok: "Coupon applied" });
      setMsg({ ok: true, text: `Coupon applied. You save ${inr(r.discountPaise)}.` });
      onApplied();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="stack" style={{ gap: 4 }} onSubmit={apply}>
      <div className="row">
        <input className="input" aria-label="Coupon code" placeholder="Have a coupon code?" value={code} maxLength={24} onChange={(e) => setCode(e.target.value.toUpperCase())} style={{ maxWidth: 220 }} />
        <button className="btn sm" disabled={busy || !code.trim()}>Apply</button>
      </div>
      {msg && <div className={`small ${msg.ok ? "success" : "error"}`} role={msg.ok ? "status" : "alert"}>{msg.text}</div>}
    </form>
  );
}

function Stars({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <div className="row" role="radiogroup" aria-label={label} style={{ gap: 2 }}>
      <span className="small" style={{ minWidth: 70 }}>{label}</span>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${n} star${n > 1 ? "s" : ""}`} className={`star ${n <= value ? "on" : ""}`} onClick={() => onChange(n)}>★</button>
      ))}
    </div>
  );
}

export function Feedback({ token, state, onSent }: { token: string; state: { given: boolean; reviewUrl: string | null }; onSent: () => void }) {
  const [rating, setRating] = useState(0);
  const [food, setFood] = useState(0);
  const [service, setService] = useState(0);
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<string | null>(state.reviewUrl);
  const [sent, setSent] = useState(state.given);

  async function send(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = await api<{ reviewUrl: string | null }>(`/api/public/orders/${token}/feedback`, {
        auth: false,
        body: { rating, food: food || undefined, service: service || undefined, comment: comment.trim() },
      });
      setReview(r.reviewUrl);
      setSent(true);
      onSent();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  // only ever link to an https address
  const safeReview = review && /^https:\/\//i.test(review) ? review : null;
  if (sent) {
    return (
      <div className="card pad stack" style={{ gap: 6 }}>
        <b>Thanks for your feedback!</b>
        {safeReview && (
          <a className="btn" href={safeReview} target="_blank" rel="noopener noreferrer">Share a review online</a>
        )}
      </div>
    );
  }
  return (
    <form className="card pad stack" onSubmit={send} style={{ gap: 8 }}>
      <b>How was your visit?</b>
      <Stars label="Overall" value={rating} onChange={setRating} />
      {rating > 0 && (
        <>
          <Stars label="Food" value={food} onChange={setFood} />
          <Stars label="Service" value={service} onChange={setService} />
          <textarea className="input" aria-label="Anything to add?" placeholder="Anything to add?" rows={3} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
        </>
      )}
      {error && <div className="error" role="alert">{error}</div>}
      <div className="row"><button className="btn primary" disabled={rating === 0}>Send feedback</button></div>
    </form>
  );
}

/** Points on an unchecked number wait until the guest proves it's their phone with a text code. */
export function VerifyPhone({ token, onDone }: { token: string; onDone: () => void }) {
  const [sent, setSent] = useState<{ devCode?: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go(fn: () => Promise<void>) {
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
  const send = () => go(async () => setSent(await api<{ devCode?: string }>(`/api/public/orders/${token}/loyalty/code`, { body: {}, auth: false, ok: "Code sent to your phone" })));
  const check = (e: FormEvent) => {
    e.preventDefault();
    void go(async () => {
      await api(`/api/public/orders/${token}/loyalty/verify`, { body: { code }, auth: false, ok: "Number checked. Your points are saved." });
      onDone();
    });
  };
  return (
    <div className="card stack" style={{ gap: 8 }}>
      <strong>Keep your points</strong>
      <span className="small muted">Check your phone number once with a text code, and your points are yours to use on your next visit.</span>
      {!sent ? (
        <button className="btn" disabled={busy} onClick={() => void send()}>Text me a code</button>
      ) : (
        <form className="row" onSubmit={check}>
          <input className="input" aria-label="Code from your phone" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} style={{ maxWidth: 120 }} />
          <button className="btn" disabled={busy || code.length !== 6}>Check</button>
        </form>
      )}
      {sent?.devCode && <span className="small muted">Test server: the code is {sent.devCode}</span>}
      {error && <div className="error" role="alert">{error}</div>}
    </div>
  );
}
