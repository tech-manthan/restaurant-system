import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().int().default(8080),
  HOST: z.string().default("0.0.0.0"),
  DATABASE_URL: z.string().default("postgres://postgres@localhost:5432/restaurant"),
  /** Signs logins and encrypts stored payment keys. Must be long and random in production. */
  APP_SECRET: z.string().min(16).default("dev-only-secret-change-me-please"),
  /** Public URL guests reach, used in QR codes. */
  PUBLIC_URL: z.string().default("http://localhost:5173"),
  /** saas = our hosted multi-restaurant cloud; selfhost = a restaurant's own server. */
  DEPLOY_MODE: z.enum(["saas", "selfhost"]).default("saas"),
  /** Self-host only: signed licence key. */
  LICENSE_KEY: z.string().optional(),
  /** Base64 (SPKI DER) Ed25519 public key that licence keys are checked against. */
  LICENSE_PUBLIC_KEY: z.string().optional(),
  /** Self-host: the Parosa licence server that online licences check in with. */
  LICENSE_SERVER_URL: z.string().url().optional(),
  /** Licence server only (the server Parosa runs to sell licences): base64 PKCS8 Ed25519 private key. */
  LICENSING_PRIVATE_KEY: z.string().optional(),
  /** Allow new restaurants to sign up. */
  ALLOW_SIGNUP: z.string().default("true").transform((v) => v === "true"),
  /** mock = simulated payments for local testing; razorpay = real Razorpay API (use test keys). */
  PAYMENTS_MODE: z.enum(["mock", "razorpay"]).default("mock"),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  RAZORPAY_API_BASE: z.string().default("https://api.razorpay.com/v1"),
  /** WhatsApp bills sent by the server (tenant setting "cloud"). mock = record only, never send. */
  WHATSAPP_MODE: z.enum(["mock", "cloud"]).default("mock"),
  WHATSAPP_CLOUD_TOKEN: z.string().optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  /** Approved message template with one body parameter: the bill message. */
  WHATSAPP_TEMPLATE: z.string().default("parosa_bill"),
  WHATSAPP_API_BASE: z.string().default("https://graph.facebook.com/v21.0"),
  /**
   * One-time codes that check a loyalty guest's phone. mock = nothing is sent (development only:
   * the code comes back in the reply); whatsapp = the WhatsApp Cloud settings above; http = POST
   * { to, text } with a bearer token to an SMS gateway of your choice.
   */
  OTP_MODE: z.enum(["mock", "whatsapp", "http"]).default("mock"),
  OTP_HTTP_URL: z.string().url().optional(),
  OTP_HTTP_TOKEN: z.string().optional(),
  OTP_WHATSAPP_TEMPLATE: z.string().default("parosa_code"),
  /** Swiggy/Zomato partner calls. mock = record only; live needs the platform's approved partner API. */
  DELIVERY_MODE: z.enum(["mock", "live"]).default("mock"),
  SWIGGY_API_BASE: z.string().url().optional(),
  ZOMATO_API_BASE: z.string().url().optional(),
  /** Print from the server to network printers on the local network. On by default for self-host only. */
  LAN_PRINTING: z.enum(["true", "false"]).optional(),
  /** Origins of the Parosa phone and desktop apps, allowed to call the API from another origin. */
  APP_ORIGINS: z.string().default("capacitor://localhost,https://localhost,app://parosa"),
  /**
   * Which proxies may tell us a visitor's real address (X-Forwarded-For). false = none: use the
   * connection's own address. Behind a load balancer, give its hop count ("1") or its addresses
   * ("10.0.0.0/8,loopback"). Trusting everyone would let any visitor pick a fake address and slip
   * past every rate limit.
   */
  TRUST_PROXY: z.string().default("false"),
  /** Folder with the built web app to serve (production). */
  WEB_DIST: z.string().optional(),
  LOG_LEVEL: z.string().default("info"),
});

export type Config = z.infer<typeof envSchema>;

/** Secrets that appear in our own docs and examples: anyone could sign logins with them. */
const KNOWN_SECRETS = new Set(["replace-with-a-long-random-secret", "test-secret-0123456789", "changeme", "change-me", "secret"]);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const cfg = envSchema.parse(env);
  trustProxySetting(cfg.TRUST_PROXY);
  if (cfg.NODE_ENV === "production") {
    if (cfg.APP_SECRET.startsWith("dev-only") || KNOWN_SECRETS.has(cfg.APP_SECRET) || cfg.APP_SECRET.length < 32) {
      throw new Error("Set APP_SECRET to a long random value (32 characters or more) in production, for example: openssl rand -base64 48");
    }
    // simulated payments mark bills paid with no money: never by accident on a live server
    if (cfg.PAYMENTS_MODE === "mock" && env.ALLOW_MOCK_PAYMENTS !== "true") {
      throw new Error("PAYMENTS_MODE=mock lets anyone mark a bill paid. Use PAYMENTS_MODE=razorpay in production, or set ALLOW_MOCK_PAYMENTS=true for a demo server.");
    }
  }
  return cfg;
}

/** TRUST_PROXY as Fastify takes it. "true" (trust anyone) is refused. */
export function trustProxySetting(v: string): boolean | string[] | ((addr: string, hop: number) => boolean) {
  const s = v.trim();
  if (s === "" || s === "false") return false;
  if (s === "true") throw new Error("TRUST_PROXY=true lets anyone fake their address. Give the proxy's hop count, like 1, or its addresses.");
  if (/^\d{1,2}$/.test(s)) {
    const hops = Number(s);
    return (_addr: string, hop: number) => hop < hops;
  }
  return s.split(",").map((x) => x.trim()).filter(Boolean);
}
