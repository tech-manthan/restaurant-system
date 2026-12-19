import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let h: Record<string, string>;
let other: Record<string, string>;
let m: Awaited<ReturnType<typeof seedMenu>>;
const PHONE = "98765 43210";
let paid: { order: { id: string; token: string } };

async function call(method: string, url: string, payload?: unknown, headers: Record<string, string> | undefined = h) {
  return env.app.inject({ method: method as "GET", url, headers, payload: payload as object });
}
const guest = (method: string, url: string, payload?: unknown) => call(method, url, payload, {});

async function guestOrder(extra: Record<string, unknown> = {}) {
  const r = await guest("POST", "/api/public/r/reward-cafe/orders", {
    tableToken: m.table.qr_token, items: [{ menuItemId: m.paneer.id, qty: 1 }], customerPhone: PHONE, customerName: "Ravi", ...extra,
  });
  return r;
}
async function payOnline(token: string) {
  const c = (await guest("POST", `/api/public/orders/${token}/pay`)).json();
  const sig = (await guest("POST", `/api/public/orders/${token}/pay/mock-complete`, { razorpay_order_id: c.providerOrderId })).json();
  const v = await guest("POST", `/api/public/orders/${token}/pay/verify`, sig);
  expect(v.statusCode).toBe(200);
  return v.json();
}

beforeAll(async () => {
  env = await setup();
  const { token } = await signup(env.app, "reward-cafe", "o@reward.cafe");
  h = auth(token);
  m = await seedMenu(env.app, token);
  await env.ctx.db.query("UPDATE tenants SET plan='pro'");
  other = auth((await signup(env.app, "other-cafe", "o@other.cafe")).token);
  await env.ctx.db.query("UPDATE tenants SET plan='pro' WHERE slug='other-cafe'");
});
afterAll(async () => { await env.close(); });

describe("coupons", () => {
  it("stays off until switched on", async () => {
    expect((await call("GET", "/api/coupons")).statusCode).toBe(403);
    expect((await guestOrder({ couponCode: "ANY" })).statusCode).toBe(400);
    const on = await call("PATCH", "/api/tenant/modules", { coupons: true, loyalty: true, feedback: true, whatsapp_bills: true });
    expect(on.statusCode).toBe(200);
  });

  it("checks coupon rules when they're made", async () => {
    const bad = await call("POST", "/api/coupons", { code: "BIG", kind: "percent", value: 20000 });
    expect(bad.statusCode).toBe(400);
    const ok = await call("POST", "/api/coupons", { code: "save10", kind: "percent", value: 1000, minOrderPaise: 20000, maxDiscountPaise: 5000 });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().code).toBe("SAVE10");
    expect((await call("POST", "/api/coupons", { code: "SAVE10", kind: "flat", value: 100 })).statusCode).toBe(409);
    // the merged coupon is checked as a whole on edit
    const edit = await call("PATCH", `/api/coupons/${ok.json().id}`, { value: 50000 });
    expect(edit.statusCode).toBe(400);
  });

  it("lets a guest check a code without saying whether hidden codes exist", async () => {
    await call("POST", "/api/coupons", { code: "STAFFONLY", kind: "flat", value: 10000, guestCanApply: false });
    expect((await guest("POST", "/api/public/r/reward-cafe/coupons/check", { code: "save10" })).json()).toMatchObject({ code: "SAVE10", kind: "percent" });
    const hidden = await guest("POST", "/api/public/r/reward-cafe/coupons/check", { code: "STAFFONLY" });
    const missing = await guest("POST", "/api/public/r/reward-cafe/coupons/check", { code: "NOPE" });
    expect(hidden.statusCode).toBe(400);
    expect(hidden.json().message).toBe(missing.json().message);
  });

  it("prices the discount on the server and charges GST on the discounted price", async () => {
    const r = await guestOrder({ couponCode: "save10", discountPaise: 99999, totalPaise: 1 });
    expect(r.statusCode).toBe(201);
    const o = r.json();
    expect(o.grossPaise).toBe(28000);
    expect(o.discountPaise).toBe(2800);
    expect(o.subtotalPaise).toBe(25200);
    expect(o.taxPaise).toBe(1260);
    expect(o.roundOffPaise).toBe(40);
    expect(o.totalPaise).toBe(26500);
    // the checkout asks for exactly the discounted amount
    const c = (await guest("POST", `/api/public/orders/${o.token}/pay`)).json();
    expect(c.amountPaise).toBe(26500);
  });

  it("refuses a staff-only code from a guest and a second coupon", async () => {
    expect((await guestOrder({ couponCode: "STAFFONLY" })).statusCode).toBe(400);
    const o = (await guestOrder({ couponCode: "SAVE10" })).json();
    const second = await guest("POST", `/api/public/orders/${o.token}/coupon`, { code: "STAFFONLY" });
    expect(second.statusCode).toBe(400);
    const staffSecond = await call("POST", `/api/orders/${o.id}/coupon`, { code: "STAFFONLY" });
    expect(staffSecond.statusCode).toBe(409);
    // staff can swap it
    expect((await call("DELETE", `/api/orders/${o.id}/coupon`)).json().discount_paise).toBe(0);
    expect((await call("POST", `/api/orders/${o.id}/coupon`, { code: "STAFFONLY" })).json().discount_paise).toBe(10000);
  });

  it("enforces the minimum order and the use limit", async () => {
    await call("POST", "/api/coupons", { code: "ONCE", kind: "flat", value: 1000, maxUses: 1 });
    const small = await guest("POST", "/api/public/r/reward-cafe/orders", { items: [{ menuItemId: m.lassi.id, qty: 1 }], couponCode: "SAVE10" });
    expect(small.statusCode).toBe(400);
    expect((await guestOrder({ couponCode: "ONCE" })).statusCode).toBe(201);
    expect((await guestOrder({ couponCode: "ONCE" })).json().message).toMatch(/used up/);
  });

  it("can't touch another restaurant's order", async () => {
    const o = (await guestOrder()).json();
    expect((await call("POST", `/api/orders/${o.id}/coupon`, { code: "SAVE10" }, other)).statusCode).toBe(403); // coupons off there
    await call("PATCH", "/api/tenant/modules", { coupons: true, loyalty: true }, other);
    expect((await call("POST", `/api/orders/${o.id}/coupon`, { code: "SAVE10" }, other)).statusCode).toBe(404);
    expect((await call("POST", `/api/orders/${o.id}/loyalty`, { points: 100, code: "123456" }, other)).statusCode).toBe(404);
    expect((await call("POST", `/api/orders/${o.id}/loyalty/code`, {}, other)).statusCode).toBe(404);
  });
});

describe("loyalty", () => {

  it("gives points once when an order is paid", async () => {
    const o = (await guestOrder({ couponCode: "SAVE10" })).json();
    paid = await payOnline(o.token);
    await payOnline(o.token).catch(() => undefined);
    const list = (await call("GET", "/api/customers?q=43210")).json();
    expect(list.customers).toHaveLength(1);
    // nobody has checked the number yet, so the points wait
    expect(list.customers[0]).toMatchObject({ phone: "919876543210", points: 0, pendingPoints: 26, verified: false, visits: 1 });
    const pub = (await guest("GET", `/api/public/orders/${o.token}`)).json();
    expect(pub.pointsEarned).toBe(26);
    expect(pub.phoneToVerify).toBe(true);
    const used = await env.ctx.db.query("SELECT status FROM coupon_redemptions WHERE order_id=$1", [o.id]);
    expect(used.rows[0].status).toBe("used");
  });

  it("lets staff redeem points within the rules and returns them on cancel", async () => {
    const cu = (await call("GET", "/api/customers?q=Ravi")).json().customers[0];
    await call("POST", `/api/customers/${cu.id}/adjust`, { points: 400, note: "Welcome bonus" });
    const o = (await call("POST", "/api/orders", { tableId: m.table.id, items: [{ menuItemId: m.paneer.id, qty: 1 }], customerPhone: PHONE })).json();
    const sent = await call("POST", `/api/orders/${o.id}/loyalty/code`, {});
    expect(sent.statusCode).toBe(200);
    const code = sent.json().devCode as string;
    expect((await call("POST", `/api/orders/${o.id}/loyalty`, { points: 50, code })).statusCode).toBe(400); // under the minimum
    expect((await call("POST", `/api/orders/${o.id}/loyalty`, { points: 5000, code })).statusCode).toBe(400); // more than they have
    const r = await call("POST", `/api/orders/${o.id}/loyalty`, { points: 200, code });
    expect(r.statusCode).toBe(200);
    expect(r.json().discount_paise).toBe(5000);
    expect((await call("GET", `/api/customers/${cu.id}`)).json().points).toBe(226);
    const cancel = await call("POST", `/api/orders/${o.id}/status`, { status: "cancelled" });
    expect(cancel.statusCode).toBe(200);
    expect((await call("GET", `/api/customers/${cu.id}`)).json().points).toBe(426);
    // cancelling twice doesn't give the points back twice
    await call("POST", `/api/orders/${o.id}/status`, { status: "cancelled" });
    expect((await call("GET", `/api/customers/${cu.id}`)).json().points).toBe(426);
  });

  it("only managers adjust points, and never below zero", async () => {
    const cu = (await call("GET", "/api/customers?q=Ravi")).json().customers[0];
    expect((await call("POST", `/api/customers/${cu.id}/adjust`, { points: -100000, note: "x" })).statusCode).toBe(400);
  });

  it("locks discounts once payment has started", async () => {
    const o = (await call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty: 1 }], customerPhone: PHONE })).json();
    await call("POST", `/api/orders/${o.id}/payments`, { method: "cash" });
    expect((await call("POST", `/api/orders/${o.id}/coupon`, { code: "SAVE10" })).statusCode).toBe(409);
    expect((await call("POST", `/api/orders/${o.id}/loyalty`, { points: 100, code: "123456" })).statusCode).toBe(409);
  });

  it("shows the discount on the invoice", async () => {
    const inv = (await guest("GET", `/api/public/orders/${paid.order.token}/invoice`)).json();
    expect(inv.data.totals.discountPaise).toBe(2800);
    expect(inv.data.discounts[0]).toMatchObject({ label: "Coupon SAVE10", amountPaise: 2800 });
  });
});

describe("feedback", () => {
  it("takes one rating after the meal and offers the review link to happy guests", async () => {
    await call("PATCH", "/api/tenant", { settings: { feedback: { reviewUrl: "https://g.page/r/test-cafe" } } });
    expect((await call("PATCH", "/api/tenant", { settings: { feedback: { reviewUrl: "javascript:alert(1)" } } })).statusCode).toBe(400);
    const fresh = (await guestOrder()).json();
    expect((await guest("POST", `/api/public/orders/${fresh.token}/feedback`, { rating: 5 })).statusCode).toBe(409);
    const tok = paid.order.token;
    expect((await guest("POST", `/api/public/orders/${tok}/feedback`, { rating: 9 })).statusCode).toBe(400);
    const f = await guest("POST", `/api/public/orders/${tok}/feedback`, { rating: 5, food: 4, comment: "<img src=x onerror=alert(1)>" });
    expect(f.statusCode).toBe(201);
    expect(f.json().reviewUrl).toBe("https://g.page/r/test-cafe");
    expect((await guest("POST", `/api/public/orders/${tok}/feedback`, { rating: 1 })).statusCode).toBe(409);
    const s = (await call("GET", "/api/feedback")).json();
    expect(s.summary).toMatchObject({ count: 1, rating: 5, food: 4 });
    expect(s.feedback[0].comment).toBe("<img src=x onerror=alert(1)>"); // stored as text; the web app never renders it as HTML
  });
});

describe("WhatsApp bills", () => {
  it("builds a wa.me link in link mode", async () => {
    const r = await call("POST", `/api/orders/${paid.order.id}/whatsapp`, {});
    expect(r.statusCode).toBe(200);
    expect(r.json().url).toMatch(/^https:\/\/wa\.me\/919876543210\?text=/);
    expect(decodeURIComponent(r.json().url)).toContain(`/o/${paid.order.token}/invoice`);
  });

  it("records a server send in cloud mode (mock on this server)", async () => {
    await call("PATCH", "/api/tenant", { settings: { whatsapp: { mode: "cloud" } } });
    const r = await call("POST", `/api/orders/${paid.order.id}/whatsapp`, {});
    expect(r.json()).toEqual({ mode: "cloud", sent: true });
    const log = await env.ctx.db.query("SELECT channel, status FROM message_log ORDER BY created_at");
    expect(log.rows.map((x) => `${x.channel}:${x.status}`)).toEqual(["whatsapp_link:opened", "whatsapp_cloud:sent"]);
  });

  it("asks for a number when there isn't one", async () => {
    const o = (await call("POST", "/api/orders", { items: [{ menuItemId: m.lassi.id, qty: 1 }] })).json();
    expect((await call("POST", `/api/orders/${o.id}/whatsapp`, {})).statusCode).toBe(400);
  });
});
