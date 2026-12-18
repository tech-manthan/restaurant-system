import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let h: Record<string, string>;
let waiter: Record<string, string>;
let waiterId: string;
let cookId: string;
let otherUser: string;

async function call(method: string, url: string, payload?: unknown, headers: Record<string, string> = h) {
  return env.app.inject({ method: method as "GET", url, headers, payload: payload as object });
}
const iso = (d: Date) => d.toISOString();
const hoursFromNow = (n: number) => iso(new Date(Date.now() + n * 3600_000));

beforeAll(async () => {
  env = await setup();
  const { token } = await signup(env.app, "shift-cafe", "o@shift.cafe");
  h = auth(token);
  await env.ctx.db.query("UPDATE tenants SET plan='pro'");
  waiterId = (await call("POST", "/api/staff", { name: "Wasim", email: "w@shift.cafe", password: "password123", role: "waiter" })).json().id;
  cookId = (await call("POST", "/api/staff", { name: "Kavya", email: "k@shift.cafe", password: "password123", role: "kitchen" })).json().id;
  waiter = auth((await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug: "shift-cafe", email: "w@shift.cafe", password: "password123" } })).json().token);
  const o = await signup(env.app, "elsewhere", "o@else.where");
  otherUser = (await env.ctx.db.query("SELECT id FROM users WHERE email='o@else.where'")).rows[0].id;
  void o;
});
afterAll(async () => { await env.close(); });

describe("shifts and attendance", () => {
  it("stays off until switched on", async () => {
    expect((await call("POST", "/api/attendance/clock-in", undefined, waiter)).statusCode).toBe(403);
    expect((await call("PATCH", "/api/tenant/modules", { staff_shifts: true })).statusCode).toBe(200);
  });

  it("plans shifts without double-booking anyone", async () => {
    const s = await call("POST", "/api/shifts", { userId: waiterId, startsAt: hoursFromNow(1), endsAt: hoursFromNow(9) });
    expect(s.statusCode).toBe(201);
    expect((await call("POST", "/api/shifts", { userId: waiterId, startsAt: hoursFromNow(8), endsAt: hoursFromNow(10) })).statusCode).toBe(409);
    expect((await call("POST", "/api/shifts", { userId: waiterId, startsAt: hoursFromNow(1), endsAt: hoursFromNow(20) })).statusCode).toBe(400);
    expect((await call("POST", "/api/shifts", { userId: otherUser, startsAt: hoursFromNow(1), endsAt: hoursFromNow(2) })).statusCode).toBe(400);
    expect((await call("POST", "/api/shifts", { userId: waiterId, startsAt: hoursFromNow(30), endsAt: hoursFromNow(32) }, waiter)).statusCode).toBe(403);
    const mine = (await call("GET", "/api/me/attendance", undefined, waiter)).json();
    expect(mine.upcoming).toHaveLength(1);
    const week = (await call("GET", `/api/shifts?from=${encodeURIComponent(hoursFromNow(-1))}&to=${encodeURIComponent(hoursFromNow(48))}`, undefined, waiter)).json();
    expect(week.shifts[0]).toMatchObject({ name: "Wasim", role: "waiter" });
  });

  it("clocks people in and out once at a time", async () => {
    expect((await call("POST", "/api/attendance/clock-in", undefined, waiter)).statusCode).toBe(201);
    expect((await call("POST", "/api/attendance/clock-in", undefined, waiter)).statusCode).toBe(409);
    expect((await call("POST", "/api/attendance/clock-out", undefined, waiter)).statusCode).toBe(200);
    expect((await call("POST", "/api/attendance/clock-out", undefined, waiter)).statusCode).toBe(409);
    expect((await call("GET", `/api/attendance?from=${encodeURIComponent(hoursFromNow(-1))}&to=${encodeURIComponent(hoursFromNow(1))}`, undefined, waiter)).statusCode).toBe(403);
  });
});

describe("tips", () => {
  const from = hoursFromNow(-10);
  const to = hoursFromNow(1);

  it("shares tips by hours worked and pays each tip out once", async () => {
    // a manager fixes the times: waiter 6h, cook 3h
    const list = (await call("GET", `/api/attendance?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)).json().attendance;
    await call("PATCH", `/api/attendance/${list[0].id}`, { clockInAt: hoursFromNow(-8), clockOutAt: hoursFromNow(-2) });
    await env.ctx.db.query("INSERT INTO attendance (tenant_id, user_id, clock_in_at, clock_out_at) SELECT tenant_id, id, now() - interval '5 hours', now() - interval '2 hours' FROM users WHERE id=$1", [cookId]);
    expect((await call("POST", "/api/tips", { amountPaise: 1000, method: "cash" }, waiter)).statusCode).toBe(403);
    await call("POST", "/api/tips", { amountPaise: 60001, method: "cash" });
    await call("POST", "/api/tips", { amountPaise: 30000, method: "upi" });
    const s = (await call("GET", `/api/tips/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)).json();
    expect(s.totalPaise).toBe(90001);
    const share = Object.fromEntries(s.shares.map((x: { name: string; sharePaise: number }) => [x.name, x.sharePaise]));
    expect(share.Wasim + share.Kavya).toBe(90001);
    expect(share.Wasim).toBe(60001);
    const p = await call("POST", "/api/tips/payouts", { from, to });
    expect(p.statusCode).toBe(201);
    expect((await call("POST", "/api/tips/payouts", { from, to })).statusCode).toBe(409);
  });

  it("won't record a tip against another restaurant's order", async () => {
    const r = await call("POST", "/api/tips", { amountPaise: 100, method: "cash", orderId: "00000000-0000-4000-8000-000000000000" });
    expect(r.statusCode).toBe(400);
  });
});
