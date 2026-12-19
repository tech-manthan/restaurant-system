/**
 * Second security review (SECURITY.md, round two). Each test is an attack that worked, or
 * nearly worked, before its fix, plus the attacks that were tried and held.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SignJWT } from "jose";
import { loadConfig, trustProxySetting } from "../src/config";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let h: Record<string, string>;
let manager: Record<string, string>;
let cashier: Record<string, string>;
let m: Awaited<ReturnType<typeof seedMenu>>;
const call = (method: string, url: string, payload?: unknown, headers: Record<string, string> = h) =>
  env.app.inject({ method: method as "GET", url, headers, payload: payload as object });
let addr = 0;
// each login from its own address, so the per-address limit on logins doesn't get in the way
const login = async (email: string, password = "password123") =>
  env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug: "round-two", email, password }, remoteAddress: `198.51.100.${++addr % 250}` });

beforeAll(async () => {
  env = await setup();
  h = auth((await signup(env.app, "round-two", "o@round.two")).token);
  m = await seedMenu(env.app, h.authorization.slice(7));
  await env.ctx.db.query("UPDATE tenants SET plan='pro'");
  await call("PATCH", "/api/tenant/modules", { coupons: true, loyalty: true, split_bills: true, staff_shifts: true, reports: true, multi_outlet: true });
  await call("POST", "/api/staff", { name: "Mia", email: "m@round.two", password: "password123", role: "manager" });
  await call("POST", "/api/staff", { name: "Max", email: "m2@round.two", password: "password123", role: "manager" });
  await call("POST", "/api/staff", { name: "Cas", email: "c@round.two", password: "password123", role: "cashier" });
  manager = auth((await login("m@round.two")).json().token);
  cashier = auth((await login("c@round.two")).json().token);
});
afterAll(async () => { await env.close(); });

describe("S1: one giant bill could break the day's reports", () => {
  it("refuses a bill over ₹1 crore", async () => {
    const big = await call("POST", "/api/menu/items", { categoryId: m.cat.id, name: "Banquet", pricePaise: 10_000_000 });
    const r = await call("POST", "/api/orders", { items: [{ menuItemId: big.json().id, qty: 99 }] }, cashier);
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toMatch(/too large/);
  });

  it("adds up a year of big sales without running out of digits", async () => {
    for (let i = 0; i < 3; i++) {
      const id = (await call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty: 1 }] })).json().id;
      await env.ctx.db.query("UPDATE orders SET total_paise = 900000000, payment_status='paid' WHERE id=$1", [id]);
    }
    const today = new Date().toISOString().slice(0, 10);
    const r = await call("GET", `/api/reports/summary?from=${today}&to=${today}`);
    expect(r.statusCode).toBe(200);
    expect(r.json().totals.sales_paise).toBeGreaterThan(2 ** 31);
  });

  it("caps a report at one year", async () => {
    expect((await call("GET", "/api/reports/summary?from=1900-01-01&to=2999-01-01")).statusCode).toBe(400);
  });

  it("charges each add-on once, however many times it is sent", async () => {
    const r = await call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty: 1, addonIds: ["cheese", "cheese", "cheese"] }] });
    const one = await call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty: 1, addonIds: ["cheese"] }] });
    expect(r.json().total_paise).toBe(one.json().total_paise);
  });
});

describe("S2: a cashier could record made-up tips that the payout then pays from the till", () => {
  it("needs a manager for a tip over the limit", async () => {
    expect((await call("POST", "/api/tips", { amountPaise: 10_000_000, method: "card" }, cashier)).statusCode).toBe(403);
    expect((await call("POST", "/api/tips", { amountPaise: 5000, method: "cash" }, cashier)).statusCode).toBe(201);
    expect((await call("POST", "/api/tips", { amountPaise: 500_000, method: "card" }, manager)).statusCode).toBe(201);
  });

  it("never pays the same tips twice when two payouts run at once", async () => {
    await env.ctx.db.query("UPDATE tips SET payout_id=NULL");
    const uid = (await env.ctx.db.query("SELECT id FROM users WHERE email='c@round.two'")).rows[0].id;
    await env.ctx.db.query("INSERT INTO attendance (tenant_id, user_id, clock_in_at, clock_out_at) SELECT tenant_id, $1, now() - interval '3 hours', now() - interval '1 hour' FROM users WHERE id=$1", [uid]);
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 86_400_000).toISOString();
    const rs = await Promise.all(Array.from({ length: 5 }, () => call("POST", "/api/tips/payouts", { from, to })));
    expect(rs.filter((r) => r.statusCode === 201).length).toBe(1);
    const p = await env.ctx.db.query("SELECT count(*)::int n FROM tip_payouts");
    expect(p.rows[0].n).toBe(1);
  });
});

describe("S3: bursts of requests sent at the same moment got past the limits", () => {
  it("counts every login try in a burst", async () => {
    const rs = await Promise.all(Array.from({ length: 40 }, () => login("m2@round.two", "wrong-password")));
    const tried = rs.filter((r) => r.statusCode === 401).length;
    expect(tried).toBeLessThanOrEqual(10);
    // and a lock doesn't last for ever: refused tries don't stretch it
    const rows = await env.ctx.db.query("SELECT count(*)::int n FROM login_failures WHERE email='m2@round.two'");
    expect(rows.rows[0].n).toBeLessThanOrEqual(10);
    await env.ctx.db.query("DELETE FROM login_failures");
  });

  it("sends a number no more than three codes, however many requests arrive at once", async () => {
    const o = (await call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty: 1 }], customerPhone: "9000011111" })).json();
    const rs = await Promise.all(Array.from({ length: 12 }, () => call("POST", `/api/orders/${o.id}/loyalty/code`, {})));
    expect(rs.filter((r) => r.statusCode === 200).length).toBe(3);
  });

  it("holds the races that were already guarded: one payment, one coupon use, one split payment", async () => {
    const o = (await call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty: 1 }] })).json();
    const pays = await Promise.all(Array.from({ length: 10 }, () => call("POST", `/api/orders/${o.id}/payments`, { method: "cash" })));
    expect(pays.filter((r) => r.statusCode === 200).length).toBe(1);
    expect((await env.ctx.db.query("SELECT count(*)::int n FROM invoices WHERE order_id=$1", [o.id])).rows[0].n).toBe(1);

    await call("POST", "/api/coupons", { code: "ONCE2", kind: "flat", value: 1000, maxUses: 1 });
    const os = await Promise.all(Array.from({ length: 8 }, () => call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty: 1 }] })));
    const cs = await Promise.all(os.map((x) => call("POST", `/api/orders/${x.json().id}/coupon`, { code: "ONCE2" })));
    expect(cs.filter((r) => r.statusCode === 200).length).toBe(1);

    const s = (await call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty: 2 }] })).json();
    const split = (await call("PUT", `/api/orders/${s.id}/splits`, { mode: "equal", parts: 2 })).json().splits[0].id;
    const sp = await Promise.all(Array.from({ length: 6 }, () => call("POST", `/api/orders/${s.id}/payments`, { method: "cash", splitId: split })));
    expect(sp.filter((r) => r.statusCode === 200).length).toBe(1);
  });
});

describe("S4: a restaurant that joined a group became an owner of the whole group", () => {
  it("lets the joining owner hand over their restaurant without seeing the others", async () => {
    await call("POST", "/api/org", { name: "Round Group" });
    const code = (await call("POST", "/api/org/join-codes")).json().code;
    const j = auth((await signup(env.app, "joiner-two", "o@joiner.two")).token);
    await env.ctx.db.query("UPDATE tenants SET plan='pro' WHERE slug='joiner-two'");
    await call("PATCH", "/api/tenant/modules", { multi_outlet: true }, j);
    expect((await call("POST", "/api/org/join", { code }, j)).statusCode).toBe(200);
    const today = new Date().toISOString().slice(0, 10);
    expect((await call("GET", `/api/org/summary?from=${today}&to=${today}`, undefined, j)).statusCode).toBe(403);
    expect((await call("POST", "/api/org/join-codes", {}, j)).statusCode).toBe(403);
    const mine = (await env.ctx.db.query("SELECT id FROM tenants WHERE slug='round-two'")).rows[0].id;
    expect((await call("DELETE", `/api/org/outlets/${mine}`, undefined, j)).statusCode).toBe(403);
    // the group's owner still runs the joined restaurant
    const outlets = (await call("GET", "/api/org")).json().outlets;
    expect(outlets.map((o: { slug: string }) => o.slug)).toContain("joiner-two");
    const joinerId = outlets.find((o: { slug: string }) => o.slug === "joiner-two").id;
    expect((await call("POST", `/api/org/switch/${joinerId}`, {})).statusCode).toBe(200);
    // and the joined restaurant's owner can take it back out, which ends the group's logins there
    expect((await call("POST", "/api/org/leave", {}, j)).statusCode).toBe(200);
    expect((await call("GET", "/api/org")).json().outlets.map((o: { slug: string }) => o.slug)).not.toContain("joiner-two");
    const copies = await env.ctx.db.query("SELECT is_active FROM users u JOIN tenants t ON t.id=u.tenant_id WHERE t.slug='joiner-two' AND u.email='o@round.two'");
    expect(copies.rows[0].is_active).toBe(false);
    expect((await call("POST", "/api/org/leave", {})).statusCode).toBe(409);
  });
});

describe("S5: one manager could take over another manager's login", () => {
  it("leaves managers' accounts to the owner", async () => {
    const other = (await call("GET", "/api/staff")).json().staff.find((s: { email: string }) => s.email === "m2@round.two");
    expect((await call("PATCH", `/api/staff/${other.id}`, { password: "taken-over-1" }, manager)).statusCode).toBe(403);
    expect((await call("POST", "/api/staff", { name: "New", email: "n@round.two", password: "password123", role: "manager" }, manager)).statusCode).toBe(403);
    const cas = (await call("GET", "/api/staff")).json().staff.find((s: { email: string }) => s.email === "c@round.two");
    expect((await call("PATCH", `/api/staff/${cas.id}`, { role: "manager" }, manager)).statusCode).toBe(403);
    // still fine: a manager looks after the people under them, and the owner after managers
    expect((await call("PATCH", `/api/staff/${cas.id}`, { name: "Cas B" }, manager)).statusCode).toBe(200);
    expect((await call("PATCH", `/api/staff/${other.id}`, { name: "Max B" })).statusCode).toBe(200);
  });
});

describe("S6: a stolen login had no way to be ended early", () => {
  it("signs a person out on every device", async () => {
    const t1 = auth((await login("c@round.two")).json().token);
    const t2 = auth((await login("c@round.two")).json().token);
    expect((await call("POST", "/api/auth/sign-out-everywhere", {}, t1)).statusCode).toBe(200);
    expect((await call("GET", "/api/auth/me", undefined, t1)).statusCode).toBe(401);
    expect((await call("GET", "/api/auth/me", undefined, t2)).statusCode).toBe(401);
    cashier = auth((await login("c@round.two")).json().token);
  });
});

describe("S7: a fake X-Forwarded-For header slipped past every rate limit", () => {
  it("ignores the header unless a proxy is named", async () => {
    const tok = (await env.ctx.db.query("SELECT qr_token FROM dining_tables LIMIT 1")).rows[0].qr_token;
    let limited = false;
    for (let i = 0; i < 130 && !limited; i++) {
      const r = await env.app.inject({ url: `/api/public/r/round-two/tables/${tok}`, headers: { "x-forwarded-for": `203.0.113.${i % 250}` } });
      if (r.statusCode === 429) limited = true;
    }
    expect(limited).toBe(true);
  });

  it("refuses to trust everyone, and takes a hop count or addresses", () => {
    expect(() => loadConfig({ TRUST_PROXY: "true" } as NodeJS.ProcessEnv)).toThrow(/fake their address/);
    expect(trustProxySetting("false")).toBe(false);
    expect(trustProxySetting("10.0.0.0/8, loopback")).toEqual(["10.0.0.0/8", "loopback"]);
    const hop = trustProxySetting("1") as (a: string, i: number) => boolean;
    expect([hop("x", 0), hop("x", 1)]).toEqual([true, false]);
  });
});

describe("S8: an open live screen per request let one address hold the server's connections", () => {
  it("limits how many live streams one address keeps open", async () => {
    await env.app.listen({ port: 0, host: "127.0.0.1" });
    const addr = env.app.server.address() as { port: number };
    const token = (await env.ctx.db.query("SELECT public_token FROM orders LIMIT 1")).rows[0].public_token;
    const ctl = new AbortController();
    const codes: number[] = [];
    for (let i = 0; i < 32; i++) {
      const r = await fetch(`http://127.0.0.1:${addr.port}/api/public/orders/${token}/stream`, { signal: ctl.signal }).catch(() => null);
      codes.push(r?.status ?? 0);
    }
    ctl.abort();
    expect(codes.filter((c) => c === 200).length).toBe(30);
    expect(codes.filter((c) => c === 429).length).toBe(2);
  });
});

describe("attacks that held", () => {
  it("token tricks: alg none, a guessed default secret, a stream ticket or offline pass as a login, a huge token", async () => {
    const [head, body] = h.authorization.slice(7).split(".");
    void head;
    const claims = JSON.parse(Buffer.from(body!, "base64url").toString());
    const none = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify({ ...claims, role: "owner" })).toString("base64url")}.`;
    const guessed = await new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).sign(new TextEncoder().encode("rs-jwt:dev-only-secret-change-me-please"));
    const ticket = (await call("POST", "/api/stream/ticket", {})).json().ticket;
    for (const tok of [none, guessed, ticket, "a".repeat(100_000)]) expect((await call("GET", "/api/auth/me", undefined, { authorization: `Bearer ${tok}` })).statusCode).toBe(401);
  });

  it("logic tricks: zero, negative and part quantities, client prices, deeply nested JSON", async () => {
    for (const qty of [0, -1, 1.5]) expect((await call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty }] })).statusCode).toBe(400);
    const r = await call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty: 1, unitPricePaise: 1 }], totalPaise: 1, payment_status: "paid" });
    expect(r.json()).toMatchObject({ total_paise: 29400, payment_status: "unpaid" });
    const deep = "[".repeat(5000) + "]".repeat(5000);
    expect((await env.app.inject({ method: "POST", url: "/api/orders", headers: { ...h, "content-type": "application/json" }, payload: deep })).statusCode).toBe(400);
  });

  it("mass assignment: extra fields on writes are dropped", async () => {
    await call("PATCH", "/api/tenant", { name: "Round Two", plan: "enterprise", status: "suspended", settings: { nope: 1 } });
    const t = (await env.ctx.db.query("SELECT plan, status, settings ? 'nope' AS nope FROM tenants WHERE slug='round-two'")).rows[0];
    expect(t).toEqual({ plan: "pro", status: "active", nope: false });
    const s = await call("POST", "/api/staff", { name: "Q", email: "q@round.two", password: "password123", role: "waiter", token_version: -5, tenant_id: "x" });
    expect(s.json().role).toBe("waiter");
    const v = (await env.ctx.db.query("SELECT token_version, tenant_id FROM users WHERE email='q@round.two'")).rows[0];
    expect(v.token_version).toBe(0);
  });
});
