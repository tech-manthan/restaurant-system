import { describe, expect, it } from "vitest";
import { classifyDishes, dishTrends, peakAndQuiet, priceHints, roundToFive, weekdayForecast } from "../src/insights";

const fmt = (p: number) => `₹${p / 100}`;

describe("menu engineering", () => {
  const dishes = classifyDishes([
    { id: "a", name: "Biryani", qty: 100, revenuePaise: 0, pricePaise: 30000, costPaise: 9000 },
    { id: "b", name: "Dal", qty: 90, revenuePaise: 0, pricePaise: 15000, costPaise: 4000 },
    { id: "c", name: "Prawns", qty: 10, revenuePaise: 0, pricePaise: 60000, costPaise: 20000 },
    { id: "d", name: "Soup", qty: 5, revenuePaise: 0, pricePaise: 9000, costPaise: 5000 },
  ]);
  it("sorts dishes into the four groups", () => {
    expect(Object.fromEntries(dishes.map((d) => [d.name, d.class]))).toEqual({ Biryani: "star", Dal: "plowhorse", Prawns: "puzzle", Soup: "dog" });
    expect(dishes.find((d) => d.name === "Soup")!.foodCostBp).toBe(5556);
    expect(dishes[0]!.sharePct).toBe(48.8);
  });
  it("gives a hint for each, with high food cost first in line", () => {
    const h = priceHints(dishes, fmt);
    expect(h.find((x) => x.name === "Biryani")).toMatchObject({ kind: "raise", suggestedPricePaise: 31500 });
    expect(h.find((x) => x.name === "Soup")).toMatchObject({ kind: "cost", suggestedPricePaise: 14500 });
    expect(h.find((x) => x.name === "Prawns")!.kind).toBe("promote");
    expect(h.find((x) => x.name === "Dal")).toMatchObject({ kind: "raise", suggestedPricePaise: 15500 });
  });
  it("leaves unsold dishes out and handles no sales", () => {
    expect(classifyDishes([])).toEqual([]);
    expect(classifyDishes([{ id: "x", name: "X", qty: 0, revenuePaise: 0, pricePaise: 100, costPaise: null }])).toEqual([]);
  });
  it("rounds prices up to ₹5", () => {
    expect(roundToFive(31001)).toBe(31500);
    expect(roundToFive(31500)).toBe(31500);
  });
});

describe("hours, forecast and trends", () => {
  it("finds peak and quiet trading hours", () => {
    const cells = Array.from({ length: 10 }, (_, i) => ({ weekday: 5, hour: 12 + i, orders: i + 1, salesPaise: 100 }));
    const { peaks, quiet } = peakAndQuiet(cells);
    expect(peaks.map((p) => p.hour)).toEqual([21, 20, 19]);
    expect(quiet.map((p) => p.hour)).toEqual([12, 13, 14]);
  });
  it("forecasts by weekday average", () => {
    const f = weekdayForecast([
      { day: "2026-12-07", orders: 10, salesPaise: 1000 },
      { day: "2026-12-14", orders: 20, salesPaise: 3000 },
    ], "2026-12-21", 2);
    expect(f[0]).toMatchObject({ day: "2026-12-21", weekday: 1, salesPaise: 2000, orders: 15, basedOn: 2 });
    expect(f[1]).toMatchObject({ day: "2026-12-22", salesPaise: 0, basedOn: 0 });
  });
  it("flags dishes that moved 30% or more", () => {
    const t = dishTrends(new Map([["A", 10], ["B", 10], ["C", 2]]), new Map([["A", 20], ["B", 6], ["C", 4], ["D", 8]]));
    expect(t.rising.map((x) => x.name)).toEqual(["A", "D"]);
    expect(t.falling).toEqual([{ name: "B", before: 10, after: 6, changePct: -40 }]);
  });
});
