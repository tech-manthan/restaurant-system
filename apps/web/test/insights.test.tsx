import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { InsightsPage } from "../src/staff/Insights";

const json = (b: unknown) => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } }));
let body: unknown;
beforeEach(() => {
  localStorage.setItem("rs.token", "x");
  vi.stubGlobal("fetch", () => json(body));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const base = { days: 28, costsFromRecipes: true, enoughData: true, notSold: [], heatmap: [], peaks: [], quiet: [], forecast: [], trends: { rising: [], falling: [] } };

describe("insights page", () => {
  it("says when there are no sales yet", async () => {
    body = { ...base, totals: { orders: 0, salesPaise: 0 }, highlights: [], dishes: [], hints: [] };
    render(<InsightsPage />);
    expect(await screen.findByText(/No paid orders in this period/)).toBeTruthy();
  });

  it("shows highlights, ideas, groups and the hour grid", async () => {
    body = {
      ...base,
      enoughData: false,
      totals: { orders: 12, salesPaise: 120000 },
      highlights: ["Your busiest slot is Friday around 8 PM."],
      dishes: [{ id: "a", name: "Lassi", qty: 28, revenuePaise: 0, pricePaise: 9000, costPaise: null, marginPaise: 9000, foodCostBp: null, sharePct: 80, class: "star" }],
      hints: [{ dishId: "a", name: "Lassi", kind: "raise", message: "Lassi can likely carry ₹95.00." }],
      heatmap: [{ weekday: 5, hour: 20, orders: 4, salesPaise: 100 }],
      forecast: [{ day: "2026-12-21", weekday: 1, salesPaise: 5000, orders: 2, basedOn: 2 }],
    };
    render(<InsightsPage />);
    expect(await screen.findByText("Your busiest slot is Friday around 8 PM.")).toBeTruthy();
    expect(screen.getByText(/early signs/)).toBeTruthy();
    expect(screen.getByText("Lassi can likely carry ₹95.00.")).toBeTruthy();
    expect(screen.getByText("Popular and profitable")).toBeTruthy();
    expect(screen.getByTitle("Friday 8 PM: 4 orders")).toBeTruthy();
  });
});
