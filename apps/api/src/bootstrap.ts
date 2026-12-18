import { loadConfig, type Config } from "./config";
import type { AppContext } from "./context";
import { createPool } from "./db";
import { EventBus } from "./events";
import { checkLicence, licencePublicKey } from "./licence";
import { makeProviderFactory } from "./payments";

export async function createContext(cfg: Config = loadConfig()): Promise<AppContext> {
  const db = createPool(cfg.DATABASE_URL);
  const bus = new EventBus(cfg.DATABASE_URL);
  await bus.start();
  const check = () => (cfg.DEPLOY_MODE === "selfhost" ? checkLicence(cfg.LICENSE_KEY, licencePublicKey(cfg.LICENSE_PUBLIC_KEY)) : { valid: true });
  const licence = check();
  // a licence that runs out while the server is up stops counting within the hour
  if (cfg.DEPLOY_MODE === "selfhost") setInterval(() => Object.assign(licence, { valid: false, reason: undefined, payload: undefined }, check()), 3600_000).unref();
  return { cfg, db, bus, licence, payments: makeProviderFactory(cfg) };
}
