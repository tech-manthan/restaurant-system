import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { isModuleKey, type ModuleKey } from "@parosa/shared";

/**
 * Self-host licence keys: `<base64url(JSON payload)>.<base64url(Ed25519 signature)>`.
 * We sign keys with a private key that never leaves us; the server only holds the public key.
 */
export interface LicencePayload {
  /** Set on licences that check in with the Parosa licence server. */
  id?: string;
  /** The install must check in with the licence server and hold a current lease. */
  online?: boolean;
  /** Servers that may run this licence at once (online licences). Default 1. */
  maxInstances?: number;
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
  /** When this install last checked in, and how long its lease lasts. */
  leaseExpiresAt?: string;
}

/**
 * A lease: the licence server's signed word that one install may run one licence until
 * `expiresAt`. It carries the terms the server decided (restaurants, modules), so the server,
 * not the install, has the last say; and a revoked licence stops when its lease runs out.
 */
export interface LeasePayload {
  kind: "lease";
  licenceId: string;
  instanceId: string;
  licensee: string;
  maxTenants: number;
  modules?: ModuleKey[];
  issuedAt: string;
  expiresAt: string;
}

/** How long a lease lasts, which is how long an install can stay offline from the licence server. */
export const LEASE_DAYS = 7;

export function generateLicenceKeyPair(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
  };
}

function signPayload(payload: object, privateKeyB64: string): string {
  const key = createPrivateKey({ key: Buffer.from(privateKeyB64, "base64"), format: "der", type: "pkcs8" });
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(null, Buffer.from(body), key).toString("base64url")}`;
}

function readSigned<T>(token: string, publicKeyB64: string): T | null {
  const [body, sig] = token.trim().split(".");
  if (!body || !sig) return null;
  try {
    const key = createPublicKey({ key: Buffer.from(publicKeyB64, "base64"), format: "der", type: "spki" });
    if (!verify(null, Buffer.from(body), key, Buffer.from(sig, "base64url"))) return null;
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

export function publicKeyFromPrivate(privateKeyB64: string): string {
  const priv = createPrivateKey({ key: Buffer.from(privateKeyB64, "base64"), format: "der", type: "pkcs8" });
  return createPublicKey(priv).export({ type: "spki", format: "der" }).toString("base64");
}

export function issueLease(payload: Omit<LeasePayload, "kind">, privateKeyB64: string): string {
  return signPayload({ kind: "lease", ...payload }, privateKeyB64);
}

export function readLease(lease: string, publicKeyB64: string): LeasePayload | null {
  const p = readSigned<LeasePayload>(lease, publicKeyB64);
  return p && p.kind === "lease" ? p : null;
}

/**
 * The licence as this install may use it now: an online licence counts only with a current
 * lease for this very install, and the lease's terms replace the key's.
 */
export function effectiveLicence(base: LicenceState, lease: string | undefined, publicKeyB64: string | undefined, instanceId: string | undefined, now = new Date()): LicenceState {
  if (!base.valid || !base.payload?.online) return base;
  const p = base.payload;
  const need = (reason: string): LicenceState => ({ valid: false, reason, payload: p });
  if (!lease || !publicKeyB64 || !instanceId) return need("This licence needs to check in with the Parosa licence server");
  const l = readLease(lease, publicKeyB64);
  if (!l || l.licenceId !== p.id || l.instanceId !== instanceId) return need("This install's licence check-in isn't valid. It will try again.");
  if (new Date(l.expiresAt) < now) return need("This install hasn't reached the Parosa licence server for too long");
  return {
    valid: true,
    payload: { ...p, licensee: l.licensee, maxTenants: Math.min(p.maxTenants, l.maxTenants), modules: l.modules ? l.modules.filter(isModuleKey) : p.modules },
    leaseExpiresAt: l.expiresAt,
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
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as LicencePayload & { kind?: string };
    // a lease is signed with the same key but is not a licence
    if (payload.kind !== undefined) return { valid: false, reason: "Licence key could not be read" };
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
