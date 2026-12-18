import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let h: Record<string, string>;
let m: Awaited<ReturnType<typeof seedMenu>>;
let t2: { id: string; qr_token: string };

async function call(method: string, url: string, payload?: unknown, headers: Record<string, string> | undefined = h) {
  return env.app.inject({ method: method as "GET", url, headers, payload: payload as object });
}
const guest = (method: string, url: string, payload?: unknown) => call(method, url, payload, {});

beforeAll(async () => {
  env = await setup();
  const { token } = await signup(env.app, "floor-cafe", "o@floor.cafe");
  h = auth(token);
  m = await seedMenu(env.app, token);
  t2 = (await call("POST", "/api/tables", { label: "T2", seats: 2 })).json();
  await env.ctx.db.query("UPDATE tenants SET plan='pro' WHERE slug='floor-cafe'");
});
afterAll(async () => { await env.close(); });

describe("floor plan and call-waiter", () => {
  it("stays off until switched on", async () => {
    expect((await call("GET", "/api/floor")).statusCode).toBe(403);
    expect((await guest("POST", `/api/public/r/floor-cafe/tables/${m.table.qr_token}/call`, { kind: "waiter" })).statusCode).toBe(403);
    const on = await call("PATCH", "/api/tenant/modules", { tables_waiter: true, split_bills: true, reservations: true });
    expect(on.statusCode).toBe(200);
  });

  it("saves the layout and shows table states", async () => {
    const lay = await call("PUT", "/api/floor/layout", { tables: [
      { id: m.table.id, area: "Patio", posX: 10, posY: 20, shape: "round" },
      { id: t2.id, area: "Inside", posX: 60, posY: 40 },
    ] });
    expect(lay.statusCode).toBe(200);
    const bad = await call("PUT", "/api/floor/layout", { tables: [{ id: m.table.id, posX: 101, posY: 0 }] });
    expect(bad.statusCode).toBe(400);
    await call("POST", "/api/orders", { tableId: m.table.id, items: [{ menuItemId: m.paneer.id, qty: 1 }] });
    const f = (await call("GET", "/api/floor")).json();
    const t1 = f.tables.find((t: { id: string }) => t.id === m.table.id);
    expect(t1).toMatchObject({ area: "Patio", pos_x: 10, shape: "round", state: "occupied", open_orders: 1 });
    expect(f.tables.find((t: { id: string }) => t.id === t2.id).state).toBe("free");
  });

  it("pages staff once per kind from the table QR and lets them clear it", async () => {
    const url = `/api/public/r/floor-cafe/tables/${t2.qr_token}/call`;
    expect((await guest("POST", url, { kind: "bill" })).statusCode).toBe(201);
    const again = await guest("POST", url, { kind: "bill" });
    expect(again.statusCode).toBe(200);
    expect((await guest("POST", url, { kind: "nonsense" })).statusCode).toBe(400);
    expect((await guest("POST", `/api/public/r/floor-cafe/tables/not-a-token/call`, {})).statusCode).toBe(404);
    const f = (await call("GET", "/api/floor")).json();
    expect(f.calls).toHaveLength(1);
    expect(f.tables.find((t: { id: string }) => t.id === t2.id).state).toBe("attention");
    const ack = await call("POST", `/api/floor/calls/${f.calls[0].id}/acknowledge`);
    expect(ack.json().status).toBe("acknowledged");
    expect((await call("POST", `/api/floor/calls/${f.calls[0].id}/resolve`)).json().status).toBe("resolved");
    expect((await call("GET", "/api/floor")).json().calls).toHaveLength(0);
    // a fresh call is allowed after the last one was cleared
    expect((await guest("POST", url, { kind: "bill" })).statusCode).toBe(201);
  });

  it("keeps fields a partial update didn't send", async () => {
    const r = await call("PATCH", `/api/tables/${t2.id}`, { label: "T2 window" });
    expect(r.json()).toMatchObject({ label: "T2 window", seats: 2, is_active: true });
    await call("PATCH", `/api/tables/${t2.id}`, { label: "T2" });
  });

  it("moves an order to another table", async () => {
    const o = (await call("POST", "/api/orders", { tableId: m.table.id, items: [{ menuItemId: m.lassi.id, qty: 1 }] })).json();
    const mv = await call("POST", `/api/orders/${o.id}/move`, { tableId: t2.id });
    expect(mv.json().tableLabel).toBe("T2");
    expect((await call("GET", `/api/orders/${o.id}`)).json().table_label).toBe("T2");
  });

  it("keeps other restaurants out", async () => {
    const other = await signup(env.app, "floor-rival", "o@rival.cafe");
    await env.ctx.db.query("UPDATE tenants SET plan='pro' WHERE slug='floor-rival'");
    const oh = auth(other.token);
    await call("PATCH", "/api/tenant/modules", { tables_waiter: true }, oh);
    const rivalTable = (await call("POST", "/api/tables", { label: "R1" }, oh)).json();
    expect((await call("PUT", "/api/floor/layout", { tables: [{ id: m.table.id, posX: 1, posY: 1 }] }, oh)).statusCode).toBe(404);
    expect((await call("GET", "/api/floor", undefined, oh)).json().calls).toHaveLength(0);
    const o = (await call("POST", "/api/orders", { tableId: m.table.id, items: [{ menuItemId: m.lassi.id, qty: 1 }] })).json();
    expect((await call("POST", `/api/orders/${o.id}/move`, { tableId: rivalTable.id })).statusCode).toBe(404);
  });
});

describe("split bills", () => {
  let order: { id: string; total_paise: number; items: { id: string; qty: number; total_paise: number }[] };

  it("splits equally and takes each part at the counter", async () => {
    order = (await call("POST", "/api/orders", { tableId: m.table.id, items: [{ menuItemId: m.paneer.id, qty: 1 }, { menuItemId: m.lassi.id, qty: 2 }] })).json();
    const s = await call("PUT", `/api/orders/${order.id}/splits`, { mode: "equal", parts: 3 });
    expect(s.statusCode).toBe(200);
    const parts = s.json().splits as { id: string; amount_paise: number }[];
    expect(parts).toHaveLength(3);
    expect(parts.reduce((a, p) => a + p.amount_paise, 0)).toBe(order.total_paise);
    // the whole bill can't be taken in one go once a part is paid
    const p1 = await call("POST", `/api/orders/${order.id}/payments`, { method: "cash", splitId: parts[0]!.id });
    expect(p1.statusCode).toBe(200);
    expect(p1.json().order.payment_status).not.toBe("paid");
    expect(p1.json().invoice).toBeNull();
    expect((await call("POST", `/api/orders/${order.id}/payments`, { method: "cash" })).statusCode).toBe(409);
    expect((await call("POST", `/api/orders/${order.id}/payments`, { method: "cash", splitId: parts[0]!.id })).statusCode).toBe(409);
    expect((await call("PUT", `/api/orders/${order.id}/splits`, { mode: "equal", parts: 2 })).statusCode).toBe(409);
    await call("POST", `/api/orders/${order.id}/payments`, { method: "upi", splitId: parts[1]!.id });
    const last = await call("POST", `/api/orders/${order.id}/payments`, { method: "card", splitId: parts[2]!.id });
    expect(last.json().order.payment_status).toBe("paid");
    expect(last.json().order.payment_method).toBe("split");
    expect(last.json().invoice).toBeTruthy();
    const paid = await env.ctx.db.query("SELECT sum(amount_paise)::int AS s FROM payments WHERE order_id=$1 AND status='captured'", [order.id]);
    expect(paid.rows[0].s).toBe(order.total_paise);
  });

  it("splits by items, checks every item is covered, and lets a guest pay their part online", async () => {
    const o = (await call("POST", "/api/orders", { tableId: m.table.id, items: [{ menuItemId: m.paneer.id, qty: 1 }, { menuItemId: m.lassi.id, qty: 2 }] })).json();
    const [paneer, lassi] = o.items as { id: string; total_paise: number }[];
    const missing = await call("PUT", `/api/orders/${o.id}/splits`, { mode: "items", groups: [[{ orderItemId: paneer!.id, qty: 1 }], [{ orderItemId: lassi!.id, qty: 1 }]] });
    expect(missing.statusCode).toBe(400);
    const foreign = await call("PUT", `/api/orders/${o.id}/splits`, { mode: "items", groups: [[{ orderItemId: order.items[0]!.id, qty: 1 }], [{ orderItemId: lassi!.id, qty: 2 }]] });
    expect(foreign.statusCode).toBe(400);
    const ok = await call("PUT", `/api/orders/${o.id}/splits`, {
      mode: "items",
      groups: [[{ orderItemId: paneer!.id, qty: 1 }, { orderItemId: lassi!.id, qty: 1 }], [{ orderItemId: lassi!.id, qty: 1 }]],
    });
    const parts = ok.json().splits as { id: string; amount_paise: number }[];
    expect(parts[0]!.amount_paise + parts[1]!.amount_paise).toBe(o.total_paise);

    // guest view shows the parts, and the amount comes from the server
    const gv = (await guest("GET", `/api/public/orders/${o.public_token}`)).json();
    expect(gv.splits).toHaveLength(2);
    expect((await guest("POST", `/api/public/orders/${o.public_token}/pay`, {})).statusCode).toBe(409);
    const ck = (await guest("POST", `/api/public/orders/${o.public_token}/pay`, { splitId: parts[1]!.id })).json();
    expect(ck.amountPaise).toBe(parts[1]!.amount_paise);
    // staff can't take the same part at the counter while the guest is mid-payment
    expect((await call("POST", `/api/orders/${o.id}/payments`, { method: "cash", splitId: parts[1]!.id })).statusCode).toBe(409);
    const sig = (await guest("POST", `/api/public/orders/${o.public_token}/pay/mock-complete`, { razorpay_order_id: ck.providerOrderId })).json();
    const v = await guest("POST", `/api/public/orders/${o.public_token}/pay/verify`, sig);
    expect(v.statusCode).toBe(200);
    expect(v.json().order.paymentStatus).not.toBe("paid");
    // replaying the same capture doesn't pay the other part
    await guest("POST", `/api/public/orders/${o.public_token}/pay/verify`, sig);
    const after = (await guest("GET", `/api/public/orders/${o.public_token}`)).json();
    expect(after.splits.map((s: { status: string }) => s.status)).toEqual(["open", "paid"]);
    const fin = await call("POST", `/api/orders/${o.id}/payments`, { method: "cash", splitId: parts[0]!.id });
    expect(fin.json().order.payment_status).toBe("paid");
    expect(fin.json().order.payment_method).toBe("split");
  });

  it("refuses to split while the guest is paying the whole bill online", async () => {
    const o = (await call("POST", "/api/orders", { tableId: m.table.id, items: [{ menuItemId: m.lassi.id, qty: 1 }] })).json();
    await guest("POST", `/api/public/orders/${o.public_token}/pay`, {});
    expect((await call("PUT", `/api/orders/${o.id}/splits`, { mode: "equal", parts: 2 })).statusCode).toBe(409);
    expect((await call("POST", `/api/orders/${o.id}/payments`, { method: "cash" })).statusCode).toBe(409);
  });
});

describe("reservations and waitlist", () => {
  const inHours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();

  it("books tables and refuses double-booking", async () => {
    const a = await call("POST", "/api/reservations", { guestName: "Asha", phone: "9876543210", partySize: 4, startsAt: inHours(3), tableId: m.table.id });
    expect(a.statusCode).toBe(201);
    expect(a.json()).toMatchObject({ number: 1, status: "booked", table_label: "T1" });
    const clash = await call("POST", "/api/reservations", { guestName: "Bo", partySize: 2, startsAt: inHours(3.5), tableId: m.table.id });
    expect(clash.statusCode).toBe(409);
    const later = await call("POST", "/api/reservations", { guestName: "Bo", partySize: 2, startsAt: inHours(5), tableId: m.table.id });
    expect(later.statusCode).toBe(201);
    const move = await call("PATCH", `/api/reservations/${later.json().id}`, { startsAt: inHours(3) });
    expect(move.statusCode).toBe(409);
    const seat = await call("POST", `/api/reservations/${a.json().id}/status`, { status: "seated" });
    expect(seat.json().status).toBe("seated");
    expect((await call("POST", `/api/reservations/${a.json().id}/status`, { status: "booked" })).statusCode).toBe(409);
    const list = (await call("GET", "/api/reservations")).json();
    expect(list.reservations).toHaveLength(2);
  });

  it("takes online requests only when allowed, with limits", async () => {
    const body = { guestName: "Chitra", phone: "+91 98765 43210", partySize: 2, startsAt: inHours(26) };
    expect((await guest("POST", "/api/public/r/floor-cafe/reservations", body)).statusCode).toBe(403);
    await call("PATCH", "/api/tenant", { settings: { reservations: { allowOnline: true, maxPartySize: 6, maxDaysAhead: 7 } } });
    const pub = (await guest("GET", "/api/public/r/floor-cafe")).json();
    expect(pub.reservations.allowOnline).toBe(true);
    expect((await guest("POST", "/api/public/r/floor-cafe/reservations", { ...body, partySize: 9 })).statusCode).toBe(400);
    expect((await guest("POST", "/api/public/r/floor-cafe/reservations", { ...body, startsAt: inHours(-1) })).statusCode).toBe(400);
    expect((await guest("POST", "/api/public/r/floor-cafe/reservations", { ...body, startsAt: inHours(24 * 30) })).statusCode).toBe(400);
    expect((await guest("POST", "/api/public/r/floor-cafe/reservations", { ...body, phone: "<script>" })).statusCode).toBe(400);
    const r = await guest("POST", "/api/public/r/floor-cafe/reservations", body);
    expect(r.statusCode).toBe(201);
    expect(r.json().status).toBe("requested");
    const view = (await guest("GET", `/api/public/reservations/${r.json().token}`)).json();
    expect(view.reservation).toMatchObject({ guest_name: "Chitra", status: "requested" });
    expect(view.reservation.phone).toBeUndefined();
    expect(view.reservation.tenant_id).toBeUndefined();
    const staffList = (await call("GET", "/api/reservations?status=requested")).json().reservations;
    expect(staffList).toHaveLength(1);
    expect((await guest("POST", `/api/public/reservations/${r.json().token}/cancel`)).json().status).toBe("cancelled");
    expect((await guest("POST", `/api/public/reservations/${r.json().token}/cancel`)).statusCode).toBe(409);
  });

  it("runs a waitlist with a guest position link", async () => {
    const a = (await call("POST", "/api/waitlist", { guestName: "Dev", partySize: 3, quotedMin: 20 })).json();
    const b = (await call("POST", "/api/waitlist", { guestName: "Esha", partySize: 2 })).json();
    expect((await guest("GET", `/api/public/waitlist/${b.public_token}`)).json().entry.ahead).toBe(1);
    await call("POST", `/api/waitlist/${a.id}/status`, { status: "notified" });
    const s = await call("POST", `/api/waitlist/${a.id}/status`, { status: "seated", tableId: t2.id });
    expect(s.json()).toMatchObject({ status: "seated", table_label: "T2" });
    expect((await guest("GET", `/api/public/waitlist/${b.public_token}`)).json().entry.ahead).toBe(0);
    expect((await call("POST", `/api/waitlist/${a.id}/status`, { status: "left" })).statusCode).toBe(404);
  });

  it("keeps kitchen staff off the floor tools", async () => {
    await call("POST", "/api/staff", { name: "Kiran", email: "k@floor.cafe", password: "password123", role: "kitchen" });
    const k = auth((await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug: "floor-cafe", email: "k@floor.cafe", password: "password123" } })).json().token);
    expect((await call("GET", "/api/reservations", undefined, k)).statusCode).toBe(403);
    expect((await call("PUT", "/api/floor/layout", { tables: [{ id: t2.id, posX: 1, posY: 1 }] }, k)).statusCode).toBe(403);
    expect((await call("GET", "/api/floor", undefined, k)).statusCode).toBe(200);
  });
});
