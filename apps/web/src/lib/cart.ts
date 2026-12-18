import { computeBill } from "@parosa/shared";
import type { MenuItem } from "./types";

export interface CartLine {
  key: string;
  item: MenuItem;
  addonIds: string[];
  qty: number;
  notes?: string;
}

export function lineKey(itemId: string, addonIds: string[], notes = ""): string {
  return `${itemId}|${[...addonIds].sort().join(",")}|${notes}`;
}

export function unitPrice(l: Pick<CartLine, "item" | "addonIds">): number {
  return l.item.price_paise + l.item.addons.filter((a) => l.addonIds.includes(a.id)).reduce((s, a) => s + a.pricePaise, 0);
}

export function addLine(cart: CartLine[], item: MenuItem, addonIds: string[] = [], qty = 1, notes = ""): CartLine[] {
  const key = lineKey(item.id, addonIds, notes);
  const found = cart.find((l) => l.key === key);
  if (found) return cart.map((l) => (l.key === key ? { ...l, qty: Math.min(99, l.qty + qty) } : l));
  return [...cart, { key, item, addonIds, qty, notes: notes || undefined }];
}

export function setQty(cart: CartLine[], key: string, qty: number): CartLine[] {
  return qty <= 0 ? cart.filter((l) => l.key !== key) : cart.map((l) => (l.key === key ? { ...l, qty: Math.min(99, qty) } : l));
}

/** Bill estimate for the cart; the server prices the order again from the menu. */
export function estimate(cart: CartLine[], tax: { pricesIncludeTax: boolean; gstRegistered: boolean; defaultRateBp: number; roundToRupee?: boolean }) {
  return computeBill(
    cart.map((l) => ({ unitPricePaise: unitPrice(l), qty: l.qty, taxRateBp: l.item.tax_rate_bp ?? tax.defaultRateBp })),
    { pricesIncludeTax: tax.pricesIncludeTax, gstRegistered: tax.gstRegistered, roundToRupee: tax.roundToRupee ?? true },
  );
}

export function toOrderItems(cart: CartLine[]) {
  return cart.map((l) => ({ menuItemId: l.item.id, qty: l.qty, addonIds: l.addonIds, notes: l.notes }));
}

export function itemCount(cart: CartLine[]): number {
  return cart.reduce((s, l) => s + l.qty, 0);
}
