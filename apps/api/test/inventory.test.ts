import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let token: string;
let h: Record<string, string>;
let m: Awaited<ReturnType<typeof seedMenu>>;

async function call(method: string, url: string, payload?: unknown, headers = h) {
  return env.app.inject({ method: method as "GET", url, headers, payload: payload as object });
}

beforeAll(async () => {
  env = await setup();
  token = (await signup(env.app, "stock-cafe", "o@stock.cafe")).token;
  h = auth(token);
  m = await seedMenu(env.app, token);
  await env.ctx.db.query("UPDATE tenants SET plan='pro' WHERE slug='stock-cafe'");
});
afterAll(async () => { await env.close(); });

describe("inventory", () => {
  it("is off until the owner switches it on", async () => {
    const r = await call("GET", "/api/inventory/items");
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe("module_disabled");
    const on = await call("PATCH", "/api/tenant/modules", { inventory: true, recipe_inventory: true, supplier_pos: true });
    expect(on.statusCode).toBe(200);
    expect((await call("GET", "/api/inventory/items")).statusCode).toBe(200);
  });

  let paneer: { id: string };
  let milk: { id: string };

  it("creates stock items with opening stock and a low-stock level", async () => {
    const p = await call("POST", "/api/inventory/items", { name: "Paneer", unit: "kg", lowStockLevel: 2, openingQty: 5, avgCostPaise: 32000 });
    expect(p.statusCode).toBe(201);
    paneer = p.json();
    expect(p.json().quantity).toBe(5);
    const mk = await call("POST", "/api/inventory/items", { name: "Milk", unit: "l", lowStockLevel: 3, openingQty: 2 });
    milk = mk.json();
    const dup = await call("POST", "/api/inventory/items", { name: "Paneer", unit: "kg" });
    expect(dup.statusCode).toBe(409);
    const s = (await call("GET", "/api/inventory/summary")).json();
    expect(s.items).toBe(2);
    expect(s.stockValuePaise).toBe(160000);
    expect(s.low.map((i: { name: string }) => i.name)).toEqual(["Milk"]);
  });

  it("records purchases at a weighted average cost, wastage and counts", async () => {
    const buy = await call("POST", `/api/inventory/items/${paneer.id}/movements`, { kind: "purchase", qty: 5, unitCostPaise: 36000 });
    expect(buy.json().quantity).toBe(10);
    expect(buy.json().avg_cost_paise).toBe(34000);
    const waste = await call("POST", `/api/inventory/items/${paneer.id}/movements`, { kind: "wastage", qty: 0.5, reason: "Spoiled" });
    expect(waste.json().quantity).toBe(9.5);
    const count = await call("POST", `/api/inventory/items/${paneer.id}/movements`, { kind: "count", qty: 9.25 });
    expect(count.json().quantity).toBe(9.25);
    const bad = await call("POST", `/api/inventory/items/${paneer.id}/movements`, { kind: "wastage", qty: -2 });
    expect(bad.statusCode).toBe(400);
    const log = (await call("GET", `/api/inventory/movements?itemId=${paneer.id}`)).json().movements;
    expect(log.map((x: { kind: string }) => x.kind)).toEqual(["count", "wastage", "purchase", "opening"]);
    expect(log[0].change).toBe(-0.25);
  });

  it("takes recipe ingredients out of stock when the kitchen accepts an order, and puts them back on cancel", async () => {
    const r = await call("PUT", `/api/inventory/recipes/${m.paneer.id}`, { lines: [{ stockItemId: paneer.id, qty: 0.2 }, { stockItemId: milk.id, qty: 0.05 }] });
    expect(r.statusCode).toBe(200);
    const recipes = (await call("GET", "/api/inventory/recipes")).json().recipes;
    expect(recipes[m.paneer.id].lines).toHaveLength(2);
    expect(recipes[m.paneer.id].costPaise).toBe(6800);

    const order = (await call("POST", "/api/orders", { orderType: "takeaway", items: [{ menuItemId: m.paneer.id, qty: 3 }] })).json();
    const before = (await call("GET", "/api/inventory/items")).json().items.find((i: { id: string }) => i.id === paneer.id);
    expect(before.quantity).toBe(9.25); // placing alone takes nothing
    await call("POST", `/api/orders/${order.id}/status`, { status: "accepted" });
    await call("POST", `/api/orders/${order.id}/status`, { status: "preparing" });
    let items = (await call("GET", "/api/inventory/items")).json().items;
    expect(items.find((i: { id: string }) => i.id === paneer.id).quantity).toBe(8.65);
    expect(items.find((i: { id: string }) => i.id === milk.id).quantity).toBe(1.85);
    await call("POST", `/api/orders/${order.id}/status`, { status: "cancelled" });
    items = (await call("GET", "/api/inventory/items")).json().items;
    expect(items.find((i: { id: string }) => i.id === paneer.id).quantity).toBe(9.25);
    const sales = (await call("GET", "/api/inventory/movements?kind=sale")).json().movements;
    expect(sales).toHaveLength(2);
    expect(sales[0].reason).toMatch(/^Order #/);
  });

  it("won't link a recipe to another restaurant's stock", async () => {
    const other = (await signup(env.app, "other-cafe", "o@other.cafe")).token;
    await env.ctx.db.query("UPDATE tenants SET plan='pro' WHERE slug='other-cafe'");
    await call("PATCH", "/api/tenant/modules", { inventory: true, recipe_inventory: true, supplier_pos: true }, auth(other));
    const theirs = (await call("POST", "/api/inventory/items", { name: "Rice", unit: "kg" }, auth(other))).json();
    const r = await call("PUT", `/api/inventory/recipes/${m.paneer.id}`, { lines: [{ stockItemId: theirs.id, qty: 1 }] });
    expect(r.statusCode).toBe(400);
    const peek = await call("POST", `/api/inventory/items/${paneer.id}/movements`, { kind: "wastage", qty: 1 }, auth(other));
    expect(peek.statusCode).toBe(404);
    const theirMoves = (await call("GET", "/api/inventory/movements", undefined, auth(other))).json().movements;
    expect(theirMoves).toHaveLength(0);
  });

  it("runs a purchase order from draft to received, updating stock and cost", async () => {
    const sup = await call("POST", "/api/inventory/suppliers", { name: "Fresh Dairy Co", phone: "+91 98765 43210", gstin: "29abcde1234f1z5" });
    expect(sup.statusCode).toBe(201);
    expect(sup.json().gstin).toBe("29ABCDE1234F1Z5");
    const reorder = (await call("GET", "/api/inventory/reorder")).json().suggestions;
    expect(reorder.map((s: { item: { name: string } }) => s.item.name)).toEqual(["Milk"]);

    const po = await call("POST", "/api/inventory/purchase-orders", {
      supplierId: sup.json().id,
      expectedOn: "2026-12-24",
      lines: [{ stockItemId: milk.id, qty: 10, unitCostPaise: 6000 }, { stockItemId: paneer.id, qty: 2, unitCostPaise: 35000 }],
    });
    expect(po.statusCode).toBe(201);
    expect(po.json().status).toBe("draft");
    expect(po.json().total_paise).toBe(130000);
    expect(po.json().expected_on).toBe("2026-12-24");
    const early = await call("POST", `/api/inventory/purchase-orders/${po.json().id}/receive`, { lines: [{ lineId: po.json().lines[0].id, qty: 1 }] });
    expect(early.statusCode).toBe(409);
    await call("POST", `/api/inventory/purchase-orders/${po.json().id}/place`);
    const milkLine = po.json().lines.find((l: { stock_item_name: string }) => l.stock_item_name === "Milk");
    const paneerLine = po.json().lines.find((l: { stock_item_name: string }) => l.stock_item_name === "Paneer");
    const part = (await call("POST", `/api/inventory/purchase-orders/${po.json().id}/receive`, { lines: [{ lineId: milkLine.id, qty: 10 }] })).json();
    expect(part.status).toBe("partial");
    const cancel = await call("POST", `/api/inventory/purchase-orders/${po.json().id}/cancel`);
    expect(cancel.statusCode).toBe(409);
    const done = (await call("POST", `/api/inventory/purchase-orders/${po.json().id}/receive`, { lines: [{ lineId: paneerLine.id, qty: 2 }] })).json();
    expect(done.status).toBe("received");
    const items = (await call("GET", "/api/inventory/items")).json().items;
    expect(items.find((i: { id: string }) => i.id === milk.id).quantity).toBe(12);
    expect(items.find((i: { id: string }) => i.id === milk.id).avg_cost_paise).toBe(5000); // 2 l at ₹0 + 10 l at ₹60
    expect((await call("GET", "/api/inventory/reorder")).json().suggestions).toHaveLength(0);
  });

  it("keeps cashiers and kitchen staff read-only", async () => {
    const staff = await call("POST", "/api/staff", { name: "Kiran", email: "k@stock.cafe", password: "password123", role: "kitchen" });
    expect(staff.statusCode).toBe(201);
    const login = (await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug: "stock-cafe", email: "k@stock.cafe", password: "password123" } })).json();
    const k = auth(login.token);
    expect((await call("GET", "/api/inventory/items", undefined, k)).statusCode).toBe(200);
    expect((await call("POST", "/api/inventory/items", { name: "Salt", unit: "kg" }, k)).statusCode).toBe(403);
    expect((await call("POST", `/api/inventory/items/${paneer.id}/movements`, { kind: "wastage", qty: 1 }, k)).statusCode).toBe(403);
  });
});
