/**
 * Tests for the three risks the first security review left open (SECURITY.md, R1 to R3).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { checkLicence, effectiveLicence, generateLicenceKeyPair, issueLease, issueLicence } from "../src/licence";
import { checkIn, currentLicence, instanceId } from "../src/licence-client";
import { makeCodeSender } from "../src/messaging";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";


// ---------------------------------------------------------------- R1 loyalty codes
describe("R1: loyalty points need a code sent to the guest's phone", () => {
  let env: TestEnv;
  let h: Record<string, string>;
  let other: Record<string, string>;
  let m: Awaited<ReturnType<typeof seedMenu>>;
  const call = (method: string, url: string, payload?: unknown, headers: Record<string, string> = h) =>
    env.app.inject({ method: method as "GET", url, headers, payload: payload as object });

  async function paidGuestOrder(phone: string) {
    const o = (await call("POST", "/api/public/r/code-cafe/orders", { tableToken: m.table.qr_token, items: [{ menuItemId: m.paneer.id, qty: 1 }], customerPhone: phone, customerName: "Ravi" }, {})).json();
    await call("POST", `/api/orders/${o.id}/payments`, { method: "cash" });
    return o as { id: string; token: string };
  }
  const tillOrder = async (phone: string) => (await call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty: 1 }], customerPhone: phone })).json() as { id: string };
  let earned = 0;
  const customer = async (q: string) => (await call("GET", `/api/customers?q=${q}`)).json().customers[0];

  beforeAll(async () => {
    env = await setup();
    h = auth((await signup(env.app, "code-cafe", "o@code.cafe")).token);
    m = await seedMenu(env.app, h.authorization.slice(7));
    other = auth((await signup(env.app, "code-other", "o@code.other")).token);
    await env.ctx.db.query("UPDATE tenants SET plan='pro'");
    await call("PATCH", "/api/tenant/modules", { loyalty: true });
    await call("PATCH", "/api/tenant/modules", { loyalty: true }, other);
    await call("PATCH", "/api/tenant", { settings: { loyalty: { minRedeemPoints: 1 } } });
  });
  afterAll(async () => { await env.close(); });

  it("keeps points on an unchecked number waiting, and can't spend them without the code", async () => {
    await paidGuestOrder("90000 00001");
    const cu = await customer("0000001");
    expect(cu).toMatchObject({ points: 0, verified: false });
    expect(cu.pendingPoints).toBeGreaterThan(20);
    earned = cu.pendingPoints;
    const o = await tillOrder("90000 00001");
    // no code at all, a made-up code, or no code sent yet
    expect((await call("POST", `/api/orders/${o.id}/loyalty`, { points: 10 })).statusCode).toBe(400);
    expect((await call("POST", `/api/orders/${o.id}/loyalty`, { points: 10, code: "123456" })).statusCode).toBe(400);
    expect((await customer("0000001")).pendingPoints).toBe(earned);
  });

  it("unlocks waiting points and lets the cashier use them once the guest gives the code", async () => {
    const o = await tillOrder("90000 00001");
    const code = (await call("POST", `/api/orders/${o.id}/loyalty/code`, {})).json().devCode as string;
    expect(code).toMatch(/^\d{6}$/);
    const r = await call("POST", `/api/orders/${o.id}/loyalty`, { points: 20, code });
    expect(r.statusCode).toBe(200);
    expect(await customer("0000001")).toMatchObject({ points: earned - 20, pendingPoints: 0, verified: true });
    // the same code can't be used again
    await call("DELETE", `/api/orders/${o.id}/loyalty`);
    expect((await call("POST", `/api/orders/${o.id}/loyalty`, { points: 5, code })).statusCode).toBe(400);
  });

  it("stores codes only as a keyed hash", async () => {
    const o = await tillOrder("90000 00002");
    const code = (await call("POST", `/api/orders/${o.id}/loyalty/code`, {})).json().devCode as string;
    const rows = await env.ctx.db.query("SELECT code_hash FROM loyalty_codes");
    expect(JSON.stringify(rows.rows)).not.toContain(code);
  });

  it("kills a code after five wrong tries, even if the right one comes next", async () => {
    const o = await tillOrder("90000 00003");
    const code = (await call("POST", `/api/orders/${o.id}/loyalty/code`, {})).json().devCode as string;
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) expect((await call("POST", `/api/orders/${o.id}/loyalty/verify`, { code: wrong })).statusCode).toBe(400);
    const last = await call("POST", `/api/orders/${o.id}/loyalty/verify`, { code });
    expect(last.statusCode).toBe(400);
    expect(last.json().message).toMatch(/run out/);
  });

  it("refuses an expired code", async () => {
    const o = await tillOrder("90000 00004");
    const code = (await call("POST", `/api/orders/${o.id}/loyalty/code`, {})).json().devCode as string;
    await env.ctx.db.query("UPDATE loyalty_codes SET expires_at = now() - interval '1 second'");
    expect((await call("POST", `/api/orders/${o.id}/loyalty/verify`, { code })).statusCode).toBe(400);
  });

  it("works only for the number it was sent to, and only in its own restaurant", async () => {
    const a = await tillOrder("90000 00005");
    const b = await tillOrder("90000 00006");
    const code = (await call("POST", `/api/orders/${a.id}/loyalty/code`, {})).json().devCode as string;
    expect((await call("POST", `/api/orders/${b.id}/loyalty/verify`, { code })).statusCode).toBe(400);
    const theirs = (await call("POST", "/api/orders", { items: [{ menuItemId: (await call("POST", "/api/menu/items", { name: "Chai", pricePaise: 2000 }, other)).json().id, qty: 1 }], customerPhone: "90000 00005" }, other)).json();
    expect((await call("POST", `/api/orders/${theirs.id}/loyalty/verify`, { code }, other)).statusCode).toBe(400);
    expect((await call("POST", `/api/orders/${a.id}/loyalty/verify`, { code })).statusCode).toBe(200);
  });

  it("limits how many codes one number can be sent", async () => {
    const o = await tillOrder("90000 00007");
    for (let i = 0; i < 3; i++) expect((await call("POST", `/api/orders/${o.id}/loyalty/code`, {})).statusCode).toBe(200);
    expect((await call("POST", `/api/orders/${o.id}/loyalty/code`, {})).statusCode).toBe(429);
  });

  it("lets a guest check their own number from their order page", async () => {
    const o = await paidGuestOrder("90000 00008");
    const view = (await call("GET", `/api/public/orders/${o.token}`, undefined, {})).json();
    expect(view.phoneToVerify).toBe(true);
    const code = (await call("POST", `/api/public/orders/${o.token}/loyalty/code`, {}, {})).json().devCode as string;
    const r = await call("POST", `/api/public/orders/${o.token}/loyalty/verify`, { code }, {});
    expect(r.json()).toMatchObject({ verified: true, points: earned });
    expect((await call("GET", `/api/public/orders/${o.token}`, undefined, {})).json().phoneToVerify).toBe(false);
  });

  it("never shows the code on a live server, and refuses to fake sending it", async () => {
    const send = makeCodeSender(loadConfig({ NODE_ENV: "production", APP_SECRET: "x".repeat(40), PAYMENTS_MODE: "razorpay" } as NodeJS.ProcessEnv));
    expect(await send("919000000009", "123456", "Cafe")).toMatchObject({ ok: false });
    let sent: unknown;
    const http = makeCodeSender(
      loadConfig({ NODE_ENV: "production", APP_SECRET: "x".repeat(40), PAYMENTS_MODE: "razorpay", OTP_MODE: "http", OTP_HTTP_URL: "https://sms.example/send", OTP_HTTP_TOKEN: "t" } as NodeJS.ProcessEnv),
      (async (_u: unknown, init: { body: string }) => { sent = JSON.parse(init.body); return new Response("{}", { status: 200 }); }) as unknown as typeof fetch,
    );
    const r = await http("919000000009", "654321", "Cafe");
    expect(r).toEqual({ ok: true });
    expect(sent).toMatchObject({ to: "919000000009" });
    expect((sent as { text: string }).text).toContain("654321");
  });
});

// ---------------------------------------------------------------- R2 offline backdating
describe("R2: offline bills must fit the time the device was offline", () => {
  let env: TestEnv;
  let h: Record<string, string>;
  let cashier: Record<string, string>;
  let m: Awaited<ReturnType<typeof seedMenu>>;
  let n = 0;
  const call = (method: string, url: string, payload?: unknown, headers: Record<string, string> = h) =>
    env.app.inject({ method: method as "GET", url, headers, payload: payload as object });
  const bundle = async (dev = "till-a", headers = cashier) => (await call("GET", `/api/offline/bundle?deviceId=${dev}`, undefined, headers)).json().pass as string;
  const bill = (pass: string | undefined, over: Record<string, unknown> = {}) => ({
    key: `k-${Date.now()}-${++n}`, createdAt: new Date(Date.now() - 60_000).toISOString(), localNumber: n,
    items: [{ menuItemId: m.paneer.id, qty: 1 }], clientTotalPaise: 29400, paidBy: "cash", served: true, pass, ...over,
  });
  const sync = async (orders: unknown[], dev = "till-a", headers = cashier) => (await call("POST", "/api/offline/sync", { deviceId: dev, orders }, headers)).json().results;
  const reasons = async (orderId: string) => {
    const r = await env.ctx.db.query("SELECT offline_review, offline_meta FROM orders WHERE id=$1", [orderId]);
    return { review: r.rows[0].offline_review as string | null, reasons: (r.rows[0].offline_meta.reasons ?? []) as string[] };
  };

  beforeAll(async () => {
    env = await setup();
    h = auth((await signup(env.app, "till-cafe", "o@till.cafe")).token);
    m = await seedMenu(env.app, h.authorization.slice(7));
    await env.ctx.db.query("UPDATE tenants SET plan='pro'");
    await call("PATCH", "/api/tenant/modules", { offline_billing: true });
    await call("POST", "/api/staff", { name: "Cas", email: "c@till.cafe", password: "password123", role: "cashier" });
    cashier = auth((await call("POST", "/api/auth/login", { slug: "till-cafe", email: "c@till.cafe", password: "password123" }, {})).json().token);
  });
  afterAll(async () => { await env.close(); });

  it("takes a bill made while the device's pass was current", async () => {
    const pass = await bundle();
    const [r] = await sync([bill(pass)]);
    expect(r).toMatchObject({ ok: true, review: false });
    expect((await reasons(r.orderId)).review).toBeNull();
  });

  it("holds a bill dated before the device last checked in", async () => {
    const pass = await bundle();
    const [r] = await sync([bill(pass, { createdAt: new Date(Date.now() - 3 * 3600_000).toISOString() })]);
    expect(r).toMatchObject({ ok: true, review: true });
    expect((await reasons(r.orderId)).reasons).toContain("before_pass");
  });

  it("holds a bill made with an old pass after the device had checked in again", async () => {
    await env.ctx.db.query("DELETE FROM offline_passes");
    const old = await bundle();
    await env.ctx.db.query("UPDATE offline_passes SET issued_at = issued_at - interval '3 hours'");
    await bundle(); // the device checks in again, two hours ago
    await env.ctx.db.query("UPDATE offline_passes SET issued_at = issued_at - interval '2 hours' WHERE issued_at > now() - interval '1 hour'");
    const [r] = await sync([bill(old)]);
    expect((await reasons(r.orderId)).reasons).toContain("superseded");
  });

  it("holds a bill made without a pass, or synced long after it was made", async () => {
    const [a] = await sync([bill(undefined)]);
    expect((await reasons(a.orderId)).reasons).toContain("no_pass");
    const pass = await bundle();
    await env.ctx.db.query("UPDATE offline_passes SET issued_at = issued_at - interval '6 hours'");
    const [b] = await sync([bill(pass, { createdAt: new Date(Date.now() - 5 * 3600_000).toISOString() })]);
    expect((await reasons(b.orderId)).reasons).toContain("late_sync");
  });

  it("refuses a forged pass, or another device's", async () => {
    const pass = await bundle("till-b");
    const [a] = await sync([bill(pass)], "till-a");
    expect(a).toMatchObject({ ok: false });
    expect(a.error).toMatch(/another device/);
    const [b] = await sync([bill(`${pass.slice(0, -4)}AAAA`)]);
    expect(b.error).toMatch(/isn't valid/);
  });

  it("spots missing or reused bill numbers from one device", async () => {
    const pass = await bundle("till-c");
    const first = bill(pass, { localNumber: 1 });
    const [a] = await sync([first], "till-c");
    expect(a.review).toBe(false);
    const [gap] = await sync([bill(pass, { localNumber: 4 })], "till-c");
    expect((await reasons(gap.orderId)).reasons).toContain("number_gap");
    const [reused] = await sync([bill(pass, { localNumber: 4 })], "till-c");
    expect((await reasons(reused.orderId)).reasons).toContain("number_reused");
  });

  it("lets only a manager approve or reject a held bill, and a rejected paid bill leaves the sales", async () => {
    const [r] = await sync([bill(undefined)]);
    const list = (await call("GET", "/api/offline/review")).json().bills;
    const row = list.find((b: { orderId: string }) => b.orderId === r.orderId);
    expect(row.reasons[0]).toMatchObject({ key: "no_pass" });
    expect((await call("GET", "/api/offline/review", undefined, cashier)).statusCode).toBe(403);
    expect((await call("POST", `/api/offline/review/${r.orderId}`, { decision: "approve" }, cashier)).statusCode).toBe(403);
    const rej = await call("POST", `/api/offline/review/${r.orderId}`, { decision: "reject", note: "No such sale" });
    expect(rej.json()).toMatchObject({ review: "rejected", status: "cancelled", paymentStatus: "refunded" });
    expect((await call("POST", `/api/offline/review/${r.orderId}`, { decision: "approve" })).statusCode).toBe(409);
    const [ok] = await sync([bill(undefined)]);
    expect((await call("POST", `/api/offline/review/${ok.orderId}`, { decision: "approve" })).json()).toMatchObject({ review: "approved", status: "completed" });
  });
});

// ---------------------------------------------------------------- R3 licence check-in
describe("R3: online licences check in with the licence server", () => {
  const kp = generateLicenceKeyPair();
  let vendor: TestEnv;
  let install: TestEnv;
  const toVendor = (async (url: string | URL, init: { body: string }) => {
    const r = await vendor.app.inject({ method: "POST", url: new URL(String(url)).pathname, payload: JSON.parse(init.body) });
    return new Response(r.body, { status: r.statusCode, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const key = (over: Record<string, unknown> = {}) =>
    issueLicence({ id: `lic_${Math.random().toString(16).slice(2)}`, online: true, licensee: "Spice Route", maxTenants: 2, issuedAt: new Date().toISOString(), ...over }, kp.privateKey);
  const installCfg = (licence: string) =>
    ({ ...install.ctx.cfg, DEPLOY_MODE: "selfhost" as const, LICENSE_KEY: licence, LICENSE_PUBLIC_KEY: kp.publicKey, LICENSE_SERVER_URL: "https://licensing.parosa.example" });

  beforeAll(async () => {
    vendor = await setup({ LICENSING_PRIVATE_KEY: kp.privateKey });
    install = await setup();
  });
  afterAll(async () => { await vendor.close(); await install.close(); });

  it("doesn't count an online licence until the install has checked in", async () => {
    const lic = key();
    const cfg = installCfg(lic);
    expect(checkLicence(lic, kp.publicKey).valid).toBe(true);
    expect((await currentLicence(cfg, install.ctx.db)).valid).toBe(false);
    expect(await checkIn(cfg, install.ctx.db, toVendor)).toEqual({ ok: true });
    const now = await currentLicence(cfg, install.ctx.db);
    expect(now).toMatchObject({ valid: true, payload: { licensee: "Spice Route" } });
    expect(new Date(now.leaseExpiresAt!).getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
  });

  it("refuses the same key on a second server", async () => {
    const lic = key();
    const one = await vendor.app.inject({ method: "POST", url: "/api/licensing/checkin", payload: { licence: lic, instanceId: "a".repeat(32), tenantCount: 1 } });
    expect(one.statusCode).toBe(200);
    const two = await vendor.app.inject({ method: "POST", url: "/api/licensing/checkin", payload: { licence: lic, instanceId: "b".repeat(32), tenantCount: 1 } });
    expect(two.statusCode).toBe(403);
    expect(two.json().message).toMatch(/another server/);
    // the first server keeps checking in fine
    expect((await vendor.app.inject({ method: "POST", url: "/api/licensing/checkin", payload: { licence: lic, instanceId: "a".repeat(32), tenantCount: 1 } })).statusCode).toBe(200);
  });

  it("refuses an install that runs more restaurants than it paid for", async () => {
    const r = await vendor.app.inject({ method: "POST", url: "/api/licensing/checkin", payload: { licence: key(), instanceId: "c".repeat(32), tenantCount: 5 } });
    expect(r.statusCode).toBe(403);
  });

  it("stops a withdrawn licence at its next check-in", async () => {
    const lic = key();
    const cfg = installCfg(lic);
    await install.ctx.db.query("DELETE FROM install_meta WHERE key='lease'");
    expect((await checkIn(cfg, install.ctx.db, toVendor)).ok).toBe(true);
    expect((await currentLicence(cfg, install.ctx.db)).valid).toBe(true);
    const id = JSON.parse(Buffer.from(lic.split(".")[0]!, "base64url").toString()).id;
    await vendor.ctx.db.query("INSERT INTO licence_revocations (licence_id, reason) VALUES ($1,'refund')", [id]);
    expect((await checkIn(cfg, install.ctx.db, toVendor)).ok).toBe(false);
    expect((await currentLicence(cfg, install.ctx.db)).valid).toBe(false);
  });

  it("keeps working through a short outage, but not past the lease", async () => {
    const lic = key();
    const cfg = installCfg(lic);
    await checkIn(cfg, install.ctx.db, toVendor);
    const down = (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch;
    expect((await checkIn(cfg, install.ctx.db, down)).ok).toBe(false);
    expect((await currentLicence(cfg, install.ctx.db)).valid).toBe(true);
    expect((await currentLicence(cfg, install.ctx.db, new Date(Date.now() + 8 * 86_400_000))).valid).toBe(false);
  });

  it("won't take a lease that isn't signed by Parosa, is for another install, or is passed off as a licence", async () => {
    const lic = key();
    const base = checkLicence(lic, kp.publicKey);
    const id = JSON.parse(Buffer.from(lic.split(".")[0]!, "base64url").toString()).id as string;
    const mine = await instanceId(install.ctx.db);
    const terms = { licenceId: id, licensee: "x", maxTenants: 99, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
    const fake = issueLease({ ...terms, instanceId: mine }, generateLicenceKeyPair().privateKey);
    expect(effectiveLicence(base, fake, kp.publicKey, mine).valid).toBe(false);
    const elsewhere = issueLease({ ...terms, instanceId: "d".repeat(32) }, kp.privateKey);
    expect(effectiveLicence(base, elsewhere, kp.publicKey, mine).valid).toBe(false);
    const real = issueLease({ ...terms, instanceId: mine }, kp.privateKey);
    // the lease can only narrow what the key allows
    expect(effectiveLicence(base, real, kp.publicKey, mine).payload?.maxTenants).toBe(2);
    expect(checkLicence(real, kp.publicKey).valid).toBe(false);
  });

  it("is only served by the licence server", async () => {
    expect((await install.app.inject({ method: "POST", url: "/api/licensing/checkin", payload: {} })).statusCode).toBe(404);
  });
});
