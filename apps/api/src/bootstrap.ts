import { loadConfig, type Config } from "./config";
import type { AppContext } from "./context";
import { createPool } from "./db";
import { EventBus } from "./events";
import { checkLicence, licencePublicKey } from "./licence";
import { CHECKIN_HOURS, checkIn, currentLicence } from "./licence-client";
import { makeProviderFactory } from "./payments";

export async function createContext(cfg: Config = loadConfig()): Promise<AppContext> {
  const db = createPool(cfg.DATABASE_URL);
  const bus = new EventBus(cfg.DATABASE_URL);
  await bus.start();
  // until the database is migrated, the key alone; startLicence() takes over after that
  const licence = cfg.DEPLOY_MODE === "selfhost" ? checkLicence(cfg.LICENSE_KEY, licencePublicKey(cfg.LICENSE_PUBLIC_KEY)) : { valid: true };
  return { cfg, db, bus, licence, payments: makeProviderFactory(cfg) };
}

/**
 * Self-host: check in with the licence server now and every few hours, and re-read the
 * licence every hour, so an expired or withdrawn licence stops counting while the server runs.
 */
export async function startLicence(ctx: AppContext, log: (msg: string) => void = console.warn): Promise<void> {
  if (ctx.cfg.DEPLOY_MODE !== "selfhost") return;
  const refresh = async () => {
    const next = await currentLicence(ctx.cfg, ctx.db);
    Object.assign(ctx.licence, { valid: false, reason: undefined, payload: undefined, leaseExpiresAt: undefined }, next);
  };
  const call = async () => {
    const r = await checkIn(ctx.cfg, ctx.db);
    if (!r.ok) log(`Licence check-in: ${r.error}`);
    await refresh();
  };
  await call();
  setInterval(() => void refresh().catch(() => undefined), 3600_000).unref();
  setInterval(() => void call().catch(() => undefined), CHECKIN_HOURS * 3600_000).unref();
}
