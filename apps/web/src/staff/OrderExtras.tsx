import { useState, type FormEvent } from "react";
import { api } from "../lib/api";
import { inr } from "../lib/format";
import type { Order } from "../lib/types";
import { useSession } from "../session";
import { useAsync } from "../components/ui";
import { openDrawer, printTicket } from "../lib/printing";

/** Coupon and points on an unpaid bill. */
export function Discounts({ order, onChanged }: { order: Order; onChanged: (o: Order) => void }) {
  const { has, can } = useSession();
  const [code, setCode] = useState("");
  const [points, setPoints] = useState("");
  const [otp, setOtp] = useState("");
  const [codeSent, setCodeSent] = useState<{ devCode?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loyaltyOn = has("loyalty") && Boolean(order.customer_phone);
  const guest = useAsync(
    () => (loyaltyOn ? api<{ customer: { points: number; pendingPoints: number; verified: boolean; maxRedeemable: number } | null; pointValuePaise: number; minRedeemPoints: number }>(`/api/orders/${order.id}/customer`) : Promise.resolve(null)),
    [order.id, loyaltyOn, order.total_paise],
  );
  const open = order.payment_status === "unpaid" && !["completed", "cancelled"].includes(order.status);
  if (!open || (!has("coupons") && !loyaltyOn)) return null;

  async function run(fn: () => Promise<Order>) {
    setBusy(true);
    setError(null);
    try {
      onChanged(await fn());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const applyCode = (e: FormEvent) => {
    e.preventDefault();
    if (code.trim()) void run(() => api<Order>(`/api/orders/${order.id}/coupon`, { body: { code: code.trim() }, ok: "Coupon applied" })).then(() => setCode(""));
  };
  const redeem = (e: FormEvent) => {
    e.preventDefault();
    const n = Number(points);
    if (Number.isInteger(n) && n > 0 && otp.length === 6)
      void run(() => api<Order>(`/api/orders/${order.id}/loyalty`, { body: { points: n, code: otp }, ok: `${n} points used` })).then(() => {
        setPoints("");
        setOtp("");
        setCodeSent(null);
      });
  };
  async function sendCode() {
    setBusy(true);
    setError(null);
    try {
      setCodeSent(await api<{ sent: boolean; devCode?: string }>(`/api/orders/${order.id}/loyalty/code`, { body: {}, ok: "Code sent to the guest's phone" }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const g = guest.data;

  return (
    <div className="stack" style={{ gap: 8 }}>
      <span className="label">Discounts</span>
      {has("coupons") &&
        (order.coupon_id ? (
          <div className="row between">
            <span className="small">Coupon applied</span>
            <button className="btn sm" disabled={busy} onClick={() => run(() => api<Order>(`/api/orders/${order.id}/coupon`, { method: "DELETE", ok: "Coupon removed" }))}>Remove coupon</button>
          </div>
        ) : (
          <form className="row" onSubmit={applyCode}>
            <input className="input" aria-label="Coupon code" placeholder="Coupon code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={24} style={{ maxWidth: 180 }} />
            <button className="btn sm" disabled={busy || !code.trim()}>Apply</button>
          </form>
        ))}
      {loyaltyOn && g && can("manager", "cashier") &&
        ((order.loyalty_points_used ?? 0) > 0 ? (
          <div className="row between">
            <span className="small">{order.loyalty_points_used} points used ({inr((order.loyalty_points_used ?? 0) * g.pointValuePaise)} off)</span>
            <button className="btn sm" disabled={busy} onClick={() => run(() => api<Order>(`/api/orders/${order.id}/loyalty`, { method: "DELETE", ok: "Points given back" }))}>Give points back</button>
          </div>
        ) : g.customer && g.customer.maxRedeemable >= g.minRedeemPoints ? (
          <div className="stack" style={{ gap: 6 }}>
            <span className="small">
              {g.customer.points + g.customer.pendingPoints} points. Up to {g.customer.maxRedeemable} can be used.
              {!g.customer.verified && " The guest's number gets checked with the code."}
            </span>
            {!codeSent ? (
              <button type="button" className="btn sm" disabled={busy} onClick={() => void sendCode()}>Text the guest a code</button>
            ) : (
              <form className="row" onSubmit={redeem}>
                <input className="input" aria-label="Code from the guest's phone" placeholder="Code" inputMode="numeric" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))} style={{ maxWidth: 90 }} />
                <input className="input" aria-label="Points to use" placeholder="Points" inputMode="numeric" value={points} onChange={(e) => setPoints(e.target.value.replace(/\D/g, ""))} style={{ maxWidth: 90 }} />
                <button className="btn sm" disabled={busy || !points || otp.length !== 6}>Use points</button>
                <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void sendCode()}>Send again</button>
              </form>
            )}
            {codeSent?.devCode && <span className="small muted">Test server: the code is {codeSent.devCode}</span>}
          </div>
        ) : (
          <span className="small muted">{g.customer ? `${g.customer.points + g.customer.pendingPoints} points so far` : "New guest: points are added once the bill is paid"}</span>
        ))}
      {error && <div className="error" role="alert">{error}</div>}
    </div>
  );
}

/** Send the bill to the guest on WhatsApp. */
export function WhatsAppBill({ order }: { order: Order }) {
  const [phone, setPhone] = useState(order.customer_phone ?? "");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    // open the tab first so the browser doesn't block it as a pop-up
    const tab = window.open("about:blank", "_blank");
    try {
      const r = await api<{ mode: "link"; url: string } | { mode: "cloud"; sent: boolean }>(`/api/orders/${order.id}/whatsapp`, { body: { phone } });
      if (r.mode === "link") {
        if (tab) {
          tab.opener = null;
          tab.location.href = r.url;
        } else window.location.href = r.url;
        setMsg({ ok: true, text: "WhatsApp is open with the bill ready to send." });
      } else {
        tab?.close();
        setMsg({ ok: true, text: "The bill was sent on WhatsApp." });
      }
    } catch (err) {
      tab?.close();
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="stack" style={{ gap: 6 }} onSubmit={send}>
      <span className="label">Bill on WhatsApp</span>
      <div className="row">
        <input className="input" aria-label="Guest's WhatsApp number" placeholder="Guest's WhatsApp number" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} style={{ maxWidth: 200 }} />
        <button className="btn sm" disabled={busy || phone.replace(/\D/g, "").length < 10}>Send bill</button>
      </div>
      {msg && <div className={msg.ok ? "success" : "error"} role={msg.ok ? "status" : "alert"}>{msg.text}</div>}
    </form>
  );
}

/** Print buttons on an order: the bill, the kitchen ticket and the cash drawer. */
export function PrintButtons({ order }: { order: Order }) {
  const { me, can } = useSession();
  const printers = me?.tenant.settings.hardware.printers ?? [];
  const [err, setErr] = useState("");
  const bill = printers.find((p) => p.role === "receipt");
  const kot = printers.filter((p) => p.role === "kitchen");
  const go = async (fn: () => Promise<unknown>) => {
    setErr("");
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  if (!printers.length) return null;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row wrap">
        {bill && can("manager", "cashier", "waiter") && <button className="btn sm" onClick={() => void go(() => printTicket(bill, "receipt", order.id, { ask: true }))}>Print bill</button>}
        {kot.length > 0 && <button className="btn sm" onClick={() => void go(async () => { for (const p of kot) await printTicket(p, "kot", order.id, { ask: true }); })}>Print kitchen ticket</button>}
        {bill?.openDrawer && can("manager", "cashier") && <button className="btn sm" onClick={() => void go(() => openDrawer(bill))}>Open drawer</button>}
      </div>
      {err && <div className="error small" role="alert">{err}</div>}
    </div>
  );
}
