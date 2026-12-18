import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { isModuleKey, type ModuleKey } from "@parosa/shared";

/**
 * Self-host licence keys: `<base64url(JSON payload)>.<base64url(Ed25519 signature)>`.
 * We sign keys with a private key that never leaves us; the server only holds the public key.
 */
export interface LicencePayload {
  licensee: string;
  /** Restaurants this install may run. */
  maxTenants: number;
  /** Modules this licence unlocks; omit for all built modules. */
  modules?: ModuleKey[];
  /** ISO date; omit for perpetual. */
  expiresAt?: string;
  issuedAt: string;
}

export interface LicenceState {
  valid: boolean;
  reason?: string;
  payload?: LicencePayload;
}

export function generateLicenceKeyPair(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
  };
}

export function issueLicence(payload: LicencePayload, privateKeyB64: string): string {
  const key = createPrivateKey({ key: Buffer.from(privateKeyB64, "base64"), format: "der", type: "pkcs8" });
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = sign(null, Buffer.from(body), key).toString("base64url");
  return `${body}.${sig}`;
}

export function checkLicence(licence: string | undefined, publicKeyB64: string | undefined, now = new Date()): LicenceState {
  if (!licence) return { valid: false, reason: "No licence key set" };
  if (!publicKeyB64) return { valid: false, reason: "No licence public key configured" };
  const [body, sig] = licence.trim().split(".");
  if (!body || !sig) return { valid: false, reason: "Licence key is malformed" };
  try {
    const key = createPublicKey({ key: Buffer.from(publicKeyB64, "base64"), format: "der", type: "spki" });
    if (!verify(null, Buffer.from(body), key, Buffer.from(sig, "base64url"))) return { valid: false, reason: "Licence signature is invalid" };
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as LicencePayload;
    if (payload.expiresAt && new Date(payload.expiresAt) < now) return { valid: false, reason: "Licence has expired", payload };
    if (payload.modules) payload.modules = payload.modules.filter(isModuleKey);
    return { valid: true, payload };
  } catch {
    return { valid: false, reason: "Licence key could not be read" };
  }
}

/** Modules a self-host install may use without a valid licence (a free core). */
export const UNLICENSED_MODULES: ModuleKey[] = ["qr_ordering", "pos", "kds"];

/**
 * The key licences are checked against. A key baked into the image at build time
 * (licence-public-key.txt next to the server) wins over LICENSE_PUBLIC_KEY, so whoever runs a
 * self-host server can't swap in a key of their own just by changing an environment variable.
 */
export function licencePublicKey(envKey: string | undefined, bakedFile = process.env.PAROSA_LICENCE_KEY_FILE ?? "licence-public-key.txt"): string | undefined {
  try {
    const baked = readFileSync(bakedFile, "utf8").trim();
    if (baked) return baked;
  } catch {
    /* no baked key: a development or source build */
  }
  return envKey;
}
