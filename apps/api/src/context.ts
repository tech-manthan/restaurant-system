import type { Config } from "./config";
import type { Db } from "./db";
import type { EventBus } from "./events";
import type { LicenceState } from "./licence";
import type { ProviderFactory } from "./payments";
import { getTenantById, getTenantBySlug, type Tenant } from "./tenant";

/** Everything routes need, passed in so tests can swap parts. */
export interface AppContext {
  cfg: Config;
  db: Db;
  bus: EventBus;
  licence: LicenceState;
  payments: ProviderFactory;
}

export function tenantById(ctx: AppContext, id: string): Promise<Tenant> {
  return getTenantById(ctx.db, id, ctx.cfg, ctx.licence);
}

export function tenantBySlug(ctx: AppContext, slug: string): Promise<Tenant> {
  return getTenantBySlug(ctx.db, slug, ctx.cfg, ctx.licence);
}
