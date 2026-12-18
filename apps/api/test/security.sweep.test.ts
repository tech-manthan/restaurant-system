/**
 * Attacker sweep: restaurant A's owner throws restaurant B's ids at every staff route, in
 * the path, the query string and the body. Nothing of B may change and no answer may carry
 * B's data. Then the same routes without a login, and with a kitchen login.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MODULE_KEYS } from "@parosa/shared";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let A: Record<string, string>;
let B: Record<string, string>;
let kitchenA: Record<string, string>;
let bTenant = "";
let bOrg = "";
let bIds: string[] = [];
const MARKERS = ["BSECRETDISH", "BSECRETGUEST", "BSECRETSUPPLIER", "B-SECRET-STORE", "bsecret@b.cafe", "BSECRETCODE"];

const allModules = Object.fromEntries(MODULE_KEYS.map((k) => [k, true]));
const call = (method: string, url: string, headers: Record<string, string> | undefined, payload?: unknown) =>
  env.app.inject({ method: method as "GET", url, headers, payload: payload as object });

async function tablesWith(col: string): Promise<string[]> {
  const r = await env.ctx.db.query<{ table_name: string }>(
    "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name=$1 ORDER BY table_name", [col]);
  return r.rows.map((x) => x.table_name);
}

/** A fingerprint of everything that belongs to B. */
async function snapshotB(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of await tablesWith("tenant_id")) {
    const r = await env.ctx.db.query<{ h: string }>(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x WHERE tenant_id=$1`, [bTenant]);
    out[t] = r.rows[0]!.h;
  }
  for (const t of await tablesWith("org_id")) {
    const r = await env.ctx.db.query<{ h: string }>(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x WHERE org_id=$1`, [bOrg]);
    out[`org:${t}`] = r.rows[0]!.h;
  }
  const tr = await env.ctx.db.query<{ h: string }>("SELECT md5(x::text) AS h FROM tenants x WHERE id=$1", [bTenant]);
  out.tenants = tr.rows[0]!.h;
  return out;
}

async function seedB() {
  const { token } = await signup(env.app, "victim-cafe", "bsecret@b.cafe");
  B = auth(token);
  await env.ctx.db.query("UPDATE tenants SET plan='pro' WHERE slug='victim-cafe'");
  await call("PATCH", "/api/tenant/modules", B, allModules);
  const m = await seedMenu(env.app, token);
  const ok = (r: { statusCode: number; body: string }, what: string) => {
    if (r.statusCode >= 300) throw new Error(`seed ${what}: ${r.statusCode} ${r.body}`);
    return JSON.parse(r.body || "{}");
  };
  ok(await call("POST", "/api/menu/items", B, { categoryId: m.cat.id, name: "BSECRETDISH", pricePaise: 50000 }), "dish");
  ok(await call("POST", "/api/coupons", B, { code: "BSECRETCODE", kind: "percent", value: 1000 }), "coupon");
  const stock = ok(await call("POST", "/api/inventory/items", B, { name: "B Paneer", unit: "kg", avgCostPaise: 40000, openingQty: 5 }), "stock");
  ok(await call("PUT", `/api/inventory/recipes/${m.paneer.id}`, B, { lines: [{ stockItemId: stock.id, qty: 0.2 }] }), "recipe");
  const sup = ok(await call("POST", "/api/inventory/suppliers", B, { name: "BSECRETSUPPLIER" }), "supplier");
  ok(await call("POST", "/api/inventory/purchase-orders", B, { supplierId: sup.id, lines: [{ stockItemId: stock.id, qty: 2, unitCostPaise: 30000 }] }), "po");
  const paid = ok(await call("POST", "/api/orders", B, { items: [{ menuItemId: m.paneer.id, qty: 2 }], customerName: "BSECRETGUEST", customerPhone: "9811111111", tableId: m.table.id }), "order");
  ok(await call("POST", `/api/orders/${paid.id}/payments`, B, { method: "cash" }), "pay");
  const open = ok(await call("POST", "/api/orders", B, { items: [{ menuItemId: m.paneer.id, qty: 1 }, { menuItemId: m.lassi.id, qty: 1 }] }), "order2");
  ok(await call("PUT", `/api/orders/${open.id}/splits`, B, { mode: "equal", parts: 2 }), "split");
  const at = new Date(Date.now() + 2 * 86_400_000).toISOString();
  ok(await call("POST", "/api/reservations", B, { guestName: "BSECRETGUEST", phone: "9811111111", partySize: 2, startsAt: at }), "reservation");
  ok(await call("POST", "/api/waitlist", B, { guestName: "BSECRETGUEST", phone: "9811111111", partySize: 2 }), "waitlist");
  const staff = ok(await call("POST", "/api/staff", B, { name: "B Waiter", email: "w@b.cafe", password: "password123", role: "waiter" }), "staff");
  ok(await call("POST", "/api/shifts", B, { userId: staff.id, startsAt: at, endsAt: new Date(Date.now() + 2 * 86_400_000 + 4 * 3600_000).toISOString() }), "shift");
  ok(await call("POST", "/api/attendance/clock-in", B, {}), "clock-in");
  ok(await call("POST", "/api/tips", B, { amountPaise: 5000, method: "cash", orderId: paid.id }), "tip");
  ok(await call("PUT", "/api/delivery/channels/swiggy", B, { externalStoreId: "B-SECRET-STORE", apiToken: "b-partner-token" }), "delivery");
  ok(await call("POST", "/api/org", B, { name: "B Group" }), "org");
  ok(await call("POST", "/api/org/menu/import", B), "central menu");
  ok(await call("PATCH", "/api/tenant", B, { settings: { hardware: { printers: [{ id: "p-b-till", name: "B Till", role: "receipt", connection: "browser" }] } } }), "printer");
  bTenant = (await call("GET", "/api/auth/me", B)).json().tenant.id;
  bOrg = (await env.ctx.db.query<{ org_id: string }>("SELECT org_id FROM tenants WHERE id=$1", [bTenant])).rows[0]!.org_id;
  const ids = new Set<string>([bTenant, bOrg]);
  for (const t of await tablesWith("tenant_id")) {
    const cols = await env.ctx.db.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND data_type='uuid'", [t]);
    for (const c of cols.rows) {
      const r = await env.ctx.db.query(`SELECT DISTINCT ${c.column_name}::text AS v FROM ${t} WHERE tenant_id=$1 AND ${c.column_name} IS NOT NULL`, [bTenant]);
      for (const row of r.rows) ids.add(row.v);
    }
  }
  for (const t of ["org_menu_items", "org_menu_categories"]) for (const r of (await env.ctx.db.query(`SELECT id::text AS v FROM ${t} WHERE org_id=$1`, [bOrg])).rows) ids.add(r.v);
  bIds = [...ids];
}

/** A body that puts B's id everywhere a route might look for one. */
function bodyWith(id: string) {
  return {
    id, orderId: id, menuItemId: id, tableId: id, supplierId: id, stockItemId: id, userId: id, categoryId: id, splitId: id, customerId: id, printerId: "p-b-till",
    outletIds: [id], toTableId: id, orderItemId: id, couponCode: "BSECRETCODE", code: "BSECRETCODE", externalItemId: "x",
    items: [{ menuItemId: id, qty: 1, addonIds: [] }], lines: [{ stockItemId: id, qty: 1, unitCostPaise: 1 }],
    groups: [[{ orderItemId: id, qty: 1 }], [{ orderItemId: id, qty: 1 }]], mode: "equal", parts: 2,
    status: "cancelled", isActive: false, isAvailable: false, name: "pwned", pricePaise: 1, points: 1, reason: "x", method: "cash", amountPaise: 1, kind: "test",
    startsAt: new Date(Date.now() + 86_400_000).toISOString(), endsAt: new Date(Date.now() + 90_000_000).toISOString(),
    deviceId: "attacker-1", orders: [{ key: `atk-${id.slice(0, 8)}-xxxx`, createdAt: new Date().toISOString(), localNumber: 1, items: [{ menuItemId: id, qty: 1 }], clientTotalPaise: 1 }],
  };
}

const SKIP = (url: string) => url.startsWith("/api/public") || url.startsWith("/api/webhooks") || ["/api/auth/login", "/api/auth/signup", "/api/health", "/api/meta", "/api/stream"].includes(url) || !url.startsWith("/api/");

beforeAll(async () => {
  env = await setup();
  const a = await signup(env.app, "attacker-cafe", "a@a.cafe");
  A = auth(a.token);
  await env.ctx.db.query("UPDATE tenants SET plan='pro'");
  await call("PATCH", "/api/tenant/modules", A, allModules);
  await seedMenu(env.app, a.token);
  await call("POST", "/api/staff", A, { name: "Kai", email: "k@a.cafe", password: "password123", role: "kitchen" });
  kitchenA = auth((await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug: "attacker-cafe", email: "k@a.cafe", password: "password123" } })).json().token);
  await seedB();
}, 120_000);
afterAll(async () => { await env.close(); });

describe("cross-restaurant sweep", () => {
  it("never lets one restaurant read or change another's data through any staff route", async () => {
    const routes = env.app.parosaRoutes.filter((r) => !SKIP(r.url));
    expect(routes.length).toBeGreaterThan(100);
    expect(bIds.length).toBeGreaterThan(30);
    const before = await snapshotB();
    const leaks: string[] = [];
    let requests = 0;
    for (const r of routes) {
      const params = [...r.url.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1]!);
      for (const id of bIds) {
        let url = r.url;
        for (const p of params) url = url.replace(`:${p}`, p === "platform" ? "swiggy" : id);
        if (r.method === "GET" || r.method === "DELETE") url += `?orderId=${id}&printerId=p-b-till&kind=receipt&from=2026-01-01&to=2026-12-31&format=tally&q=BSECRET&station=${id}`;
        const res = await call(r.method, url, A, r.method === "GET" || r.method === "DELETE" ? undefined : bodyWith(id));
        requests++;
        if (res.statusCode < 300) {
          const hit = [...MARKERS, ...bIds].find((x) => res.body.includes(x));
          if (hit) leaks.push(`${r.method} ${r.url} with ${id} answered ${res.statusCode} containing ${hit}`);
        }
        if (res.statusCode >= 500) leaks.push(`${r.method} ${r.url} with ${id} crashed: ${res.body.slice(0, 120)}`);
        if (!params.length && r.method === "GET") break; // the id is only in the query string; one try per id is enough below
      }
    }
    // the GET routes without path params still get every id in the query string
    for (const r of routes.filter((x) => x.method === "GET" && !x.url.includes(":"))) {
      for (const id of bIds) {
        const res = await call("GET", `${r.url}?orderId=${id}&printerId=p-b-till&kind=receipt&station=${id}`, A);
        requests++;
        if (res.statusCode < 300) {
          const hit = [...MARKERS, ...bIds].find((x) => res.body.includes(x));
          if (hit) leaks.push(`GET ${r.url}?…${id} answered ${res.statusCode} containing ${hit}`);
        }
      }
    }
    const after = await snapshotB();
    const changed = Object.keys(before).filter((k) => before[k] !== after[k]);
    expect({ leaks, changed }).toEqual({ leaks: [], changed: [] });
    expect(requests).toBeGreaterThan(3000);
  }, 600_000);

  it("never crashes on junk in ids, query strings or bodies", async () => {
    const junk = ["not-a-uuid", "' OR '1'='1", "1;DROP TABLE orders", "%00", "x".repeat(5000), "../../etc/passwd", "{{7*7}}"];
    const crashes: string[] = [];
    for (const r of env.app.parosaRoutes.filter((x) => !SKIP(x.url))) {
      for (const j of junk) {
        const url = r.url.replace(/:([A-Za-z]+)/g, () => encodeURIComponent(j)) + `?from=${encodeURIComponent(j)}&to=${encodeURIComponent(j)}&q=${encodeURIComponent(j)}&orderId=${encodeURIComponent(j)}&days=${encodeURIComponent(j)}`;
        const body = Object.fromEntries(Object.keys(bodyWith("x")).map((k) => [k, j]));
        const res = await call(r.method, url, A, r.method === "GET" || r.method === "DELETE" ? undefined : body);
        if (res.statusCode >= 500) crashes.push(`${r.method} ${r.url} with ${j.slice(0, 20)}: ${res.body.slice(0, 80)}`);
      }
    }
    expect(crashes).toEqual([]);
  }, 300_000);

  it("turns away every staff route without a login, or with a forged one", async () => {
    const forged = "Bearer " + Buffer.from('{"alg":"none"}').toString("base64url") + "." + Buffer.from(JSON.stringify({ sub: "x", tid: bTenant, role: "owner" })).toString("base64url") + ".";
    const open: string[] = [];
    for (const r of env.app.parosaRoutes.filter((x) => !SKIP(x.url))) {
      const url = r.url.replace(/:([A-Za-z]+)/g, (_, p) => (p === "platform" ? "swiggy" : bIds[0]!));
      for (const h of [undefined, { authorization: forged }, { authorization: "Bearer x.y.z" }]) {
        const res = await call(r.method, url, h, r.method === "GET" ? undefined : {});
        // 429: the rate limit answered first, which also refuses
        if (res.statusCode !== 401 && res.statusCode !== 429) open.push(`${r.method} ${r.url} -> ${res.statusCode}`);
      }
    }
    expect(open).toEqual([]);
  }, 120_000);

  it("keeps the kitchen login away from money, people and settings", async () => {
    // the kitchen may read suppliers and purchase orders to check deliveries in, but not change them
    const mustRefuse = env.app.parosaRoutes.filter((r) => !SKIP(r.url)).filter((r) =>
      /^\/api\/(tenant|staff|coupons|accounting|org|delivery|insights|reports|feedback|tips\/(payouts|summary)|customers\/:id\/adjust|offline\/sync|invoices$)/.test(r.url) ||
      (/^\/api\/inventory\/(suppliers|purchase-orders)/.test(r.url) && r.method !== "GET") ||
      (r.url.startsWith("/api/menu") && !r.url.endsWith("/availability") && r.method !== "GET") ||
      (r.url.startsWith("/api/tables") && r.method !== "GET") ||
      /\/payments$|\/loyalty$|\/whatsapp$|\/splits$|\/coupon$/.test(r.url) ||
      (r.url === "/api/hardware/drawer"),
    );
    const allowed: string[] = [];
    for (const r of mustRefuse) {
      const url = r.url.replace(/:([A-Za-z]+)/g, (_, p) => (p === "platform" ? "swiggy" : "00000000-0000-4000-8000-000000000000"));
      const res = await call(r.method, url, kitchenA, r.method === "GET" ? undefined : {});
      if (res.statusCode !== 403 && res.statusCode !== 429) allowed.push(`${r.method} ${r.url} -> ${res.statusCode}`);
    }
    expect(allowed).toEqual([]);
  }, 120_000);
});
