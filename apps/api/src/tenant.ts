import {
  enabledModules,
  isModuleEnabled,
  MODULE_KEYS,
  MODULES,
  settingsSchema,
  type ModuleKey,
  type ModuleState,
  type TenantSettings,
} from "@parosa/shared";
import type { Queryable } from "./db";
import { moduleOff, notFound } from "./errors";
import type { LicenceState } from "./licence";
import { UNLICENSED_MODULES } from "./licence";
import type { Config } from "./config";

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  status: string;
  plan: string;
  settings: TenantSettings;
  modules: ModuleState;
  secrets: Record<string, unknown>;
  /** Modules this tenant may switch on (plan or licence cap); null = no cap. */
  allowed: ModuleKey[] | null;
  enabled: ModuleKey[];
}

interface TenantRow {
  id: string;
  slug: string;
  name: string;
  status: string;
  plan: string;
  settings: unknown;
  modules: ModuleState;
  secrets: Record<string, unknown>;
}

/** Plans for the hosted cloud. Change here to sell module bundles. */
export const PLANS: Record<string, ModuleKey[] | null> = {
  starter: ["qr_ordering", "pos", "kds", "online_payments", "invoices", "staff", "reports"],
  pro: null,
};

export function allowedModules(cfg: Config, licence: LicenceState, plan: string): ModuleKey[] | null {
  if (cfg.DEPLOY_MODE === "selfhost") {
    if (!licence.valid) return UNLICENSED_MODULES;
    return licence.payload?.modules ?? null;
  }
  // `pro` is null (no cap), so check membership rather than `??`, which would fall back to starter
  return Object.hasOwn(PLANS, plan) ? PLANS[plan]! : PLANS.starter!;
}

export function toTenant(row: TenantRow, allowed: ModuleKey[] | null): Tenant {
  const settings = settingsSchema.parse(row.settings ?? {});
  return { ...row, settings, allowed, enabled: enabledModules(row.modules ?? {}, allowed) };
}

const COLS = "id, slug, name, status, plan, settings, modules, secrets";

export async function getTenantById(db: Queryable, id: string, cfg: Config, licence: LicenceState): Promise<Tenant> {
  const r = await db.query<TenantRow>(`SELECT ${COLS} FROM tenants WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound("Restaurant not found");
  return toTenant(r.rows[0], allowedModules(cfg, licence, r.rows[0].plan));
}

export async function getTenantBySlug(db: Queryable, slug: string, cfg: Config, licence: LicenceState): Promise<Tenant> {
  const r = await db.query<TenantRow>(`SELECT ${COLS} FROM tenants WHERE slug = $1 AND status = 'active'`, [slug]);
  if (!r.rows[0]) throw notFound("Restaurant not found");
  return toTenant(r.rows[0], allowedModules(cfg, licence, r.rows[0].plan));
}

export function requireModule(t: Tenant, key: ModuleKey): void {
  if (!isModuleEnabled(key, t.modules, t.allowed)) throw moduleOff(MODULES[key].name);
}

export function has(t: Tenant, key: ModuleKey): boolean {
  return isModuleEnabled(key, t.modules, t.allowed);
}

/** What the dashboard shows on the Modules settings page. */
export function moduleView(t: Tenant) {
  return MODULE_KEYS.map((k) => ({
    ...MODULES[k],
    on: t.modules[k] ?? MODULES[k].defaultOn,
    allowed: t.allowed ? t.allowed.includes(k) : true,
    enabled: t.enabled.includes(k),
  }));
}

/** Safe public view of a tenant (no secrets). */
export function publicTenant(t: Tenant) {
  return {
    id: t.id,
    slug: t.slug,
    name: t.name,
    branding: t.settings.branding,
    ordering: t.settings.ordering,
    tax: { pricesIncludeTax: t.settings.tax.pricesIncludeTax, gstRegistered: t.settings.tax.gstRegistered },
    reservations: {
      allowOnline: t.enabled.includes("reservations") && t.settings.reservations.allowOnline,
      maxPartySize: t.settings.reservations.maxPartySize,
      maxDaysAhead: t.settings.reservations.maxDaysAhead,
    },
    modules: t.enabled,
  };
}
