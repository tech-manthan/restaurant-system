import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OrderEvent } from "../src/events";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let token: string;
let m: Awaited<ReturnType<typeof seedMenu>>;

beforeAll(async () => {
  env = await setup();
  token = (await signup(env.app, "qr-cafe", "o@qr.cafe")).token;
  m = await seedMenu(env.app, token);
});
afterAll(async () => { await env.close(); });

function waitForEvent(pred: (e: OrderEvent) => boolean): Promise<OrderEvent> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { off(); reject(new Error("no event")); }, 5000);
    const off = env.ctx.bus.subscribe((e) => { if (pred(e)) { clearTimeout(timer); off(); resolve(e); } });
  });
}

describe("QR menu and ordering", () => {
  it("shows the public restaurant page and menu", async () => {
    const r = (await env.app.inject({ url: "/api/public/r/qr-cafe/menu" })).json();
    expect(r.restaurant.name).toBe("Test Cafe");
    expect(r.items.map((i: { name: string }) => i.name)).toContain("Paneer Tikka");
    expect(JSON.stringify(r)).not.toContain("secrets");
    const table = await env.app.inject({ url: `/api/public/r/qr-cafe/tables/${m.table.qr_token}` });
    expect(table.json().label).toBe("T1");
    expect(m.table.qr_url).toContain(`/r/qr-cafe/t/${m.table.qr_token}`);
  });

  it("places a guest order priced by the server, with add-ons and GST, and tells the kitchen", async () => {
    const ev = waitForEvent((e) => e.type === "order.created");
    const r = await env.app.inject({
      method: "POST",
      url: "/api/public/r/qr-cafe/orders",
      payload: {
        tableToken: m.table.qr_token,
        customerName: "Meera",
        items: [
          { menuItemId: m.paneer.id, qty: 2, addonIds: ["cheese"] },
          { menuItemId: m.lassi.id, qty: 1, pricePaise: 1 },
        ],
      },
    });
    expect(r.statusCode).toBe(201);
    const o = r.json();
    // paneer (280+40)*2 = 640 @5% = 32 tax; lassi 90 @18% = 16.20 tax
    expect(o.subtotalPaise).toBe(64000 + 9000);
    expect(o.taxPaise).toBe(3200 + 1620);
    expect(o.totalPaise % 100).toBe(0);
    expect(o.table).toBe("T1");
    expect((await ev).orderId).toBe(o.id);

    const kitchen = (await env.app.inject({ url: "/api/kitchen/orders", headers: auth(token) })).json();
    expect(kitchen.orders.map((x: { id: string }) => x.id)).toContain(o.id);

    const guest = (await env.app.inject({ url: `/api/public/orders/${o.token}` })).json();
    expect(guest.order.status).toBe("placed");
  });

  it("rejects sold-out dishes, unknown add-ons and bad tables", async () => {
    await env.app.inject({ method: "POST", url: `/api/menu/items/${m.lassi.id}/availability`, headers: auth(token), payload: { isAvailable: false } });
    const sold = await env.app.inject({ method: "POST", url: "/api/public/r/qr-cafe/orders", payload: { items: [{ menuItemId: m.lassi.id, qty: 1 }] } });
    expect(sold.statusCode).toBe(409);
    await env.app.inject({ method: "POST", url: `/api/menu/items/${m.lassi.id}/availability`, headers: auth(token), payload: { isAvailable: true } });
    const addon = await env.app.inject({ method: "POST", url: "/api/public/r/qr-cafe/orders", payload: { items: [{ menuItemId: m.paneer.id, qty: 1, addonIds: ["gold"] }] } });
    expect(addon.statusCode).toBe(400);
    const table = await env.app.inject({ method: "POST", url: "/api/public/r/qr-cafe/orders", payload: { tableToken: "nope", items: [{ menuItemId: m.paneer.id, qty: 1 }] } });
    expect(table.statusCode).toBe(400);
  });

  it("moves an order through the kitchen and blocks bad moves", async () => {
    const o = (await env.app.inject({ method: "POST", url: "/api/orders", headers: auth(token), payload: { orderType: "takeaway", items: [{ menuItemId: m.paneer.id, qty: 1 }] } })).json();
    const step = (status: string) => env.app.inject({ method: "POST", url: `/api/orders/${o.id}/status`, headers: auth(token), payload: { status } });
    const ev = waitForEvent((e) => e.orderId === o.id && e.status === "preparing");
    expect((await step("preparing")).statusCode).toBe(200);
    await ev;
    expect((await step("ready")).json().status).toBe("ready");
    expect((await step("preparing")).statusCode).toBe(409);
    // can't complete before payment
    expect((await step("completed")).statusCode).toBe(409);
  });

  it("stops guest ordering when QR ordering is switched off or paused", async () => {
    await env.app.inject({ method: "PATCH", url: "/api/tenant", headers: auth(token), payload: { settings: { ordering: { acceptingOrders: false } } } });
    const paused = await env.app.inject({ method: "POST", url: "/api/public/r/qr-cafe/orders", payload: { items: [{ menuItemId: m.paneer.id, qty: 1 }] } });
    expect(paused.statusCode).toBe(409);
    await env.app.inject({ method: "PATCH", url: "/api/tenant", headers: auth(token), payload: { settings: { ordering: { acceptingOrders: true } } } });
    await env.app.inject({ method: "PATCH", url: "/api/tenant/modules", headers: auth(token), payload: { qr_ordering: false } });
    const off = await env.app.inject({ method: "POST", url: "/api/public/r/qr-cafe/orders", payload: { items: [{ menuItemId: m.paneer.id, qty: 1 }] } });
    expect(off.statusCode).toBe(403);
    await env.app.inject({ method: "PATCH", url: "/api/tenant/modules", headers: auth(token), payload: { qr_ordering: true } });
  });

  it("gives each restaurant its own order numbers", async () => {
    const other = await signup(env.app, "num-cafe", "o@num.cafe");
    const om = await seedMenu(env.app, other.token);
    const o = (await env.app.inject({ method: "POST", url: "/api/orders", headers: auth(other.token), payload: { items: [{ menuItemId: om.paneer.id, qty: 1 }] } })).json();
    expect(o.number).toBe(1);
  });

  it("rotating a table's QR code retires the old code", async () => {
    const old = m.table.qr_token;
    const r = (await env.app.inject({ method: "POST", url: `/api/tables/${m.table.id}/rotate-qr`, headers: auth(token) })).json();
    expect(r.qr_token).not.toBe(old);
    expect((await env.app.inject({ url: `/api/public/r/qr-cafe/tables/${old}` })).statusCode).toBe(404);
  });
});
