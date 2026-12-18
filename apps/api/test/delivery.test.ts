import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signBody, verifySignature } from "../src/delivery/adapters";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let h: Record<string, string>;
let other: Record<string, string>;
let m: Awaited<ReturnType<typeof seedMenu>>;
let secret = "";

async function call(method: string, url: string, payload?: unknown, headers: Record<string, string> | undefined = h) {
  return env.app.inject({ method: method as "GET", url, headers, payload: payload as object });
}

function swiggyOrder(id: string, extra: Record<string, unknown> = {}) {
  return {
    event: "ORDER_PLACED",
    order: {
      order_id: id, outlet_id: "SW-111", customer: { name: "Kiran" }, instructions: "Less spicy",
      items: [
        { item_id: "sw-paneer", name: "Paneer Tikka", quantity: 2, price: 300, addons: [{ name: "Extra cheese" }] },
        { item_id: "sw-mystery", name: "Chef special", quantity: 1, price: 150 },
      ],
      packing_charges: 20, restaurant_discount: 50, gst: 37.5, order_total: 807.5, ...extra,
    },
  };
}

async function hook(platform: string, body: unknown, opts: { secret?: string; slug?: string; ts?: number } = {}) {
  const raw = JSON.stringify(body);
  return env.app.inject({
    method: "POST",
    url: `/api/webhooks/delivery/${platform}/${opts.slug ?? "deliver-cafe"}`,
    headers: { "content-type": "application/json", ...signBody(opts.secret ?? secret, raw, opts.ts) },
    payload: raw,
  });
}

beforeAll(async () => {
  env = await setup();
  const { token } = await signup(env.app, "deliver-cafe", "o@deliver.cafe");
  h = auth(token);
  m = await seedMenu(env.app, token);
  await env.ctx.db.query("UPDATE tenants SET plan='pro'");
  other = auth((await signup(env.app, "other-cafe", "o@other.cafe")).token);
  await env.ctx.db.query("UPDATE tenants SET plan='pro' WHERE slug='other-cafe'");
});
afterAll(async () => { await env.close(); });

describe("webhook signatures", () => {
  it("accepts a fresh signature and refuses old, changed or malformed ones", () => {
    const now = 1_800_000_000;
    const s = signBody("k", "{}", now);
    expect(verifySignature("k", "{}", s["x-parosa-timestamp"], s["x-parosa-signature"], now + 10)).toBe(true);
    expect(verifySignature("k", "{ }", s["x-parosa-timestamp"], s["x-parosa-signature"], now)).toBe(false);
    expect(verifySignature("other", "{}", s["x-parosa-timestamp"], s["x-parosa-signature"], now)).toBe(false);
    expect(verifySignature("k", "{}", s["x-parosa-timestamp"], s["x-parosa-signature"], now + 301)).toBe(false);
    expect(verifySignature("k", "{}", s["x-parosa-timestamp"], "abc", now)).toBe(false);
  });
});

describe("delivery channels", () => {
  it("stays off until the module is on", async () => {
    expect((await call("GET", "/api/delivery/channels")).statusCode).toBe(403);
    expect((await call("PATCH", "/api/tenant/modules", { delivery_sync: true, recipe_inventory: true, inventory: true })).statusCode).toBe(200);
  });

  it("connects a platform and shows the webhook secret only once", async () => {
    const r = await call("PUT", "/api/delivery/channels/swiggy", { externalStoreId: "SW-111", apiToken: "partner-token" });
    expect(r.statusCode).toBe(200);
    secret = r.json().webhookSecret;
    expect(secret).toHaveLength(43);
    expect(r.json().channel.webhookUrl).toContain("/api/webhooks/delivery/swiggy/deliver-cafe");
    const again = await call("PUT", "/api/delivery/channels/swiggy", { externalStoreId: "SW-111", autoAccept: false });
    expect(again.json().webhookSecret).toBeNull();
    expect(again.json().channel.hasApiToken).toBe(true);
    const list = (await call("GET", "/api/delivery/channels")).json();
    expect(JSON.stringify(list)).not.toContain("partner-token");
    expect(JSON.stringify(list)).not.toContain(secret);
  });

  it("won't let another restaurant claim the same store id", async () => {
    await call("PATCH", "/api/tenant/modules", { delivery_sync: true }, other);
    const r = await call("PUT", "/api/delivery/channels/swiggy", { externalStoreId: "SW-111" }, other);
    expect(r.statusCode).toBe(409);
  });

  it("is for managers only", async () => {
    const add = await call("POST", "/api/staff", { name: "Kay", email: "k@deliver.cafe", password: "password123", role: "kitchen" });
    expect(add.statusCode).toBe(201);
    const login = (await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug: "deliver-cafe", email: "k@deliver.cafe", password: "password123" } })).json();
    expect((await call("GET", "/api/delivery/channels", undefined, auth(login.token))).statusCode).toBe(403);
  });
});

describe("incoming orders", () => {
  let orderId = "";

  it("refuses unsigned, wrongly signed, replayed-late and unknown-platform webhooks", async () => {
    const body = swiggyOrder("SW-1");
    expect((await env.app.inject({ method: "POST", url: "/api/webhooks/delivery/swiggy/deliver-cafe", payload: body })).statusCode).toBe(403);
    expect((await hook("swiggy", body, { secret: "wrong" })).statusCode).toBe(403);
    expect((await hook("swiggy", body, { ts: Math.floor(Date.now() / 1000) - 3600 })).statusCode).toBe(403);
    expect((await hook("zomato", { event_type: "order.new", data: {} })).statusCode).toBe(403);
    expect((await hook("ubereats", body)).statusCode).toBe(400);
    // signed for this restaurant but naming another store
    expect((await hook("swiggy", swiggyOrder("SW-x", { outlet_id: "SW-999" }))).statusCode).toBe(403);
  });

  it("turns a Swiggy order into a paid kitchen order at the platform's prices", async () => {
    const r = await hook("swiggy", swiggyOrder("SW-1"));
    expect(r.statusCode).toBe(200);
    orderId = r.json().orderId;
    const o = (await call("GET", `/api/orders/${orderId}`)).json();
    expect(o).toMatchObject({
      source: "delivery", order_type: "delivery", delivery_platform: "swiggy", external_order_id: "SW-1",
      status: "placed", payment_status: "paid", payment_method: "swiggy", customer_name: "Kiran", kitchen_visible: true,
      gross_paise: 75000, discount_paise: 5000, tax_paise: 0, subtotal_paise: 72000, total_paise: 72000,
    });
    expect(o.delivery_meta).toMatchObject({ gstPaidByPlatform: true, packagingPaise: 2000, unmapped: ["Chef special"] });
    const paneer = o.items.find((i: { name: string }) => i.name === "Paneer Tikka");
    expect(paneer.menu_item_id).toBe(m.paneer.id);
    expect(paneer.unit_price_paise).toBe(30000);
    const kitchen = (await call("GET", "/api/kitchen/orders")).json();
    expect(kitchen.orders.some((k: { id: string }) => k.id === orderId)).toBe(true);
  });

  it("ignores a retried webhook for the same order", async () => {
    const r = await hook("swiggy", swiggyOrder("SW-1"));
    expect(r.json()).toMatchObject({ ok: true, orderId, duplicate: true });
    const n = await env.ctx.db.query("SELECT count(*)::int AS n FROM orders WHERE external_order_id='SW-1'");
    expect(n.rows[0].n).toBe(1);
  });

  it("lists unmatched dishes and lets a manager map them", async () => {
    const items = (await call("GET", "/api/delivery/swiggy/items")).json().items;
    expect(items[0]).toMatchObject({ externalItemId: "sw-mystery", menuItemId: null });
    expect((await call("PUT", "/api/delivery/swiggy/items", { externalItemId: "sw-mystery", menuItemId: m.lassi.id })).statusCode).toBe(200);
    // another restaurant's dish can't be mapped in
    const theirs = (await call("POST", "/api/menu/items", { name: "Their dish", pricePaise: 100 }, other)).json();
    expect((await call("PUT", "/api/delivery/swiggy/items", { externalItemId: "sw-mystery", menuItemId: theirs.id })).statusCode).toBe(404);
    const r = await hook("swiggy", swiggyOrder("SW-2"));
    const o = (await call("GET", `/api/orders/${r.json().orderId}`)).json();
    expect(o.items.find((i: { menu_item_id: string }) => i.menu_item_id === m.lassi.id)).toBeTruthy();
    expect(o.delivery_meta.unmapped).toEqual([]);
  });

  it("tells the platform when the kitchen accepts and finishes, once each", async () => {
    await call("POST", `/api/orders/${orderId}/status`, { status: "accepted" });
    await call("POST", `/api/orders/${orderId}/status`, { status: "preparing" });
    await call("POST", `/api/orders/${orderId}/status`, { status: "ready" });
    const ev = (await call("GET", "/api/delivery/events")).json().events;
    const out = ev.filter((e: { direction: string; orderNumber: number }) => e.direction === "out");
    expect(out.map((e: { kind: string }) => e.kind).sort()).toEqual(["accept", "food_ready"]);
    expect(out.every((e: { ok: boolean }) => e.ok)).toBe(true);
  });

  it("follows the rider and completes the order on pickup", async () => {
    const assigned = await hook("swiggy", { event: "DE_ASSIGNED", order: { order_id: "SW-1", outlet_id: "SW-111" } });
    expect(assigned.statusCode).toBe(200);
    await hook("swiggy", { event: "ORDER_PICKEDUP", order: { order_id: "SW-1", outlet_id: "SW-111" } });
    const o = (await call("GET", `/api/orders/${orderId}`)).json();
    expect(o).toMatchObject({ status: "completed", delivery_status: "picked_up" });
  });

  it("cancels when the platform cancels", async () => {
    const r = await hook("swiggy", swiggyOrder("SW-3"));
    const id = r.json().orderId;
    await hook("swiggy", { event: "ORDER_CANCELLED", order: { order_id: "SW-3", outlet_id: "SW-111", cancel_reason: "Customer cancelled" } });
    const o = (await call("GET", `/api/orders/${id}`)).json();
    expect(o).toMatchObject({ status: "cancelled", delivery_status: "cancelled" });
    expect(o.delivery_meta.cancelReason).toBe("Customer cancelled");
    expect((await hook("swiggy", { event: "ORDER_CANCELLED", order: { order_id: "NOPE", outlet_id: "SW-111" } })).statusCode).toBe(404);
  });

  it("keeps GST on the bill when the restaurant says the platform doesn't pay it", async () => {
    await call("PATCH", "/api/tenant", { settings: { delivery: { platformPaysGst: false } } });
    const r = await hook("swiggy", swiggyOrder("SW-4"));
    const o = (await call("GET", `/api/orders/${r.json().orderId}`)).json();
    expect(o).toMatchObject({ tax_paise: 3750, total_paise: 75750 });
    await call("PATCH", "/api/tenant", { settings: { delivery: { platformPaysGst: true } } });
  });

  it("refuses orders while the channel is paused", async () => {
    await call("PUT", "/api/delivery/channels/swiggy", { externalStoreId: "SW-111", isActive: false });
    expect((await hook("swiggy", swiggyOrder("SW-5"))).statusCode).toBe(409);
    await call("PUT", "/api/delivery/channels/swiggy", { externalStoreId: "SW-111", isActive: true, autoAccept: true });
  });

  it("auto-accepts when asked", async () => {
    const r = await hook("swiggy", swiggyOrder("SW-6"));
    const o = (await call("GET", `/api/orders/${r.json().orderId}`)).json();
    expect(o.status).toBe("accepted");
  });

  it("old secret stops working after rotation", async () => {
    const old = secret;
    const r = await call("POST", "/api/delivery/channels/swiggy/rotate-secret");
    secret = r.json().webhookSecret;
    expect((await hook("swiggy", swiggyOrder("SW-7"), { secret: old })).statusCode).toBe(403);
    expect((await hook("swiggy", swiggyOrder("SW-7"))).statusCode).toBe(200);
  });
});

describe("zomato, test orders and menu sync", () => {
  it("takes a Zomato order and a mock test order", async () => {
    const c = await call("PUT", "/api/delivery/channels/zomato", { externalStoreId: "ZO-9" });
    const zs = c.json().webhookSecret;
    const r = await hook("zomato", {
      event_type: "order.new",
      data: { order_id: "Z-1", res_id: "ZO-9", customer_name: "Meera", dishes: [{ dish_id: "z-lassi", name: "lassi", quantity: 3, unit_cost: 90 }], net_amount: 270 },
    }, { secret: zs });
    expect(r.statusCode).toBe(200);
    const o = (await call("GET", `/api/orders/${r.json().orderId}`)).json();
    expect(o).toMatchObject({ delivery_platform: "zomato", total_paise: 27000 });
    expect(o.items[0].menu_item_id).toBe(m.lassi.id);
    const t = await call("POST", "/api/delivery/zomato/test-order");
    expect(t.statusCode).toBe(200);
    expect(t.json().ok).toBe(true);
  });

  it("pushes dish availability", async () => {
    const r = await call("POST", "/api/delivery/swiggy/menu-sync");
    expect(r.json()).toMatchObject({ ok: true, mode: "mock" });
    expect(r.json().items).toBeGreaterThan(0);
  });
});

describe("live mode", () => {
  it("calls the partner API with the saved token, and refuses test orders", async () => {
    const live = await setup({ DELIVERY_MODE: "live", SWIGGY_API_BASE: "https://partner.example.test/v1" });
    try {
      const { token } = await signup(live.app, "live-cafe", "o@live.cafe");
      const lh = auth(token);
      await seedMenu(live.app, token);
      await live.ctx.db.query("UPDATE tenants SET plan='pro'");
      await live.app.inject({ method: "PATCH", url: "/api/tenant/modules", headers: lh, payload: { delivery_sync: true } });
      const c = (await live.app.inject({ method: "PUT", url: "/api/delivery/channels/swiggy", headers: lh, payload: { externalStoreId: "L-1", apiToken: "tok-123" } })).json();
      const calls: { url: string; auth: string }[] = [];
      const real = globalThis.fetch;
      globalThis.fetch = (async (url: string, init: RequestInit) => {
        calls.push({ url, auth: (init.headers as Record<string, string>).authorization });
        return new Response("{}", { status: 200 });
      }) as typeof fetch;
      try {
        expect((await live.app.inject({ method: "POST", url: "/api/delivery/swiggy/test-order", headers: lh })).statusCode).toBe(403);
        const raw = JSON.stringify(swiggyOrder("L-100", { outlet_id: "L-1" }));
        const r = await live.app.inject({ method: "POST", url: "/api/webhooks/delivery/swiggy/live-cafe", headers: { "content-type": "application/json", ...signBody(c.webhookSecret, raw) }, payload: raw });
        await live.app.inject({ method: "POST", url: `/api/orders/${r.json().orderId}/status`, headers: lh, payload: { status: "accepted" } });
      } finally {
        globalThis.fetch = real;
      }
      expect(calls).toEqual([{ url: "https://partner.example.test/v1/orders/L-100/accept", auth: "Bearer tok-123" }]);
    } finally {
      await live.close();
    }
  });
});
