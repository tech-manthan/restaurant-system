import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let h: Record<string, string>;
let m: Awaited<ReturnType<typeof seedMenu>>;
let mainId = "";
let branchId = "";
let branch: Record<string, string>;
const today = new Date().toISOString().slice(0, 10);
// the restaurant reports in India time, so cover the UTC day either side
const from = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const to = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

async function call(method: string, url: string, payload?: unknown, headers: Record<string, string> | undefined = h) {
  return env.app.inject({ method: method as "GET", url, headers, payload: payload as object });
}
async function login(slug: string, email: string, password = "password123") {
  const r = await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug, email, password } });
  return auth(r.json().token);
}

beforeAll(async () => {
  env = await setup();
  const { token } = await signup(env.app, "main-cafe", "owner@chain.cafe");
  h = auth(token);
  m = await seedMenu(env.app, token);
  await env.ctx.db.query("UPDATE tenants SET plan='pro'");
  mainId = (await call("GET", "/api/auth/me")).json().tenant.id;
});
afterAll(async () => { await env.close(); });

describe("groups and outlets", () => {
  it("stays off until switched on", async () => {
    expect((await call("POST", "/api/org", { name: "Chain" })).statusCode).toBe(403);
    expect((await call("PATCH", "/api/tenant/modules", { multi_outlet: true, inventory: true })).statusCode).toBe(200);
  });

  it("starts a group and opens a second outlet with the same owner login", async () => {
    const g = await call("POST", "/api/org", { name: "Chain Foods" });
    expect(g.statusCode).toBe(201);
    expect(g.json().outlets).toEqual([expect.objectContaining({ id: mainId, isCurrent: true })]);
    expect((await call("POST", "/api/org", { name: "Again" })).statusCode).toBe(409);
    const o = await call("POST", "/api/org/outlets", { restaurantName: "Chain Andheri", slug: "chain-andheri" });
    expect(o.statusCode).toBe(201);
    branchId = o.json().createdId;
    expect(o.json().outlets).toHaveLength(2);
    expect((await call("POST", "/api/org/outlets", { restaurantName: "Dup", slug: "chain-andheri" })).statusCode).toBe(409);
    expect((await call("POST", "/api/org/outlets", { restaurantName: "Bad", slug: "api" })).statusCode).toBe(409);
    // the new outlet copies settings and modules
    branch = await login("chain-andheri", "owner@chain.cafe");
    const me = (await call("GET", "/api/auth/me", undefined, branch)).json();
    expect(me.tenant.id).toBe(branchId);
    expect(me.tenant.modules).toContain("multi_outlet");
    expect(me.tenant.settings.branding.displayName).toBe("Chain Andheri");
  });

  it("switches between outlets without signing in again", async () => {
    const r = await call("POST", `/api/org/switch/${branchId}`);
    expect(r.statusCode).toBe(200);
    const me = (await call("GET", "/api/auth/me", undefined, auth(r.json().token))).json();
    expect(me.tenant.id).toBe(branchId);
    expect(me.user.role).toBe("owner");
  });

  it("keeps managers and outsiders out", async () => {
    await call("POST", "/api/staff", { name: "Mia", email: "mia@chain.cafe", password: "password123", role: "manager" });
    const mgr = await login("main-cafe", "mia@chain.cafe");
    expect((await call("GET", "/api/org/summary", { from: today, to: today }, mgr)).statusCode).toBe(403);
    expect((await call("POST", `/api/org/switch/${branchId}`, undefined, mgr)).statusCode).toBe(403);
    const { token } = await signup(env.app, "stranger", "x@stranger.cafe");
    const s = auth(token);
    await env.ctx.db.query("UPDATE tenants SET plan='pro' WHERE slug='stranger'");
    await call("PATCH", "/api/tenant/modules", { multi_outlet: true }, s);
    expect((await call("POST", `/api/org/switch/${branchId}`, undefined, s)).statusCode).toBe(404);
    expect((await env.app.inject({ method: "GET", url: `/api/org/summary?from=${today}&to=${today}`, headers: s })).statusCode).toBe(404);
    // a stranger's own group can't reach this group's outlets
    await call("POST", "/api/org", { name: "Stranger Co" }, s);
    expect((await call("POST", `/api/org/switch/${branchId}`, undefined, s)).statusCode).toBe(404);
    expect((await call("POST", "/api/org/menu/push", { outletIds: [branchId] }, s)).statusCode).toBe(403);
    expect((await call("DELETE", `/api/org/outlets/${branchId}`, undefined, s)).statusCode).toBe(404);
  });

  it("brings in another restaurant with a one-time join code", async () => {
    const { token } = await signup(env.app, "joiner-cafe", "j@joiner.cafe");
    const j = auth(token);
    await env.ctx.db.query("UPDATE tenants SET plan='pro' WHERE slug='joiner-cafe'");
    const code = (await call("POST", "/api/org/join-codes")).json().code;
    expect((await call("POST", "/api/org/join", { code: "PJ-wrongwrongwrong" }, j)).statusCode).toBe(400);
    expect((await call("POST", "/api/org/join", { code }, j)).statusCode).toBe(200);
    expect((await call("POST", "/api/org/join", { code }, j)).statusCode).toBe(400);
    const outlets = (await call("GET", "/api/org")).json().outlets;
    expect(outlets.map((o: { slug: string }) => o.slug)).toContain("joiner-cafe");
    // the group owner can now switch in
    const joinerId = outlets.find((o: { slug: string }) => o.slug === "joiner-cafe").id;
    expect((await call("POST", `/api/org/switch/${joinerId}`)).statusCode).toBe(200);
    // a stored code is hashed
    const raw = await env.ctx.db.query("SELECT code_hash FROM org_join_codes");
    expect(JSON.stringify(raw.rows)).not.toContain(code);
    // remove it again
    expect((await call("DELETE", `/api/org/outlets/${joinerId}`)).statusCode).toBe(200);
    expect((await call("POST", `/api/org/switch/${joinerId}`)).statusCode).toBe(404);
    expect((await call("DELETE", `/api/org/outlets/${mainId}`)).statusCode).toBe(400);
  });
});

describe("central menu", () => {
  it("starts from the current outlet's menu and pushes it to another", async () => {
    const imp = await call("POST", "/api/org/menu/import");
    expect(imp.json()).toEqual({ categories: 1, items: 2 });
    expect((await call("POST", "/api/org/menu/import")).statusCode).toBe(409);
    const push = await call("POST", "/api/org/menu/push", { outletIds: [branchId] });
    expect(push.json().results[0]).toMatchObject({ added: 2, updated: 0 });
    const bm = (await call("GET", "/api/menu", undefined, branch)).json();
    expect(bm.items.map((i: { name: string }) => i.name).sort()).toEqual(["Lassi", "Paneer Tikka"]);
    expect(bm.categories.map((c: { name: string }) => c.name)).toEqual(["Mains"]);
  });

  it("keeps an outlet's own price and availability unless asked", async () => {
    const central = (await call("GET", "/api/org/menu")).json();
    const paneer = central.items.find((i: { name: string }) => i.name === "Paneer Tikka");
    const bm = (await call("GET", "/api/menu", undefined, branch)).json();
    const bp = bm.items.find((i: { name: string }) => i.name === "Paneer Tikka");
    await call("PATCH", `/api/menu/items/${bp.id}`, { pricePaise: 31000 }, branch);
    await call("POST", `/api/menu/items/${bp.id}/availability`, { isAvailable: false }, branch);
    await call("PATCH", `/api/org/menu/items/${paneer.id}`, { name: "Paneer Tikka Platter", pricePaise: 30000 });
    const p1 = (await call("POST", "/api/org/menu/push", { outletIds: [branchId, mainId] })).json().results;
    expect(p1.find((r: { outletId: string }) => r.outletId === branchId)).toMatchObject({ updated: 2, keptPrices: 1 });
    let item = (await call("GET", "/api/menu", undefined, branch)).json().items.find((i: { id: string }) => i.id === bp.id);
    expect(item).toMatchObject({ name: "Paneer Tikka Platter", price_paise: 31000, is_available: false });
    const mainItem = (await call("GET", "/api/menu")).json().items.find((i: { id: string }) => i.id === m.paneer.id);
    expect(mainItem).toMatchObject({ name: "Paneer Tikka Platter", price_paise: 30000 });
    await call("POST", "/api/org/menu/push", { outletIds: [branchId], resetPrices: true });
    item = (await call("GET", "/api/menu", undefined, branch)).json().items.find((i: { id: string }) => i.id === bp.id);
    expect(item.price_paise).toBe(30000);
  });

  it("adds and removes central dishes everywhere", async () => {
    const d = (await call("POST", "/api/org/menu/items", { name: "Masala Chai", pricePaise: 4000 })).json();
    await call("POST", "/api/org/menu/push", { outletIds: [branchId] });
    expect((await call("GET", "/api/menu", undefined, branch)).json().items.some((i: { name: string }) => i.name === "Masala Chai")).toBe(true);
    await call("DELETE", `/api/org/menu/items/${d.id}`);
    const r = (await call("POST", "/api/org/menu/push", { outletIds: [branchId] })).json().results[0];
    expect(r.removed).toBe(1);
    expect((await call("GET", "/api/menu", undefined, branch)).json().items.some((i: { name: string }) => i.name === "Masala Chai")).toBe(false);
  });
});

describe("owner dashboard", () => {
  it("adds up sales across outlets", async () => {
    const order = async (headers: Record<string, string>, menuItemId: string) => {
      const o = (await call("POST", "/api/orders", { items: [{ menuItemId, qty: 1 }], orderType: "takeaway" }, headers)).json();
      expect((await call("POST", `/api/orders/${o.id}/payments`, { method: "cash" }, headers)).statusCode).toBe(200);
      return o;
    };
    const mainLassi = m.lassi.id;
    const branchLassi = (await call("GET", "/api/menu", undefined, branch)).json().items.find((i: { name: string }) => i.name === "Lassi").id;
    await order(h, mainLassi);
    await order(branch, branchLassi);
    await order(branch, branchLassi);
    const s = (await env.app.inject({ url: `/api/org/summary?from=${from}&to=${to}`, headers: h })).json();
    expect(s.totals).toMatchObject({ outlets: 2, orders: 3, salesPaise: 3 * 10600 });
    expect(s.outlets[0]).toMatchObject({ id: branchId, orders: 2, salesPaise: 21200, avgBillPaise: 10600 });
    expect(s.topDishes[0]).toMatchObject({ name: "Lassi", qty: 3, outlets: 2 });
    expect((await env.app.inject({ url: `/api/org/summary?from=2026-01-01&to=${today}`, headers: h })).statusCode).toBe(400);
  });
});
