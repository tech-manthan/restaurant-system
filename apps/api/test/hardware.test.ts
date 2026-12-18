import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sendRaw } from "../src/hardware/printer";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let h: Record<string, string>;
let kitchen: Record<string, string>;
let m: Awaited<ReturnType<typeof seedMenu>>;
let orderId = "";
const sent: { host: string; port: number; text: string }[] = [];
const ascii = (b: Uint8Array) => Array.from(b, (x) => (x >= 0x20 && x < 0x7f ? String.fromCharCode(x) : x === 0x0a ? "\n" : "")).join("");

async function call(method: string, url: string, payload?: unknown, headers: Record<string, string> = h) {
  return env.app.inject({ method: method as "GET", url, headers, payload: payload as object });
}

beforeAll(async () => {
  env = await setup({ DEPLOY_MODE: "selfhost" }, {
    licence: { valid: true, payload: { licensee: "Print Cafe", maxTenants: 5, issuedAt: "2026-12-01" } },
    sendRaw: async (host, port, data) => {
      if (host === "192.168.1.99") throw new Error("Couldn't reach the printer");
      sent.push({ host, port, text: ascii(data) });
    },
  });
  const { token } = await signup(env.app, "print-cafe", "o@print.cafe");
  h = auth(token);
  m = await seedMenu(env.app, token);
  await call("POST", "/api/staff", { name: "Kai", email: "k@print.cafe", password: "password123", role: "kitchen" });
  kitchen = auth((await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug: "print-cafe", email: "k@print.cafe", password: "password123" } })).json().token);
  const o = (await call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty: 2 }, { menuItemId: m.lassi.id, qty: 1 }], tableId: m.table.id })).json();
  orderId = o.id;
});
afterAll(async () => { await env.close(); });

describe("printers and stations", () => {
  it("stays off until switched on", async () => {
    expect((await call("GET", "/api/hardware/status")).statusCode).toBe(403);
    expect((await call("PATCH", "/api/tenant/modules", { hardware: true })).statusCode).toBe(200);
    expect((await call("GET", "/api/hardware/status")).json()).toEqual({ lanPrinting: true });
  });

  it("only saves network printers with a local address", async () => {
    const bad = await call("PATCH", "/api/tenant", { settings: { hardware: { printers: [{ id: "p-bar", name: "Bar", role: "kitchen", connection: "network", host: "169.254.169.254" }] } } });
    expect(bad.statusCode).toBe(400);
    const ok = await call("PATCH", "/api/tenant", {
      settings: {
        hardware: {
          stations: [{ id: "bar", name: "Bar", categoryIds: [] }],
          printers: [
            { id: "p-kitchen", name: "Kitchen", role: "kitchen", connection: "network", host: "192.168.1.20", widthMm: 58, copies: 2 },
            { id: "p-till", name: "Till", role: "receipt", connection: "network", host: "192.168.1.21", openDrawer: true },
            { id: "p-off", name: "Off", role: "receipt", connection: "network", host: "192.168.1.99" },
            { id: "p-usb", name: "USB", role: "receipt", connection: "serial" },
          ],
        },
      },
    });
    expect(ok.statusCode).toBe(200);
  });

  it("prints a kitchen ticket to the network printer, copies included", async () => {
    const r = await call("POST", "/api/hardware/print", { printerId: "p-kitchen", orderId, kind: "kot" }, kitchen);
    expect(r.statusCode).toBe(200);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ host: "192.168.1.20", port: 9100 });
    expect(sent[0]!.text).toContain("2 x Paneer Tikka");
    expect(sent[0]!.text).not.toContain("Rs.");
  });

  it("keeps the kitchen role from printing bills", async () => {
    expect((await call("POST", "/api/hardware/print", { printerId: "p-till", orderId, kind: "receipt" }, kitchen)).statusCode).toBe(403);
  });

  it("prints a paid cash bill and opens the drawer", async () => {
    await call("POST", `/api/orders/${orderId}/payments`, { method: "cash" });
    sent.length = 0;
    expect((await call("POST", "/api/hardware/print", { printerId: "p-till", orderId, kind: "receipt" })).statusCode).toBe(200);
    expect(sent[0]!.text).toMatch(/TOTAL\s+Rs\./);
    expect(sent[0]!.text).toContain("Paid by CASH");
    expect((await call("POST", "/api/hardware/drawer", { printerId: "p-till" })).json()).toEqual({ ok: true });
    expect((await call("POST", "/api/hardware/drawer", { printerId: "p-till" }, kitchen)).statusCode).toBe(403);
  });

  it("says when a printer can't be reached", async () => {
    const r = await call("POST", "/api/hardware/print", { printerId: "p-off", kind: "test" });
    expect(r.statusCode).toBe(409);
    expect(r.json().message).toContain("Off: Couldn't reach the printer");
  });

  it("hands browser-connected printers the bytes instead", async () => {
    const r = await call("GET", `/api/hardware/ticket?printerId=p-usb&orderId=${orderId}&kind=receipt`);
    expect(ascii(Buffer.from(r.json().base64, "base64"))).toContain("Bill #");
    expect((await call("POST", "/api/hardware/print", { printerId: "p-usb", kind: "test" })).statusCode).toBe(400);
  });

  it("can't print another restaurant's order", async () => {
    const other = auth((await signup(env.app, "other-cafe", "o@other.cafe")).token);
    const om = await seedMenu(env.app, other.authorization.slice(7));
    const theirs = (await call("POST", "/api/orders", { items: [{ menuItemId: om.lassi.id, qty: 1 }] }, other)).json();
    expect((await call("POST", "/api/hardware/print", { printerId: "p-kitchen", orderId: theirs.id, kind: "kot" })).statusCode).toBe(404);
  });

  it("shows a kitchen station only its own dishes", async () => {
    const drinks = (await call("POST", "/api/menu/categories", { name: "Drinks" })).json();
    await call("PATCH", `/api/menu/items/${m.lassi.id}`, { categoryId: drinks.id });
    const o2 = (await call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty: 1 }] })).json();
    const o3 = (await call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty: 1 }, { menuItemId: m.lassi.id, qty: 2 }] })).json();
    await call("PATCH", "/api/tenant", { settings: { hardware: { stations: [{ id: "bar", name: "Bar", categoryIds: [drinks.id] }] } } });
    const all = (await call("GET", "/api/kitchen/orders", undefined, kitchen)).json().orders;
    const bar = (await call("GET", "/api/kitchen/orders?station=bar", undefined, kitchen)).json().orders;
    expect(all.some((o: { id: string }) => o.id === o2.id)).toBe(true);
    expect(bar.some((o: { id: string }) => o.id === o2.id)).toBe(false);
    const t3 = bar.find((o: { id: string }) => o.id === o3.id);
    expect(t3.items.map((i: { name: string }) => i.name)).toEqual(["Lassi"]);
  });
});

describe("cloud servers", () => {
  it("never print to a network from the hosted cloud", async () => {
    const cloud = await setup({ DEPLOY_MODE: "saas" });
    try {
      const { token } = await signup(cloud.app, "cloud-cafe", "o@cloud.cafe");
      const ch = auth(token);
      await cloud.ctx.db.query("UPDATE tenants SET plan='pro'");
      await cloud.app.inject({ method: "PATCH", url: "/api/tenant/modules", headers: ch, payload: { hardware: true } });
      await cloud.app.inject({ method: "PATCH", url: "/api/tenant", headers: ch, payload: { settings: { hardware: { printers: [{ id: "p-net", name: "Net", role: "receipt", connection: "network", host: "10.0.0.5" }] } } } });
      expect((await cloud.app.inject({ url: "/api/hardware/status", headers: ch })).json()).toEqual({ lanPrinting: false });
      expect((await cloud.app.inject({ method: "POST", url: "/api/hardware/print", headers: ch, payload: { printerId: "p-net", kind: "test" } })).statusCode).toBe(403);
    } finally {
      await cloud.close();
    }
  });

  it("the raw sender itself refuses anything but a local printer port", async () => {
    await expect(sendRaw("127.0.0.1", 9100, new Uint8Array([1]))).rejects.toThrow(/Only local/);
    await expect(sendRaw("192.168.1.5", 22, new Uint8Array([1]))).rejects.toThrow(/Only local/);
  });
});
