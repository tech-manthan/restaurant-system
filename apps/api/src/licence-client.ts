import { randomBytes } from "node:crypto";
import type { Config } from "./config";
import type { Db } from "./db";
import { checkLicence, effectiveLicence, licencePublicKey, readLease, type LicenceState } from "./licence";

/** How often a self-host install checks in with the licence server. */
export const CHECKIN_HOURS = 6;

async function meta(db: Db, key: string): Promise<string | undefined> {
  const r = await db.query<{ value: string }>("SELECT value FROM install_meta WHERE key=$1", [key]);
  return r.rows[0]?.value;
}

async function setMeta(db: Db, key: string, value: string) {
  await db.query("INSERT INTO install_meta (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [key, value]);
}

/** This install's own random id, made once and kept in its database. */
export async function instanceId(db: Db): Promise<string> {
  const have = await meta(db, "instance_id");
  if (have) return have;
  const id = randomBytes(16).toString("hex");
  await db.query("INSERT INTO install_meta (key, value) VALUES ('instance_id', $1) ON CONFLICT (key) DO NOTHING", [id]);
  return (await meta(db, "instance_id"))!;
}

export interface CheckinResult {
  ok: boolean;
  error?: string;
}

/**
 * Ask the licence server for a fresh lease. On failure the last lease is kept, so a short
 * outage (of the internet or of our server) doesn't stop a restaurant mid-service.
 */
export async function checkIn(cfg: Config, db: Db, fetchFn: typeof fetch = fetch): Promise<CheckinResult> {
  const pub = licencePublicKey(cfg.LICENSE_PUBLIC_KEY);
  const base = checkLicence(cfg.LICENSE_KEY, pub);
  if (!base.valid || !base.payload?.online) return { ok: true };
  if (!cfg.LICENSE_SERVER_URL) return { ok: false, error: "LICENSE_SERVER_URL isn't set" };
  const id = await instanceId(db);
  const tenants = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM tenants");
  try {
    const r = await fetchFn(new URL("/api/licensing/checkin", cfg.LICENSE_SERVER_URL), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ licence: cfg.LICENSE_KEY, instanceId: id, tenantCount: tenants.rows[0]!.n }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await r.json().catch(() => ({}))) as { lease?: string; message?: string };
    if (!r.ok || !body.lease) {
      // the server said no on purpose (withdrawn, used elsewhere): stop now, don't wait out the lease
      if (r.status === 403) await db.query("DELETE FROM install_meta WHERE key='lease'");
      return { ok: false, error: body.message ?? `The licence server said ${r.status}` };
    }
    if (!pub || !readLease(body.lease, pub)) return { ok: false, error: "The licence server's reply isn't signed by Parosa" };
    await setMeta(db, "lease", body.lease);
    return { ok: true };
  } catch {
    return { ok: false, error: "Couldn't reach the licence server" };
  }
}

/** The licence this install may use right now, from the key and the stored lease. */
export async function currentLicence(cfg: Config, db: Db, now = new Date()): Promise<LicenceState> {
  if (cfg.DEPLOY_MODE !== "selfhost") return { valid: true };
  const pub = licencePublicKey(cfg.LICENSE_PUBLIC_KEY);
  const base = checkLicence(cfg.LICENSE_KEY, pub, now);
  if (!base.valid || !base.payload?.online) return base;
  return effectiveLicence(base, await meta(db, "lease"), pub, await instanceId(db), now);
}
