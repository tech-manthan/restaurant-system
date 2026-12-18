export interface CreatePaymentOrder {
  amountPaise: number;
  receipt: string;
  notes?: Record<string, string>;
}

export interface CheckoutParams {
  provider: "razorpay" | "mock";
  /** Public key id the browser checkout needs (never the secret). */
  keyId: string;
  providerOrderId: string;
  amountPaise: number;
  currency: "INR";
}

export interface VerifyPayment {
  providerOrderId: string;
  paymentId: string;
  signature: string;
}

export interface PaymentProvider {
  readonly name: "razorpay" | "mock";
  createOrder(input: CreatePaymentOrder): Promise<CheckoutParams>;
  verifyPayment(input: VerifyPayment): boolean;
  verifyWebhook(rawBody: string, signature: string): boolean;
}
