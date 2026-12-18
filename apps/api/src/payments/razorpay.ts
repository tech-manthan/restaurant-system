import { createHmac, timingSafeEqual } from "node:crypto";
import type { CheckoutParams, CreatePaymentOrder, PaymentProvider, VerifyPayment } from "./types";

export function hmacHex(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

export function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export interface RazorpayKeys {
  keyId: string;
  keySecret: string;
  webhookSecret?: string;
}

type FetchFn = typeof fetch;

/**
 * Razorpay Orders API + Standard Checkout signature checks.
 * Docs: create order (POST /v1/orders), then verify
 * HMAC_SHA256(order_id + "|" + payment_id, key_secret) == razorpay_signature.
 * Use test-mode keys (rzp_test_...) until the restaurant goes live.
 */
export class RazorpayProvider implements PaymentProvider {
  readonly name = "razorpay" as const;
  constructor(private keys: RazorpayKeys, private apiBase = "https://api.razorpay.com/v1", private fetchFn: FetchFn = fetch) {}

  async createOrder(input: CreatePaymentOrder): Promise<CheckoutParams> {
    const auth = Buffer.from(`${this.keys.keyId}:${this.keys.keySecret}`).toString("base64");
    const res = await this.fetchFn(`${this.apiBase}/orders`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Basic ${auth}` },
      body: JSON.stringify({ amount: input.amountPaise, currency: "INR", receipt: input.receipt.slice(0, 40), notes: input.notes ?? {} }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Razorpay order failed (${res.status}): ${text.slice(0, 200)}`);
    }
    const body = (await res.json()) as { id: string; amount: number };
    return { provider: "razorpay", keyId: this.keys.keyId, providerOrderId: body.id, amountPaise: body.amount, currency: "INR" };
  }

  verifyPayment(v: VerifyPayment): boolean {
    return safeEqualHex(hmacHex(this.keys.keySecret, `${v.providerOrderId}|${v.paymentId}`), v.signature);
  }

  verifyWebhook(rawBody: string, signature: string): boolean {
    if (!this.keys.webhookSecret) return false;
    return safeEqualHex(hmacHex(this.keys.webhookSecret, rawBody), signature);
  }
}
