import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Feedback, GuestCoupon, VerifyPhone } from "./Extras";
import { api } from "../lib/api";
import { openLive } from "../lib/live";
import { toast } from "../lib/toast";
import { clock, inr } from "../lib/format";
import { Loading, Modal, Veg, useAsync } from "../components/ui";
import { cancel, mockComplete, openRazorpay, startPayment, type Checkout } from "./pay";
import { useBrand, type GuestOrderView, type PublicRestaurant } from "./types";

interface GuestSplit { id: string; label: string; amountPaise: number; status: "open" | "pending" | "paid"; items: { name: string; qty: number }[] }

const STEPS = ["placed", "preparing", "ready", "served"];
const HEADLINE: Record<string, string> = {
  placed: "Order received",
  accepted: "The kitchen has your order",
  preparing: "Your food is being prepared",
  ready: "Your order is ready",
  served: "Enjoy your meal",
  completed: "All done. Thank you!",
  cancelled: "This order was cancelled",
};

export function GuestOrder() {
  const { token = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const res = useAsync(() => api<{ order: GuestOrderView; restaurant: PublicRestaurant; splits?: GuestSplit[]; feedback?: { given: boolean; reviewUrl: string | null } | null; pointsEarned?: number | null; phoneToVerify?: boolean; couponsOn?: boolean }>(`/api/public/orders/${token}`, { auth: false }), [token]);
  const [paying, setPaying] = useState(false);
  const [mock, setMock] = useState<Checkout | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      openLive({
        wsPath: `/api/public/orders/${token}/ws`,
        ssePath: `/api/public/orders/${token}/stream`,
        onEvent: (e) => {
          void res.reload();
          if (e.type === "order.paid") toast.success("Payment received. Thank you!");
          else if (e.status === "ready") toast.success(HEADLINE.ready!, { sound: true });
          else if (e.status === "cancelled") toast.warning(HEADLINE.cancelled!);
          else if (e.status && HEADLINE[e.status] && e.status !== "placed") toast.info(HEADLINE[e.status]!);
        },
      }),
    [token], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const o = res.data?.order;
  const r = res.data?.restaurant;
  useBrand(r?.branding.primaryColor);
  const online = Boolean(r?.modules.includes("online_payments"));
  const canPay = online && o && o.paymentStatus !== "paid" && o.status !== "cancelled";

  const splits = res.data?.splits ?? [];
  async function pay(splitId?: string) {
    setPaying(true);
    setError(null);
    try {
      const c = await startPayment(token, splitId);
      if (c.provider === "mock") {
        setMock(c);
        return;
      }
      await openRazorpay(token, c);
      await res.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPaying(false);
    }
  }

  // came here straight from a prepay checkout
  useEffect(() => {
    if (params.get("pay") === "1" && canPay && !paying) {
      setParams({}, { replace: true });
      void pay();
    }
  }, [canPay]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!o || !r) return <div className="guest"><Loading error={res.error} /></div>;
  const name = r.branding.displayName || r.name;
  const stepIdx = Math.max(0, STEPS.indexOf(o.status === "accepted" ? "placed" : o.status === "completed" ? "served" : o.status));
  const waitingForPay = o.paymentStatus !== "paid" && r.ordering.requirePrepay && online && o.status === "placed";

  return (
    <div className="guest">
      <header className="g-hero">
        <div className="small muted">{name}</div>
        <div className="name">Order #{o.number}</div>
        <div className="small muted">{o.table ? `Table ${o.table}` : "Takeaway"} · placed {clock(o.createdAt)}</div>
      </header>
      <div className="pad stack">
        <div aria-live="polite">
          <h1>{waitingForPay ? "Waiting for payment" : HEADLINE[o.status] ?? o.status}</h1>
          {o.status !== "cancelled" && (
            <div className="steps" aria-hidden="true">
              {STEPS.map((s, i) => <div key={s} className={i <= stepIdx ? "on" : ""} />)}
            </div>
          )}
          {waitingForPay && <p className="muted" style={{ margin: 0 }}>The kitchen starts on your order once it's paid.</p>}
          {o.status === "ready" && o.orderType === "takeaway" && <p style={{ margin: 0 }}>Please collect it at the counter.</p>}
        </div>

        <div className="card pad stack" style={{ gap: 8 }}>
          {o.items.map((i, idx) => (
            <div key={idx} className="row between" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}>
              <div className="grow">
                <div className="row" style={{ gap: 6 }}><Veg veg={i.isVeg} />{i.qty} × {i.name}</div>
                {i.addons.length > 0 && <div className="small muted">+ {i.addons.join(", ")}</div>}
              </div>
              <span className="num">{inr(i.totalPaise)}</span>
            </div>
          ))}
          <div className="stack small" style={{ gap: 2, borderTop: "1px solid var(--border)", paddingTop: 8 }}>
            {(o.discountPaise ?? 0) > 0 && <div className="row between"><span className="muted">You saved</span><span className="num">{inr(o.discountPaise ?? 0)}</span></div>}
            {o.taxPaise > 0 && <div className="row between"><span className="muted">GST</span><span className="num">{inr(o.taxPaise)}</span></div>}
            {o.roundOffPaise !== 0 && <div className="row between"><span className="muted">Round off</span><span className="num">{inr(o.roundOffPaise)}</span></div>}
            <div className="row between" style={{ fontSize: 17 }}><b>Total</b><b className="num">{inr(o.totalPaise)}</b></div>
          </div>
        </div>

        {o.paymentStatus === "paid" ? (
          <div className="success">Paid{o.paymentMethod ? ` by ${o.paymentMethod === "online" ? "UPI / card" : o.paymentMethod.toUpperCase()}` : ""}. Thank you!</div>
        ) : o.status === "cancelled" ? null : (
          <div className="stack">
            {error && <div className="error" role="alert">{error}</div>}
            {canPay && splits.length > 0 && (
              <div className="card pad stack" style={{ gap: 8 }}>
                <b>The bill is split {splits.length} ways</b>
                {splits.map((sp) => (
                  <div key={sp.id} className="row between">
                    <div>
                      <div>{sp.label} · <span className="num">{inr(sp.amountPaise)}</span></div>
                      {sp.items.length > 0 && <div className="small muted">{sp.items.map((i) => `${i.qty} × ${i.name}`).join(", ")}</div>}
                    </div>
                    {sp.status === "paid" ? <span className="badge paid">Paid</span> : sp.status === "pending" ? <span className="badge">Paying…</span> : (
                      <button className="btn primary sm" disabled={paying} onClick={() => pay(sp.id)}>Pay my part</button>
                    )}
                  </div>
                ))}
              </div>
            )}
            {canPay && splits.length === 0 && <button className="btn primary lg" disabled={paying} onClick={() => pay()}>{paying ? "Opening payment…" : `Pay ${inr(o.totalPaise)} by UPI or card`}</button>}
            {!waitingForPay && r.ordering.allowPayLater && <div className="small muted" style={{ textAlign: "center" }}>{canPay ? "Or pay at the counter." : "Please pay at the counter."}</div>}
          </div>
        )}
        {res.data?.couponsOn && o.paymentStatus === "unpaid" && !(o.discountPaise ?? 0) && o.status !== "cancelled" && splits.length === 0 && (
          <GuestCoupon token={token} onApplied={() => void res.reload()} />
        )}
        {(res.data?.pointsEarned ?? 0) > 0 && <div className="notice">You earned {res.data!.pointsEarned} points on this visit.</div>}
        {(res.data?.pointsEarned ?? 0) > 0 && res.data?.phoneToVerify && <VerifyPhone token={token} onDone={() => void res.reload()} />}
        {res.data?.feedback && o.status !== "cancelled" && (o.paymentStatus === "paid" || ["served", "completed"].includes(o.status)) && (
          <Feedback token={token} state={res.data.feedback} onSent={() => void res.reload()} />
        )}
        {o.hasInvoice && <Link className="btn" to={`/o/${token}/invoice`}>View bill</Link>}
        <Link className="small" to={`/r/${r.slug}`} style={{ textAlign: "center" }}>Back to the menu</Link>
      </div>

      {mock && (
        <Modal title="Test payment" onClose={() => { void cancel(token, mock.providerOrderId); setMock(null); void res.reload(); }}>
          <div className="stack">
            <div className="notice">This server is in payment test mode. No money moves. With Razorpay switched on, guests see Razorpay's UPI and card checkout here.</div>
            <div className="row between"><span>{mock.restaurantName} · Order #{mock.orderNumber}</span><b>{inr(mock.amountPaise)}</b></div>
            <div className="row">
              <button className="btn primary" onClick={async () => { try { await mockComplete(token, mock.providerOrderId); } catch (e) { setError((e as Error).message); } setMock(null); void res.reload(); }}>Pay (test)</button>
              <button className="btn" onClick={() => { void cancel(token, mock.providerOrderId); setMock(null); void res.reload(); }}>Cancel</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
