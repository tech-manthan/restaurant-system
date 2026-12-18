/**
 * Insights: plain statistics over a restaurant's own sales, run on its own server.
 * Menu engineering (popularity against margin), price hints, peak and quiet hours,
 * a weekday forecast and rising or falling dishes. Nothing leaves the server.
 */
export type DishClass = "star" | "plowhorse" | "puzzle" | "dog";

export interface DishStat {
  id: string;
  name: string;
  qty: number;
  revenuePaise: number;
  pricePaise: number;
  /** Ingredient cost of one, from recipes; null when there is no recipe. */
  costPaise: number | null;
}

export interface ClassifiedDish extends DishStat {
  marginPaise: number;
  foodCostBp: number | null;
  sharePct: number;
  class: DishClass;
}

export const CLASS_LABEL: Record<DishClass, string> = {
  star: "Popular and profitable",
  plowhorse: "Popular, low margin",
  puzzle: "Profitable, rarely ordered",
  dog: "Rarely ordered, low margin",
};

/**
 * Kasavana-Smith menu engineering: a dish is popular when it sells at least 70% of an
 * equal share, and profitable when its margin beats the sales-weighted average margin.
 */
export function classifyDishes(dishes: DishStat[]): ClassifiedDish[] {
  const sold = dishes.filter((d) => d.qty > 0);
  if (!sold.length) return [];
  const totalQty = sold.reduce((s, d) => s + d.qty, 0);
  const popular = (0.7 * totalQty) / sold.length;
  const margin = (d: DishStat) => d.pricePaise - (d.costPaise ?? 0);
  const avgMargin = sold.reduce((s, d) => s + margin(d) * d.qty, 0) / totalQty;
  return sold
    .map((d) => {
      const m = margin(d);
      const hi = d.qty >= popular;
      const good = m >= avgMargin;
      return {
        ...d,
        marginPaise: m,
        foodCostBp: d.costPaise !== null && d.pricePaise > 0 ? Math.round((d.costPaise / d.pricePaise) * 10000) : null,
        sharePct: Math.round((d.qty / totalQty) * 1000) / 10,
        class: (hi && good ? "star" : hi ? "plowhorse" : good ? "puzzle" : "dog") as DishClass,
      };
    })
    .sort((a, b) => b.qty - a.qty);
}

export interface PriceHint {
  dishId: string;
  name: string;
  kind: "raise" | "cost" | "promote" | "rework";
  message: string;
  suggestedPricePaise?: number;
}

/** Round up to the next ₹5, the way menus are usually priced. */
export const roundToFive = (paise: number) => Math.ceil(paise / 500) * 500;

export const FOOD_COST_LIMIT_BP = 3500;

export function priceHints(dishes: ClassifiedDish[], fmt: (paise: number) => string): PriceHint[] {
  const out: PriceHint[] = [];
  for (const d of dishes) {
    const highCost = d.foodCostBp !== null && d.foodCostBp > FOOD_COST_LIMIT_BP;
    if (d.class === "star" && !highCost) {
      const p = roundToFive(d.pricePaise * 1.05);
      if (p > d.pricePaise) out.push({ dishId: d.id, name: d.name, kind: "raise", suggestedPricePaise: p, message: `${d.name} sells well at a good margin, so it can likely carry ${fmt(p)} (about 5% more).` });
    } else if (highCost) {
      // price that brings food cost back to the limit
      const p = roundToFive((d.costPaise! * 10000) / FOOD_COST_LIMIT_BP);
      out.push({ dishId: d.id, name: d.name, kind: "cost", suggestedPricePaise: p, message: `Ingredients are ${Math.round(d.foodCostBp! / 100)}% of ${d.name}'s price. ${fmt(p)} or a smaller portion brings it to 35%.` });
    } else if (d.class === "plowhorse") {
      const p = roundToFive(d.pricePaise * 1.03);
      out.push({ dishId: d.id, name: d.name, kind: "raise", suggestedPricePaise: p, message: `${d.name} is a favourite with a thin margin. A small rise to ${fmt(p)} or a cheaper side would help.` });
    } else if (d.class === "puzzle") {
      out.push({ dishId: d.id, name: d.name, kind: "promote", message: `${d.name} earns well but few order it. Move it up the menu, add a photo or have staff suggest it.` });
    } else {
      out.push({ dishId: d.id, name: d.name, kind: "rework", message: `${d.name} sells little and earns little. Rework it, or take it off to simplify the kitchen.` });
    }
  }
  return out;
}

export interface HourCell {
  weekday: number; // 0 = Sunday
  hour: number;
  orders: number;
  salesPaise: number;
}

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function hourLabel(h: number): string {
  const s = h % 12 === 0 ? 12 : h % 12;
  return `${s} ${h < 12 ? "AM" : "PM"}`;
}

/** Busiest and quietest hour slots among the hours the restaurant actually trades. */
export function peakAndQuiet(cells: HourCell[], take = 3) {
  const open = cells.filter((c) => c.orders > 0);
  const byOrders = [...open].sort((a, b) => b.orders - a.orders || b.salesPaise - a.salesPaise);
  const peaks = byOrders.slice(0, take);
  const quiet = byOrders.length > take * 2 ? byOrders.slice(-take).reverse() : [];
  return { peaks, quiet };
}

export interface DayTotal {
  day: string; // YYYY-MM-DD
  orders: number;
  salesPaise: number;
}

/** Next days' sales by the average of the same weekday in the history. */
export function weekdayForecast(history: DayTotal[], fromDay: string, days = 7) {
  const by = new Map<number, { s: number; o: number; n: number }>();
  for (const h of history) {
    const w = new Date(`${h.day}T00:00:00Z`).getUTCDay();
    const cur = by.get(w) ?? { s: 0, o: 0, n: 0 };
    by.set(w, { s: cur.s + h.salesPaise, o: cur.o + h.orders, n: cur.n + 1 });
  }
  const out: { day: string; weekday: number; salesPaise: number; orders: number; basedOn: number }[] = [];
  const start = new Date(`${fromDay}T00:00:00Z`);
  for (let i = 0; i < days; i++) {
    const d = new Date(start.getTime() + i * 86_400_000);
    const w = d.getUTCDay();
    const b = by.get(w);
    out.push({ day: d.toISOString().slice(0, 10), weekday: w, salesPaise: b ? Math.round(b.s / b.n) : 0, orders: b ? Math.round(b.o / b.n) : 0, basedOn: b?.n ?? 0 });
  }
  return out;
}

export interface Trend {
  name: string;
  before: number;
  after: number;
  changePct: number;
}

/** Dishes whose sales moved at least 30% between two equal periods, ignoring tiny numbers. */
export function dishTrends(before: Map<string, number>, after: Map<string, number>, minQty = 5): { rising: Trend[]; falling: Trend[] } {
  const names = new Set([...before.keys(), ...after.keys()]);
  const all: Trend[] = [];
  for (const n of names) {
    const b = before.get(n) ?? 0;
    const a = after.get(n) ?? 0;
    if (Math.max(a, b) < minQty) continue;
    const changePct = b === 0 ? 100 : Math.round(((a - b) / b) * 100);
    if (Math.abs(changePct) >= 30) all.push({ name: n, before: b, after: a, changePct });
  }
  return {
    rising: all.filter((t) => t.changePct > 0).sort((x, y) => y.changePct - x.changePct).slice(0, 5),
    falling: all.filter((t) => t.changePct < 0).sort((x, y) => x.changePct - y.changePct).slice(0, 5),
  };
}
