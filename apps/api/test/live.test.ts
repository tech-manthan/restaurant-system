import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WebSocket } from "ws";
import { originAllowed } from "../src/live";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let h: Record<string, string>;
let other: Record<string, string>;
let m: Awaited<ReturnType<typeof seedMenu>>;
let port = 0;
const call = (method: string, url: string, payload?: unknown, headers: Record<string, string> = h) =>
  env.app.inject({ method: method as "GET", url, headers, payload: payload as object });
const ticket = async (headers = h) => (await call("POST", "/api/stream/ticket", {}, headers)).json().ticket as string;

/** Open a real socket and collect what it is sent. */
async function connect(path: string, headers: Record<string, string> = {}) {
  const { WebSocket } = await import("ws");
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
  const got: Record<string, unknown>[] = [];
  ws.on("message", (d) => {
    const s = d.toString();
    got.push(s === "pong" ? { type: "pong" } : JSON.parse(s));
  });
  const opened = await new Promise<{ ok: true } | { ok: false; status: number }>((resolve) => {
    ws.once("open", () => resolve({ ok: true }));
    ws.once("unexpected-response", (_req, res) => resolve({ ok: false, status: res.statusCode ?? 0 }));
    ws.once("error", () => resolve({ ok: false, status: 0 }));
  });
  const until = async (pred: (m: Record<string, unknown>) => boolean, ms = 3000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const hit = got.find(pred);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 20));
    }
    return undefined;
  };
  return { ws: ws as WebSocket, got, opened, until };
}

beforeAll(async () => {
  env = await setup({ PUBLIC_URL: "https://app.parosa.example" });
  h = auth((await signup(env.app, "live-cafe", "o@live.cafe")).token);
  m = await seedMenu(env.app, h.authorization.slice(7));
  other = auth((await signup(env.app, "live-other", "o@live.other")).token);
  await env.ctx.db.query("UPDATE tenants SET plan='pro'");
  await call("PATCH", "/api/tenant/modules", { tables_waiter: true });
  await env.app.listen({ port: 0, host: "127.0.0.1" });
  port = (env.app.server.address() as { port: number }).port;
});
afterAll(async () => { await env.close(); });

describe("live orders over WebSockets", () => {
  it("pushes new orders, status changes and payments with what a pop-up needs", async () => {
    const c = await connect(`/api/ws?ticket=${await ticket()}`);
    expect(c.opened).toEqual({ ok: true });
    expect(await c.until((x) => x.type === "ready")).toBeTruthy();
    const o = (await call("POST", "/api/orders", { tableId: m.table.id, items: [{ menuItemId: m.paneer.id, qty: 1 }] })).json();
    const created = await c.until((x) => x.type === "order.created");
    expect(created).toMatchObject({ orderId: o.id, number: o.number, tableLabel: "T1", source: "pos", status: "placed" });
    await call("POST", `/api/orders/${o.id}/status`, { status: "accepted" });
    expect(await c.until((x) => x.type === "order.updated" && x.status === "accepted")).toBeTruthy();
    await call("POST", `/api/orders/${o.id}/payments`, { method: "cash" });
    expect(await c.until((x) => x.type === "order.paid")).toMatchObject({ paymentStatus: "paid" });
    // nothing private rides along
    expect(JSON.stringify(c.got)).not.toContain(o.public_token);
    c.ws.close();
  });

  it("tells staff when a table calls for a waiter", async () => {
    const c = await connect(`/api/ws?ticket=${await ticket()}`);
    await env.app.inject({ method: "POST", url: `/api/public/r/live-cafe/tables/${m.table.qr_token}/call`, payload: { kind: "waiter" } });
    expect(await c.until((x) => x.type === "waiter.called")).toMatchObject({ tableLabel: "T1", callKind: "waiter" });
    c.ws.close();
  });

  it("tells staff about booking requests and stock running low", async () => {
    await call("PATCH", "/api/tenant/modules", { reservations: true, inventory: true });
    await call("PATCH", "/api/tenant", { settings: { reservations: { allowOnline: true } } });
    const c = await connect(`/api/ws?ticket=${await ticket()}`);
    await c.until((x) => x.type === "ready");
    const when = new Date(Date.now() + 2 * 86_400_000);
    when.setUTCHours(13, 0, 0, 0);
    const b = await env.app.inject({ method: "POST", url: "/api/public/r/live-cafe/reservations", payload: { guestName: "Asha", phone: "9876543210", partySize: 4, startsAt: when.toISOString() } });
    expect(b.statusCode).toBe(201);
    expect(await c.until((x) => x.type === "reservation.requested")).toMatchObject({ detail: "Party of 4" });
    const item = (await call("POST", "/api/inventory/items", { name: "Paneer", unit: "kg", lowStockLevel: 2, openingQty: 5 })).json();
    await call("POST", `/api/inventory/items/${item.id}/movements`, { kind: "wastage", qty: 1 });
    await new Promise((r) => setTimeout(r, 200));
    expect(c.got.some((x) => x.type === "stock.low")).toBe(false);
    await call("POST", `/api/inventory/items/${item.id}/movements`, { kind: "wastage", qty: 2.5 });
    expect(await c.until((x) => x.type === "stock.low")).toMatchObject({ detail: "Paneer" });
    // and the guest's name and phone stay off the wire
    expect(JSON.stringify(c.got)).not.toMatch(/Asha|9876543210/);
    c.ws.close();
  });

  it("never shows one restaurant's orders to another", async () => {
    const theirs = await connect(`/api/ws?ticket=${await ticket(other)}`);
    await theirs.until((x) => x.type === "ready");
    await call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty: 1 }] });
    await new Promise((r) => setTimeout(r, 300));
    expect(theirs.got.filter((x) => x.type !== "ready")).toEqual([]);
    theirs.ws.close();
  });

  it("gives a guest only their own order's status", async () => {
    const mine = (await env.app.inject({ method: "POST", url: "/api/public/r/live-cafe/orders", payload: { tableToken: m.table.qr_token, items: [{ menuItemId: m.paneer.id, qty: 1 }] } })).json();
    const someoneElse = (await env.app.inject({ method: "POST", url: "/api/public/r/live-cafe/orders", payload: { tableToken: m.table.qr_token, items: [{ menuItemId: m.lassi.id, qty: 1 }] } })).json();
    const g = await connect(`/api/public/orders/${mine.token}/ws`);
    expect(g.opened).toEqual({ ok: true });
    await call("POST", `/api/orders/${someoneElse.id}/status`, { status: "accepted" });
    await call("POST", `/api/orders/${mine.id}/status`, { status: "preparing" });
    const ev = await g.until((x) => x.type === "order.updated");
    expect(ev).toEqual({ type: "order.updated", status: "preparing", paymentStatus: "unpaid" });
    expect(g.got.filter((x) => x.type === "order.updated")).toHaveLength(1);
    g.ws.close();
  });

  it("answers ping with pong, so a page can spot a dead connection", async () => {
    const c = await connect(`/api/ws?ticket=${await ticket()}`);
    c.ws.send("ping");
    expect(await c.until((x) => x.type === "pong")).toBeTruthy();
    c.ws.close();
  });
});

describe("live socket security", () => {
  it("needs a valid ticket: not a login, not a forged or old one", async () => {
    expect((await connect("/api/ws")).opened).toEqual({ ok: false, status: 401 });
    expect((await connect(`/api/ws?ticket=${h.authorization.slice(7)}`)).opened).toEqual({ ok: false, status: 401 });
    expect((await connect("/api/ws?ticket=eyJhbGciOiJub25lIn0.e30.")).opened).toEqual({ ok: false, status: 401 });
    expect((await connect("/api/public/orders/not-a-real-token-123/ws")).opened).toMatchObject({ ok: false, status: 404 });
  });

  it("refuses another website's page, but takes Parosa's own site and apps", async () => {
    expect((await connect(`/api/ws?ticket=${await ticket()}`, { origin: "https://evil.example" })).opened).toEqual({ ok: false, status: 403 });
    const own = await connect(`/api/ws?ticket=${await ticket()}`, { origin: "https://app.parosa.example" });
    expect(own.opened).toEqual({ ok: true });
    own.ws.close();
    expect(originAllowed("capacitor://localhost", "https://app.parosa.example", "capacitor://localhost,app://parosa")).toBe(true);
    expect(originAllowed("app://parosa", "https://app.parosa.example", "capacitor://localhost,app://parosa")).toBe(true);
    expect(originAllowed("https://app.parosa.example.evil.com", "https://app.parosa.example", "")).toBe(false);
    // same server, reached by its local address
    expect(originAllowed("http://192.168.1.10:8080", "https://app.parosa.example", "", "192.168.1.10:8080")).toBe(true);
    expect(originAllowed("http://192.168.1.10:8080", "https://app.parosa.example", "", "192.168.1.11:8080")).toBe(false);
  });

  it("drops a connection when the person is switched off", async () => {
    await call("POST", "/api/staff", { name: "Wes", email: "w@live.cafe", password: "password123", role: "waiter" });
    const w = auth((await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug: "live-cafe", email: "w@live.cafe", password: "password123" } })).json().token);
    const t = await ticket(w);
    const id = (await env.ctx.db.query("SELECT id FROM users WHERE email='w@live.cafe'")).rows[0].id;
    await call("PATCH", `/api/staff/${id}`, { isActive: false });
    expect((await connect(`/api/ws?ticket=${t}`)).opened).toEqual({ ok: false, status: 401 });
  });

  it("refuses big messages from the client", async () => {
    const c = await connect(`/api/ws?ticket=${await ticket()}`);
    const closed = new Promise<number>((r) => c.ws.once("close", (code) => r(code)));
    c.ws.send("x".repeat(5000));
    expect(await closed).toBe(1009);
  });

  it("shares the limit on open live screens with the event stream", async () => {
    const socks = [];
    let refused = 0;
    for (let i = 0; i < 32; i++) {
      const c = await connect(`/api/ws?ticket=${await ticket()}`);
      if (c.opened.ok) socks.push(c);
      else if (c.opened.status === 429) refused++;
    }
    expect(socks.length).toBe(30);
    expect(refused).toBe(2);
    for (const s of socks) s.ws.close();
    await new Promise((r) => setTimeout(r, 200));
    const again = await connect(`/api/ws?ticket=${await ticket()}`);
    expect(again.opened).toEqual({ ok: true });
    again.ws.close();
  });
});
