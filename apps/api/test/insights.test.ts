import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let h: Record<string, string>;
let m: Awaited<ReturnType<typeof seedMenu>>;

async function call(method: string, url: string, payload?: unknown, headers: Record<string, string> = h) {
  return env.app.inject({ method: method as "GET", url, headers, payload: payload as object });
}

/** A paid order, moved back in time to `daysAgo` at `hour` India time. */
async function sale(items: { menuItemId: string; qty: number }[], daysAgo: number, hour: number) {
  const o = (await call("POST", "/api/orders", { items, orderType: "takeaway" })).json();
  await call("POST", `/api/orders/${o.id}/payments`, { method: "cash" });
  await env.ctx.db.query(
    `UPDATE orders SET created_at = (((now() AT TIME ZONE 'Asia/Kolkata')::date - $2::int) + make_interval(hours => $3)) AT TIME ZONE 'Asia/Kolkata' WHERE id=$1`,
    [o.id, daysAgo, hour],
  );
}

beforeAll(async () => {
  env = await setup();
  const { token } = await signup(env.app, "insight-cafe", "o@insight.cafe");
  h = auth(token);
  m = await seedMenu(env.app, token);
  await env.ctx.db.query("UPDATE tenants SET plan='pro'");
});
afterAll(async () => { await env.close(); });

describe("insights", () => {
  it("stays off until switched on, and is for managers", async () => {
    expect((await call("GET", "/api/insights")).statusCode).toBe(403);
    expect((await call("PATCH", "/api/tenant/modules", { ai_insights: true, inventory: true, recipe_inventory: true })).statusCode).toBe(200);
    await call("POST", "/api/staff", { name: "Kay", email: "k@insight.cafe", password: "password123", role: "cashier" });
    const c = (await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug: "insight-cafe", email: "k@insight.cafe", password: "password123" } })).json();
    expect((await call("GET", "/api/insights", undefined, auth(c.token))).statusCode).toBe(403);
  });

  it("says when there's no data yet", async () => {
    const r = (await call("GET", "/api/insights")).json();
    expect(r).toMatchObject({ enoughData: false, totals: { orders: 0 }, dishes: [], highlights: [] });
    expect(r.forecast).toHaveLength(7);
  });

  it("works out dish groups, food cost, peaks and trends from sales", async () => {
    // paneer costs ₹150 in ingredients against a ₹280 price: food cost 54%
    const cheese = (await call("POST", "/api/inventory/items", { name: "Paneer", unit: "kg", avgCostPaise: 50000 })).json();
    expect((await call("PUT", `/api/inventory/recipes/${m.paneer.id}`, { lines: [{ stockItemId: cheese.id, qty: 0.3 }] })).statusCode).toBe(200);
    for (let d = 1; d <= 14; d++) {
      await sale([{ menuItemId: m.lassi.id, qty: d <= 7 ? 3 : 1 }], d, 20);
      if (d % 2) await sale([{ menuItemId: m.paneer.id, qty: 1 }], d, 13);
    }
    const r = (await call("GET", "/api/insights?days=28")).json();
    expect(r.totals.orders).toBe(21);
    expect(r.enoughData).toBe(true);
    const lassi = r.dishes.find((d: { name: string }) => d.name === "Lassi");
    const paneer = r.dishes.find((d: { name: string }) => d.name === "Paneer Tikka");
    expect(lassi).toMatchObject({ qty: 28, costPaise: null });
    expect(paneer).toMatchObject({ qty: 7, costPaise: 15000, foodCostBp: 5357 });
    const hint = r.hints.find((x: { name: string }) => x.name === "Paneer Tikka");
    expect(hint).toMatchObject({ kind: "cost", suggestedPricePaise: 43000 });
    expect(r.peaks[0].hour).toBe(20);
    expect(r.trends.rising.map((t: { name: string }) => t.name)).toContain("Lassi");
    expect(r.highlights.join(" ")).toMatch(/around 8 PM/);
    expect(r.forecast.some((f: { salesPaise: number }) => f.salesPaise > 0)).toBe(true);
  });

  it("checks the range", async () => {
    expect((await call("GET", "/api/insights?days=3")).statusCode).toBe(400);
    expect((await call("GET", "/api/insights?days=999")).statusCode).toBe(400);
  });
});
