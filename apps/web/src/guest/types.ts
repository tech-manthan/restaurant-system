import type { ModuleKey, TenantSettings } from "@parosa/shared";

export interface PublicRestaurant {
  id: string;
  slug: string;
  name: string;
  branding: TenantSettings["branding"];
  ordering: TenantSettings["ordering"];
  tax: { pricesIncludeTax: boolean; gstRegistered: boolean };
  modules: ModuleKey[];
  reservations?: { allowOnline: boolean; maxPartySize: number; maxDaysAhead: number };
}

export interface GuestOrderView {
  id: string;
  number: number;
  token: string;
  status: string;
  paymentStatus: "unpaid" | "pending" | "paid" | "refunded";
  paymentMethod: string | null;
  table: string | null;
  orderType: "dine_in" | "takeaway";
  customerName: string | null;
  grossPaise?: number;
  discountPaise?: number;
  subtotalPaise: number;
  taxPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  createdAt: string;
  hasInvoice: boolean;
  items: { name: string; qty: number; addons: string[]; totalPaise: number; isVeg: boolean; notes: string | null }[];
  mustPayNow?: boolean;
}

export function useBrand(color?: string) {
  if (color) document.documentElement.style.setProperty("--brand", color);
}

const RECENT = "rs.recentOrders";
export function rememberOrder(slug: string, token: string, number: number) {
  const list = recentOrders().filter((o) => o.token !== token);
  list.unshift({ slug, token, number, at: Date.now() });
  localStorage.setItem(RECENT, JSON.stringify(list.slice(0, 10)));
}
export function recentOrders(): { slug: string; token: string; number: number; at: number }[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT) ?? "[]");
  } catch {
    return [];
  }
}
