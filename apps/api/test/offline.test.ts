import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let h: Record<string, string>;
let waiter: Record<string, string>;
let other: Record<string, string>;
let m: Awaited<ReturnType<typeof seedMenu>>;
let n = 0;
let pass: string | undefined;

async function call(method: string, url: string, payload?: unknown, headers: Record<string, string> | undefined = h) {
  return env.app.inject({ method: method as "GET", url, headers, payload: payload as object });
}
const bill = (over: Record<string, unknown> = {}) => ({
  key: `dev1-${Date.now()}-${++n}`,
  createdAt: new Date(Date.now() - 60_000).toISOString(),
  pass,
  localNumber: n,
  items: [{ menuItemId: m.paneer.id, qty: 1 }],
  clientTotalPaise: 29400,
  paidBy: "cash",
  served: true,
  ...over,
});
const sync = (orders: unknown[], headers = h) => call("POST", "/api/offline/sync", { deviceId: "till-01", orders }, headers);

beforeAll(async () => {
  env = await setup();
  const { token } = await signup(env.app, "offline-cafe", "o@offline.cafe");
  h = auth(token);
  m = await seedMenu(env.app, token);
  await env.ctx.db.query("UPDATE tenants SET plan='pro'");
  await call("POST", "/api/staff", { name: "Wes", email: "w@offline.cafe", password: "password123", role: "waiter" });
  waiter = auth((await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug: "offline-cafe", email: "w@offline.cafe", password: "password123" } })).json().token);
  other = auth((await signup(env.app, "other-cafe", "o@other.cafe")).token);
  await env.ctx.db.query("UPDATE tenants SET plan='pro' WHERE slug='other-cafe'");
});
afterAll(async () => { await env.close(); });

describe("offline billing", () => {
  it("stays off until switched on", async () => {
    expect((await call("GET", "/api/offline/bundle?deviceId=till-01")).statusCode).toBe(403);
    expect((await sync([bill()])).statusCode).toBe(403);
    expect((await call("PATCH", "/api/tenant/modules", { offline_billing: true })).statusCode).toBe(200);
  });

  it("gives the till a menu to keep on the device", async () => {
    const b = (await call("GET", "/api/offline/bundle?deviceId=till-01")).json();
    expect(b.items.map((i: { name: string }) => i.name).sort()).toEqual(["Lassi", "Paneer Tikka"]);
    expect(b.tables[0].label).toBe("T1");
    expect(b.tax.defaultRateBp).toBe(500);
    expect(JSON.stringify(b)).not.toContain("qr_token");
    pass = b.pass;
    expect(pass).toBeTruthy();
  });

  it("saves a paid, served bill at the time it was made", async () => {
    const b = bill();
    const r = (await sync([b])).json().results[0];
    expect(r).toMatchObject({ ok: true, totalPaise: 29400, mismatch: false });
    const o = (await call("GET", `/api/orders/${r.orderId}`)).json();
    expect(o).toMatchObject({ status: "completed", payment_status: "paid", payment_method: "cash", kitchen_visible: false, offline_key: b.key, offline_device: "till-01" });
    expect(new Date(o.created_at).toISOString()).toBe(b.createdAt);
    expect(o.invoice_id).toBeTruthy();
    const kitchen = (await call("GET", "/api/kitchen/orders")).json().orders;
    expect(kitchen.some((k: { id: string }) => k.id === r.orderId)).toBe(false);
  });

  it("ignores the same bill sent again", async () => {
    const b = bill();
    const first = (await sync([b])).json().results[0];
    const again = (await sync([b, b])).json().results;
    expect(again.every((x: { duplicate: boolean; orderId: string }) => x.duplicate && x.orderId === first.orderId)).toBe(true);
    const c = await env.ctx.db.query("SELECT count(*)::int AS n FROM orders WHERE offline_key=$1", [b.key]);
    expect(c.rows[0].n).toBe(1);
    const p = await env.ctx.db.query("SELECT count(*)::int AS n FROM payments WHERE order_id=$1", [first.orderId]);
    expect(p.rows[0].n).toBe(1);
  });

  it("prices from the menu, not the device, and flags a difference", async () => {
    const r = (await sync([bill({ clientTotalPaise: 100 })])).json().results[0];
    expect(r).toMatchObject({ ok: true, totalPaise: 29400, mismatch: true });
    const o = (await call("GET", `/api/orders/${r.orderId}`)).json();
    expect(o.offline_meta).toMatchObject({ clientTotalPaise: 100, mismatch: true });
  });

  it("sends an unserved bill to the kitchen, and accepts dishes sold out since", async () => {
    await call("PATCH", `/api/menu/items/${m.lassi.id}`, { isAvailable: false });
    const r = (await sync([bill({ served: false, paidBy: null, items: [{ menuItemId: m.lassi.id, qty: 2 }], clientTotalPaise: 21240 })])).json().results[0];
    expect(r.ok).toBe(true);
    const o = (await call("GET", `/api/orders/${r.orderId}`)).json();
    expect(o).toMatchObject({ status: "placed", payment_status: "unpaid", kitchen_visible: true });
    await call("PATCH", `/api/menu/items/${m.lassi.id}`, { isAvailable: true });
  });

  it("saves good bills and reports bad ones in the same batch", async () => {
    const theirs = (await call("POST", "/api/menu/items", { name: "Their dish", pricePaise: 100 }, other)).json();
    const res = (await sync([
      bill(),
      bill({ items: [{ menuItemId: theirs.id, qty: 1 }] }),
      bill({ createdAt: new Date(Date.now() + 3600_000).toISOString() }),
      bill({ createdAt: new Date(Date.now() - 30 * 86_400_000).toISOString() }),
    ])).json().results;
    expect(res.map((x: { ok: boolean }) => x.ok)).toEqual([true, false, false, false]);
    expect(res[1].error).toMatch(/no longer on the menu/);
    expect(res[2].error).toMatch(/future/);
    expect(res[3].error).toMatch(/older than 7 days/);
  });

  it("keeps a waiter from recording payments, but takes their unpaid bills", async () => {
    const res = (await sync([bill(), bill({ paidBy: null })], waiter)).json().results;
    expect(res[0]).toMatchObject({ ok: false });
    expect(res[0].error).toMatch(/Only cashiers/);
    expect(res[1].ok).toBe(true);
  });

  it("checks the batch shape", async () => {
    expect((await call("POST", "/api/offline/sync", { deviceId: "x", orders: [bill()] })).statusCode).toBe(400);
    expect((await call("POST", "/api/offline/sync", { deviceId: "till-01", orders: [bill({ key: "short" })] })).statusCode).toBe(400);
    expect((await call("POST", "/api/offline/sync", { deviceId: "till-01", orders: Array.from({ length: 51 }, () => bill()) })).statusCode).toBe(400);
    expect((await env.app.inject({ method: "POST", url: "/api/offline/sync", payload: { deviceId: "till-01", orders: [bill()] } })).statusCode).toBe(401);
  });

  it("keeps one restaurant's keys apart from another's", async () => {
    await call("PATCH", "/api/tenant/modules", { offline_billing: true }, other);
    const mine = bill();
    const r1 = (await sync([mine])).json().results[0];
    const theirs = (await call("POST", "/api/menu/items", { name: "Chai", pricePaise: 2000 }, other)).json();
    // my pass is no good there
    const bad = (await sync([{ ...mine, items: [{ menuItemId: theirs.id, qty: 1 }], clientTotalPaise: 2100 }], other)).json().results[0];
    expect(bad).toMatchObject({ ok: false });
    expect(bad.error).toMatch(/another device/);
    const theirPass = (await call("GET", "/api/offline/bundle?deviceId=till-01", undefined, other)).json().pass;
    const r2 = (await sync([{ ...mine, pass: theirPass, items: [{ menuItemId: theirs.id, qty: 1 }], clientTotalPaise: 2100 }], other)).json().results[0];
    expect(r2.ok).toBe(true);
    expect(r2.duplicate).toBeUndefined();
    expect(r2.orderId).not.toBe(r1.orderId);
  });
});
