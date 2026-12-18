import { loadConfig, type Config } from "./config";
import type { AppContext } from "./context";
import { createPool } from "./db";
import { EventBus } from "./events";
import { checkLicence } from "./licence";
import { makeProviderFactory } from "./payments";

export async function createContext(cfg: Config = loadConfig()): Promise<AppContext> {
  const db = createPool(cfg.DATABASE_URL);
  const bus = new EventBus(cfg.DATABASE_URL);
  await bus.start();
  const licence = cfg.DEPLOY_MODE === "selfhost" ? checkLicence(cfg.LICENSE_KEY, cfg.LICENSE_PUBLIC_KEY) : { valid: true };
  return { cfg, db, bus, licence, payments: makeProviderFactory(cfg) };
}
