/**
 * One test for each finding of the security pass (see SECURITY.md), run against a local copy.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { hmacHex } from "../src/payments/razorpay";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let h: Record<string, string>;
let m: Awaited<ReturnType<typeof seedMenu>>;
const call = (method: string, url: string, headers?: Record<string, string>, payload?: unknown) =>
  env.app.inject({ method: method as "GET", url, headers, payload: payload as object });
const login = async (email: string, password = "password123", slug = "sec-cafe") =>
  env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug, email, password } });

let webDir = "";
beforeAll(async () => {
  webDir = mkdtempSync(path.join(tmpdir(), "parosa-web-"));
  writeFileSync(path.join(webDir, "index.html"), "<!doctype html><title>Parosa</title><div id=root></div>");
  env = await setup({ WEB_DIST: webDir, PUBLIC_URL: "https://pos.sec.cafe" });
  const { token } = await signup(env.app, "sec-cafe", "o@sec.cafe");
  h = auth(token);
  m = await seedMenu(env.app, token);
});
afterAll(async () => { await env.close(); });

describe("F1: logins end when the account changes", () => {
  it("a switched-off person is out at once", async () => {
    const s = (await call("POST", "/api/staff", h, { name: "Sam", email: "sam@sec.cafe", password: "password123", role: "cashier" })).json();
    const tok = auth((await login("sam@sec.cafe")).json().token);
    expect((await call("GET", "/api/orders", tok)).statusCode).toBe(200);
    await call("PATCH", `/api/staff/${s.id}`, h, { isActive: false });
    expect((await call("GET", "/api/orders", tok)).statusCode).toBe(401);
    expect((await call("GET", "/api/auth/me", tok)).statusCode).toBe(401);
  });

  it("a demoted manager loses manager rights at once", async () => {
    const s = (await call("POST", "/api/staff", h, { name: "Mo", email: "mo@sec.cafe", password: "password123", role: "manager" })).json();
    const tok = auth((await login("mo@sec.cafe")).json().token);
    expect((await call("GET", "/api/staff", tok)).statusCode).toBe(200);
    await call("PATCH", `/api/staff/${s.id}`, h, { role: "waiter" });
    expect((await call("GET", "/api/staff", tok)).statusCode).toBe(401);
    const fresh = auth((await login("mo@sec.cafe")).json().token);
    expect((await call("GET", "/api/staff", fresh)).statusCode).toBe(403);
    expect((await call("GET", "/api/orders", fresh)).statusCode).toBe(200);
  });

  it("a new password signs out every old login", async () => {
    const s = (await call("POST", "/api/staff", h, { name: "Pat", email: "pat@sec.cafe", password: "password123", role: "cashier" })).json();
    const old = auth((await login("pat@sec.cafe")).json().token);
    await call("PATCH", `/api/staff/${s.id}`, h, { password: "brand-new-pass" });
    expect((await call("GET", "/api/orders", old)).statusCode).toBe(401);
    expect((await login("pat@sec.cafe", "brand-new-pass")).statusCode).toBe(200);
  });

  it("a suspended restaurant's logins stop", async () => {
    const other = auth((await signup(env.app, "gone-cafe", "o@gone.cafe")).token);
    await env.ctx.db.query("UPDATE tenants SET status='suspended' WHERE slug='gone-cafe'");
    expect((await call("GET", "/api/orders", other)).statusCode).toBe(401);
  });
});

describe("F2: the live stream never carries a login in its address", () => {
  it("takes only a short ticket, and tickets and logins can't stand in for each other", async () => {
    const loginToken = h.authorization.slice(7);
    expect((await call("GET", `/api/stream?access_token=${loginToken}`)).statusCode).toBe(401);
    expect((await call("GET", `/api/stream?ticket=${loginToken}`)).statusCode).toBe(401);
    const { ticket } = (await call("POST", "/api/stream/ticket", h, {})).json();
    expect((await call("GET", "/api/orders", { authorization: `Bearer ${ticket}` })).statusCode).toBe(401);
  });
});

describe("F3: wrong passwords lock that login for a while", () => {
  it("locks after ten tries, even for the right password, and only that login", async () => {
    await call("POST", "/api/staff", h, { name: "Lee", email: "lee@sec.cafe", password: "password123", role: "waiter" });
    for (let i = 0; i < 10; i++) expect((await login("lee@sec.cafe", `wrong-${i}`)).statusCode).toBe(401);
    expect((await login("lee@sec.cafe")).statusCode).toBe(429);
    expect((await login("o@sec.cafe", "password123")).statusCode).toBe(200);
    await env.ctx.db.query("UPDATE login_failures SET failed_at = now() - interval '16 minutes'");
    expect((await login("lee@sec.cafe")).statusCode).toBe(200);
  });
});

describe("F4: browser protections", () => {
  it("serves pages with a content security policy and no framing", async () => {
    const page = await call("GET", "/r/sec-cafe");
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(page.headers["content-security-policy"]).toContain("script-src 'self' https://checkout.razorpay.com");
    expect(page.headers["x-frame-options"]).toBe("DENY");
    expect(page.headers["strict-transport-security"]).toContain("max-age=");
    expect(page.headers["referrer-policy"]).toBe("same-origin");
    const api = await call("GET", "/api/orders", h);
    expect(api.headers["cache-control"]).toBe("no-store");
    expect(api.headers["x-content-type-options"]).toBe("nosniff");
  });
});

describe("F5: picture links are https only", () => {
  it("refuses script, plain http and CSS-breaking links", async () => {
    for (const logoUrl of ["javascript:alert(1)", "http://x.com/l.png", "https://x.com/a.jpg), url(https://evil.example/t"]) {
      expect((await call("PATCH", "/api/tenant", h, { settings: { branding: { logoUrl } } })).statusCode).toBe(400);
    }
    expect((await call("PATCH", `/api/menu/items/${m.paneer.id}`, h, { imageUrl: "data:image/svg+xml,<svg onload=alert(1)>" })).statusCode).toBe(400);
    expect((await call("PATCH", "/api/tenant", h, { settings: { branding: { logoUrl: "https://cdn.sec.cafe/logo.png" } } })).statusCode).toBe(200);
  });
});

describe("F6: cancelling a paid bill", () => {
  it("is a manager's call, and marks the money as owed back", async () => {
    await call("POST", "/api/staff", h, { name: "Cy", email: "cy@sec.cafe", password: "password123", role: "cashier" });
    const cashier = auth((await login("cy@sec.cafe")).json().token);
    const o = (await call("POST", "/api/orders", cashier, { items: [{ menuItemId: m.lassi.id, qty: 1 }] })).json();
    await call("POST", `/api/orders/${o.id}/payments`, cashier, { method: "cash" });
    expect((await call("POST", `/api/orders/${o.id}/status`, cashier, { status: "cancelled" })).statusCode).toBe(403);
    const r = await call("POST", `/api/orders/${o.id}/status`, h, { status: "cancelled" });
    expect(r.json()).toMatchObject({ status: "cancelled", payment_status: "refunded" });
    // an unpaid order the cashier can still cancel
    const u = (await call("POST", "/api/orders", cashier, { items: [{ menuItemId: m.lassi.id, qty: 1 }] })).json();
    expect((await call("POST", `/api/orders/${u.id}/status`, cashier, { status: "cancelled" })).statusCode).toBe(200);
  });
});

describe("F7: the guest's bill link shows the bill, not internal ids", () => {
  it("leaves out the restaurant's and the order's ids", async () => {
    const g = (await call("POST", "/api/public/r/sec-cafe/orders", {}, { tableToken: m.table.qr_token, items: [{ menuItemId: m.lassi.id, qty: 1 }] })).json();
    const o = (await call("GET", "/api/orders", h)).json().orders.find((x: { public_token: string }) => x.public_token === g.token);
    await call("POST", `/api/orders/${o.id}/payments`, h, { method: "upi" });
    const inv = (await call("GET", `/api/public/orders/${g.token}/invoice`)).json();
    expect(inv.invoice_no).toBeTruthy();
    expect(inv).not.toHaveProperty("tenant_id");
    expect(inv).not.toHaveProperty("order_id");
    expect(JSON.stringify(inv)).not.toContain(o.tenant_id);
  });
});

describe("payment and webhook tampering", () => {
  async function guestCheckout() {
    const g = (await call("POST", "/api/public/r/sec-cafe/orders", {}, { tableToken: m.table.qr_token, items: [{ menuItemId: m.paneer.id, qty: 1, pricePaise: 1 }], totalPaise: 1 })).json();
    const c = (await call("POST", `/api/public/orders/${g.token}/pay`, {}, { amountPaise: 100 })).json();
    return { g, c };
  }
  const hook = (body: string, sig: string, slug = "sec-cafe") =>
    call("POST", `/api/webhooks/razorpay/${slug}`, { "content-type": "application/json", "x-razorpay-signature": sig }, body);

  it("prices from the menu whatever the guest sends", async () => {
    const { c } = await guestCheckout();
    expect(c.amountPaise).toBe(29400);
  });

  it("refuses a webhook with a changed amount, and a replay changes nothing", async () => {
    const { g, c } = await guestCheckout();
    const cheap = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_x", order_id: c.providerOrderId, amount: 100, status: "captured" } } } });
    expect((await hook(cheap, hmacHex("mock:test-secret-0123456789", cheap))).statusCode).toBe(400);
    expect((await call("GET", `/api/public/orders/${g.token}`)).json().order.paymentStatus).not.toBe("paid");
    const real = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_y", order_id: c.providerOrderId, amount: c.amountPaise, status: "captured" } } } });
    const sig = hmacHex("mock:test-secret-0123456789", real);
    expect((await hook(real, sig)).statusCode).toBe(200);
    expect((await hook(real, sig)).statusCode).toBe(200);
    const n = await env.ctx.db.query("SELECT count(*)::int AS n FROM payments WHERE provider_order_id=$1 AND status='captured'", [c.providerOrderId]);
    expect(n.rows[0].n).toBe(1);
    const inv = await env.ctx.db.query("SELECT count(*)::int AS n FROM invoices i JOIN orders o ON o.id=i.order_id WHERE o.public_token=$1", [g.token]);
    expect(inv.rows[0].n).toBe(1);
  });

  it("refuses an unsigned or wrongly signed webhook, and one sent to another restaurant", async () => {
    const { c } = await guestCheckout();
    const body = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_z", order_id: c.providerOrderId, amount: c.amountPaise, status: "captured" } } } });
    expect((await call("POST", "/api/webhooks/razorpay/sec-cafe", { "content-type": "application/json" }, body)).statusCode).toBe(403);
    expect((await hook(body, hmacHex("guessed-secret", body))).statusCode).toBe(403);
    await signup(env.app, "rival-cafe", "o@rival.cafe");
    const r = await hook(body, hmacHex("mock:test-secret-0123456789", body), "rival-cafe");
    expect(r.json()).toMatchObject({ ok: true, ignored: true });
  });
});

describe("injection probes", () => {
  it("treats SQL in addresses, searches and ids as plain text", async () => {
    for (const slug of ["x' OR '1'='1", "sec-cafe'--", "sec-cafe; DROP TABLE orders"]) {
      const r = await call("GET", `/api/public/r/${encodeURIComponent(slug)}/menu`);
      expect(r.statusCode).toBe(404);
    }
    expect((await call("GET", "/api/orders/1%20OR%201=1", h)).statusCode).toBe(400);
    expect((await call("GET", `/api/customers?q=${encodeURIComponent("%' OR 1=1 --")}`, h)).statusCode).toBeLessThan(500);
    expect((await call("GET", "/api/orders?status=placed'),('x", h)).statusCode).toBe(200);
    const stillThere = await env.ctx.db.query("SELECT count(*)::int AS n FROM orders");
    expect(stillThere.rows[0].n).toBeGreaterThan(0);
  });

  it("stores script in names as text for the browser to show as text", async () => {
    const r = await call("POST", "/api/menu/items", h, { name: "<img src=x onerror=alert(1)>", pricePaise: 100 });
    expect(r.statusCode).toBe(201);
    expect(r.headers["content-type"]).toContain("application/json");
  });
});

describe("QR codes and guest links", () => {
  it("can't be guessed: random 96-bit table codes, and lookups are rate limited", async () => {
    expect(m.table.qr_token.length).toBeGreaterThanOrEqual(16);
    let last = 0;
    for (let i = 0; i < 125; i++) last = (await call("GET", `/api/public/r/sec-cafe/tables/guess${i}xxxxxxxxxx`)).statusCode;
    expect(last).toBe(429);
  });
});
