import type { Config } from "../config";
import { decryptSecret } from "../security";
import type { Tenant } from "../tenant";
import { MockProvider } from "./mock";
import { RazorpayProvider, type RazorpayKeys } from "./razorpay";
import type { PaymentProvider } from "./types";

export * from "./types";
export { MockProvider, RazorpayProvider };

export interface StoredRazorpaySecrets {
  keyId: string;
  keySecretEnc: string;
  webhookSecretEnc?: string;
}

export type ProviderFactory = (t: Tenant) => PaymentProvider | null;

/**
 * Pick the gateway for a restaurant: its own Razorpay keys if it saved them,
 * else the platform keys from env, else the mock gateway in mock mode.
 */
export function makeProviderFactory(cfg: Config, fetchFn: typeof fetch = fetch): ProviderFactory {
  const mock = new MockProvider("mock:" + cfg.APP_SECRET);
  return (t) => {
    if (cfg.PAYMENTS_MODE === "mock") return mock;
    let keys: RazorpayKeys | null = null;
    const stored = t.secrets?.razorpay as StoredRazorpaySecrets | undefined;
    if (stored?.keyId && stored.keySecretEnc) {
      keys = {
        keyId: stored.keyId,
        keySecret: decryptSecret(stored.keySecretEnc, cfg.APP_SECRET),
        webhookSecret: stored.webhookSecretEnc ? decryptSecret(stored.webhookSecretEnc, cfg.APP_SECRET) : undefined,
      };
    } else if (cfg.RAZORPAY_KEY_ID && cfg.RAZORPAY_KEY_SECRET) {
      keys = { keyId: cfg.RAZORPAY_KEY_ID, keySecret: cfg.RAZORPAY_KEY_SECRET, webhookSecret: cfg.RAZORPAY_WEBHOOK_SECRET };
    }
    return keys ? new RazorpayProvider(keys, cfg.RAZORPAY_API_BASE, fetchFn) : null;
  };
}
