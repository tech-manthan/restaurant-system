import { api } from "../lib/api";

interface Checkout {
  provider: "razorpay" | "mock";
  keyId: string;
  providerOrderId: string;
  amountPaise: number;
  currency: "INR";
  restaurantName: string;
  orderNumber: number;
  prefill: { name: string; contact: string };
  themeColor: string;
  label?: string;
}

interface RzpResult { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }

declare global {
  interface Window {
    Razorpay?: new (opts: Record<string, unknown>) => { open: () => void; on: (ev: string, cb: (r: unknown) => void) => void };
  }
}

const SCRIPT = "https://checkout.razorpay.com/v1/checkout.js";

function loadRazorpay(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SCRIPT;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Couldn't load the payment window. Check your connection and try again."));
    document.head.appendChild(s);
  });
}

export async function startPayment(token: string, splitId?: string) {
  return api<Checkout>(`/api/public/orders/${token}/pay`, { method: "POST", body: splitId ? { splitId } : {}, auth: false });
}

export async function verify(token: string, r: RzpResult) {
  return api(`/api/public/orders/${token}/pay/verify`, { body: r, auth: false });
}

export async function cancel(token: string, providerOrderId: string) {
  return api(`/api/public/orders/${token}/pay/cancel`, { body: { razorpay_order_id: providerOrderId }, auth: false }).catch(() => undefined);
}

export async function mockComplete(token: string, providerOrderId: string) {
  const r = await api<RzpResult>(`/api/public/orders/${token}/pay/mock-complete`, { body: { razorpay_order_id: providerOrderId }, auth: false });
  return verify(token, r);
}

/** Opens Razorpay Checkout. Resolves "paid", "dismissed" or throws. */
export async function openRazorpay(token: string, c: Checkout): Promise<"paid" | "dismissed"> {
  await loadRazorpay();
  return new Promise((resolve, reject) => {
    const rzp = new window.Razorpay!({
      key: c.keyId,
      amount: c.amountPaise,
      currency: c.currency,
      name: c.restaurantName,
      description: c.label ?? `Order #${c.orderNumber}`,
      order_id: c.providerOrderId,
      prefill: c.prefill,
      theme: { color: c.themeColor },
      handler: (r: RzpResult) => verify(token, r).then(() => resolve("paid"), reject),
      modal: { ondismiss: () => cancel(token, c.providerOrderId).then(() => resolve("dismissed")) },
    });
    rzp.on("payment.failed", () => undefined); // checkout shows the failure and lets the guest retry
    rzp.open();
  });
}

export type { Checkout };
