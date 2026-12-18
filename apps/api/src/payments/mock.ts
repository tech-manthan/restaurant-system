import { randomBytes } from "node:crypto";
import { hmacHex, safeEqualHex } from "./razorpay";
import type { CheckoutParams, CreatePaymentOrder, PaymentProvider, VerifyPayment } from "./types";

/**
 * Simulated gateway for local testing and demos (PAYMENTS_MODE=mock).
 * It signs exactly like Razorpay, so the verify path is the same code.
 */
export class MockProvider implements PaymentProvider {
  readonly name = "mock" as const;
  constructor(private secret: string) {}

  async createOrder(input: CreatePaymentOrder): Promise<CheckoutParams> {
    return {
      provider: "mock",
      keyId: "mock_key",
      providerOrderId: "mock_order_" + randomBytes(8).toString("hex"),
      amountPaise: input.amountPaise,
      currency: "INR",
    };
  }

  /** What a successful checkout would hand back to the browser. */
  complete(providerOrderId: string): VerifyPayment {
    const paymentId = "mock_pay_" + randomBytes(8).toString("hex");
    return { providerOrderId, paymentId, signature: hmacHex(this.secret, `${providerOrderId}|${paymentId}`) };
  }

  verifyPayment(v: VerifyPayment): boolean {
    return safeEqualHex(hmacHex(this.secret, `${v.providerOrderId}|${v.paymentId}`), v.signature);
  }

  verifyWebhook(rawBody: string, signature: string): boolean {
    return safeEqualHex(hmacHex(this.secret, rawBody), signature);
  }
}
