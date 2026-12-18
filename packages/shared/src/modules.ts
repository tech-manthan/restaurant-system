/**
 * Feature-module registry. Every restaurant (tenant) switches modules on or off
 * in its own settings; a plan or self-host licence can cap which ones are allowed.
 * New modules plug in by adding an entry here and checking `isModuleEnabled`
 * on their routes and screens.
 */
export type ModuleStatus = "available" | "planned";

export interface ModuleDef {
  key: ModuleKey;
  name: string;
  description: string;
  status: ModuleStatus;
  /** Enabled for a brand-new restaurant. */
  defaultOn: boolean;
  /** Other modules this one needs. */
  requires?: ModuleKey[];
}

export const MODULE_KEYS = [
  "qr_ordering",
  "pos",
  "kds",
  "online_payments",
  "invoices",
  "staff",
  "reports",
  "inventory",
  "tables_waiter",
  "split_bills",
  "delivery_sync",
  "offline_billing",
  "loyalty",
  "coupons",
  "feedback",
  "whatsapp_bills",
  "multi_outlet",
  "recipe_inventory",
  "supplier_pos",
  "reservations",
  "staff_shifts",
  "ai_insights",
  "hardware",
  "website_builder",
  "accounting_export",
] as const;

export type ModuleKey = (typeof MODULE_KEYS)[number];

export const MODULES: Record<ModuleKey, ModuleDef> = {
  qr_ordering: { key: "qr_ordering", name: "QR menu ordering", description: "Guests scan a table QR code, browse the menu and order from their phone.", status: "available", defaultOn: true },
  pos: { key: "pos", name: "POS billing", description: "Counter and waiter order entry with quick billing.", status: "available", defaultOn: true },
  kds: { key: "kds", name: "Kitchen display", description: "Live kitchen screen with order tickets and bump buttons.", status: "available", defaultOn: true },
  online_payments: { key: "online_payments", name: "Online payments (UPI/cards)", description: "Guests pay by UPI or card through Razorpay.", status: "available", defaultOn: true },
  invoices: { key: "invoices", name: "GST invoices", description: "Numbered tax invoices with CGST/SGST breakdown.", status: "available", defaultOn: true },
  staff: { key: "staff", name: "Staff accounts", description: "Logins for managers, cashiers, kitchen and waiters with roles.", status: "available", defaultOn: true },
  reports: { key: "reports", name: "Reports", description: "Daily sales, top dishes and payment-mode summaries.", status: "available", defaultOn: true },
  inventory: { key: "inventory", name: "Inventory", description: "Stock items, stock movements and low-stock alerts.", status: "available", defaultOn: false },
  tables_waiter: { key: "tables_waiter", name: "Table layout & call waiter", description: "Floor plan, table status and call-waiter button.", status: "available", defaultOn: false },
  split_bills: { key: "split_bills", name: "Split bills", description: "Split a bill by item or equally.", status: "available", defaultOn: false, requires: ["pos"] },
  delivery_sync: { key: "delivery_sync", name: "Swiggy/Zomato sync", description: "Pull delivery-platform orders into the kitchen.", status: "available", defaultOn: false },
  offline_billing: { key: "offline_billing", name: "Offline billing", description: "Bill without internet and sync later.", status: "available", defaultOn: false, requires: ["pos"] },
  loyalty: { key: "loyalty", name: "Loyalty", description: "Points and rewards for repeat guests.", status: "available", defaultOn: false },
  coupons: { key: "coupons", name: "Coupons", description: "Discount codes and offers.", status: "available", defaultOn: false },
  feedback: { key: "feedback", name: "Feedback", description: "Guest ratings after a meal.", status: "available", defaultOn: false },
  whatsapp_bills: { key: "whatsapp_bills", name: "WhatsApp bills", description: "Send the bill to the guest on WhatsApp.", status: "available", defaultOn: false, requires: ["invoices"] },
  multi_outlet: { key: "multi_outlet", name: "Multi-outlet", description: "Owner dashboard and central menu across outlets.", status: "available", defaultOn: false },
  recipe_inventory: { key: "recipe_inventory", name: "Recipe-linked inventory", description: "Deduct ingredients from stock as dishes sell.", status: "available", defaultOn: false, requires: ["inventory"] },
  supplier_pos: { key: "supplier_pos", name: "Supplier purchase orders", description: "Raise and receive purchase orders.", status: "available", defaultOn: false, requires: ["inventory"] },
  reservations: { key: "reservations", name: "Reservations & waitlist", description: "Table bookings and walk-in waitlist.", status: "available", defaultOn: false },
  staff_shifts: { key: "staff_shifts", name: "Shifts, attendance & tips", description: "Rosters, clock-in and tip sharing.", status: "available", defaultOn: false, requires: ["staff"] },
  ai_insights: { key: "ai_insights", name: "AI insights", description: "Dish performance, peak hours and pricing hints.", status: "available", defaultOn: false, requires: ["reports"] },
  hardware: { key: "hardware", name: "Printers & hardware", description: "Thermal printers, cash drawer and KDS tablets.", status: "available", defaultOn: false },
  website_builder: { key: "website_builder", name: "Website builder", description: "A simple restaurant website.", status: "available", defaultOn: false },
  accounting_export: { key: "accounting_export", name: "Tally/Zoho export", description: "Export sales to Tally or Zoho Books.", status: "available", defaultOn: false, requires: ["invoices"] },
};

export type ModuleState = Partial<Record<ModuleKey, boolean>>;

export function defaultModules(): ModuleState {
  const out: ModuleState = {};
  for (const k of MODULE_KEYS) out[k] = MODULES[k].defaultOn;
  return out;
}

/**
 * A module is on when: it is built (available), the tenant switched it on,
 * every module it requires is on, and the plan/licence allows it
 * (`allowed` undefined means no cap).
 */
export function isModuleEnabled(
  key: ModuleKey,
  state: ModuleState,
  allowed?: readonly ModuleKey[] | null,
  seen: Set<ModuleKey> = new Set(),
): boolean {
  const def = MODULES[key];
  if (!def || def.status !== "available") return false;
  if (allowed && !allowed.includes(key)) return false;
  const on = state[key] ?? def.defaultOn;
  if (!on) return false;
  if (seen.has(key)) return true;
  seen.add(key);
  return (def.requires ?? []).every((r) => isModuleEnabled(r, state, allowed, seen));
}

export function enabledModules(state: ModuleState, allowed?: readonly ModuleKey[] | null): ModuleKey[] {
  return MODULE_KEYS.filter((k) => isModuleEnabled(k, state, allowed));
}

export function isModuleKey(k: string): k is ModuleKey {
  return (MODULE_KEYS as readonly string[]).includes(k);
}
