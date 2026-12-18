import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
beforeAll(async () => { env = await setup(); });
afterAll(async () => { await env.close(); });

describe("accounts and tenancy", () => {
  it("signs up a restaurant and its owner, then signs in", async () => {
    const { token } = await signup(env.app, "dosa-den", "a@dosa.den");
    const me = (await env.app.inject({ url: "/api/auth/me", headers: auth(token) })).json();
    expect(me.user.role).toBe("owner");
    expect(me.tenant.slug).toBe("dosa-den");
    expect(me.tenant.modules).toContain("qr_ordering");

    const login = await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug: "dosa-den", email: "A@dosa.den", password: "password123" } });
    expect(login.statusCode).toBe(200);
  });

  it("rejects a wrong password with a generic message", async () => {
    const r = await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug: "dosa-den", email: "a@dosa.den", password: "nope-nope" } });
    expect(r.statusCode).toBe(401);
    expect(r.json().message).toMatch(/wrong/);
  });

  it("refuses a taken or reserved web address", async () => {
    const taken = await env.app.inject({ method: "POST", url: "/api/auth/signup", payload: { restaurantName: "Xyz", slug: "dosa-den", ownerName: "B", email: "b@example.com", password: "password123" } });
    expect(taken.statusCode).toBe(409);
    const reserved = await env.app.inject({ method: "POST", url: "/api/auth/signup", payload: { restaurantName: "Xyz", slug: "admin", ownerName: "B", email: "b@example.com", password: "password123" } });
    expect(reserved.statusCode).toBe(409);
  });

  it("needs a sign-in for staff routes", async () => {
    expect((await env.app.inject({ url: "/api/menu" })).statusCode).toBe(401);
    expect((await env.app.inject({ url: "/api/menu", headers: auth("garbage") })).statusCode).toBe(401);
  });

  it("enforces roles: kitchen staff can't edit the menu but can mark items sold out", async () => {
    const { token } = await signup(env.app, "roles-cafe", "o@roles.cafe");
    const { paneer } = await seedMenu(env.app, token);
    const add = await env.app.inject({ method: "POST", url: "/api/staff", headers: auth(token), payload: { name: "Ravi", email: "k@roles.cafe", role: "kitchen", password: "kitchen123" } });
    expect(add.statusCode).toBe(201);
    const k = (await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug: "roles-cafe", email: "k@roles.cafe", password: "kitchen123" } })).json().token;
    const edit = await env.app.inject({ method: "PATCH", url: `/api/menu/items/${paneer.id}`, headers: auth(k), payload: { pricePaise: 1 } });
    expect(edit.statusCode).toBe(403);
    const soldOut = await env.app.inject({ method: "POST", url: `/api/menu/items/${paneer.id}/availability`, headers: auth(k), payload: { isAvailable: false } });
    expect(soldOut.statusCode).toBe(200);
    const settings = await env.app.inject({ url: "/api/tenant", headers: auth(k) });
    expect(settings.statusCode).toBe(403);
  });

  it("keeps each restaurant's data apart", async () => {
    const a = await signup(env.app, "cafe-a", "o@a.cafe");
    const b = await signup(env.app, "cafe-b", "o@b.cafe");
    const { paneer, table } = await seedMenu(env.app, a.token);
    const order = (await env.app.inject({ method: "POST", url: "/api/orders", headers: auth(a.token), payload: { tableId: table.id, items: [{ menuItemId: paneer.id, qty: 1 }] } })).json();

    expect((await env.app.inject({ url: `/api/orders/${order.id}`, headers: auth(b.token) })).statusCode).toBe(404);
    expect((await env.app.inject({ url: "/api/menu", headers: auth(b.token) })).json().items).toHaveLength(0);
    // B can't order A's dish through its own POS
    const cross = await env.app.inject({ method: "POST", url: "/api/orders", headers: auth(b.token), payload: { items: [{ menuItemId: paneer.id, qty: 1 }] } });
    expect(cross.statusCode).toBe(400);
    // nor edit A's dish
    const edit = await env.app.inject({ method: "PATCH", url: `/api/menu/items/${paneer.id}`, headers: auth(b.token), payload: { name: "Hacked" } });
    expect(edit.statusCode).toBe(404);
  });

  it("stores settings per restaurant and validates them", async () => {
    const { token } = await signup(env.app, "brand-cafe", "o@brand.cafe");
    const ok = await env.app.inject({ method: "PATCH", url: "/api/tenant", headers: auth(token), payload: { settings: { branding: { primaryColor: "#B91C1C" }, tax: { pricesIncludeTax: true } } } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().settings.branding.primaryColor).toBe("#B91C1C");
    expect(ok.json().settings.tax.defaultRateBp).toBe(500);
    const bad = await env.app.inject({ method: "PATCH", url: "/api/tenant", headers: auth(token), payload: { settings: { tax: { defaultRateBp: 99999 } } } });
    expect(bad.statusCode).toBe(400);
  });

  it("switches modules on and off, but not planned ones", async () => {
    const { token } = await signup(env.app, "mod-cafe", "o@mod.cafe");
    const off = await env.app.inject({ method: "PATCH", url: "/api/tenant/modules", headers: auth(token), payload: { kds: false } });
    expect(off.json().modules.find((m: { key: string }) => m.key === "kds").enabled).toBe(false);
    expect((await env.app.inject({ url: "/api/kitchen/orders", headers: auth(token) })).statusCode).toBe(403);
    const unknown = await env.app.inject({ method: "PATCH", url: "/api/tenant/modules", headers: auth(token), payload: { teleporter: true } });
    expect(unknown.statusCode).toBe(400);
  });

  it("saves Razorpay keys encrypted and never returns the secret", async () => {
    const { token } = await signup(env.app, "keys-cafe", "o@keys.cafe");
    const r = await env.app.inject({ method: "PUT", url: "/api/tenant/payment-keys", headers: auth(token), payload: { keyId: "rzp_test_ABC123", keySecret: "supersecretvalue" } });
    expect(r.statusCode).toBe(200);
    const t = (await env.app.inject({ url: "/api/tenant", headers: auth(token) })).json();
    expect(JSON.stringify(t)).not.toContain("supersecretvalue");
    expect(t.payments.razorpayKeyId).toBe("rzp_test_ABC123");
    const raw = await env.ctx.db.query("SELECT secrets FROM tenants WHERE slug='keys-cafe'");
    expect(JSON.stringify(raw.rows[0].secrets)).not.toContain("supersecretvalue");
  });
});

describe("app origins (CORS)", () => {
  it("lets the phone and desktop apps call the API, and no one else", async () => {
    const env2 = await setup();
    try {
      const pre = await env2.app.inject({ method: "OPTIONS", url: "/api/auth/login", headers: { origin: "capacitor://localhost", "access-control-request-method": "POST" } });
      expect(pre.statusCode).toBe(204);
      expect(pre.headers["access-control-allow-origin"]).toBe("capacitor://localhost");
      expect(pre.headers["access-control-allow-headers"]).toContain("authorization");
      expect(pre.headers["access-control-allow-credentials"]).toBeUndefined();
      const ok = await env2.app.inject({ url: "/api/health", headers: { origin: "app://parosa" } });
      expect(ok.headers["access-control-allow-origin"]).toBe("app://parosa");
      const evil = await env2.app.inject({ url: "/api/health", headers: { origin: "https://evil.example" } });
      expect(evil.headers["access-control-allow-origin"]).toBeUndefined();
      const evilPre = await env2.app.inject({ method: "OPTIONS", url: "/api/auth/login", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
      expect(evilPre.headers["access-control-allow-origin"]).toBeUndefined();
    } finally {
      await env2.close();
    }
  });
});
