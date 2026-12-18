import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

let modules = ["tables_waiter", "reservations"];
let role = "manager";
vi.mock("../src/session", () => ({
  useSession: () => ({
    has: (m: string) => modules.includes(m),
    can: (...roles: string[]) => role === "owner" || roles.includes(role),
  }),
}));

import { FloorPage, placed, type FloorTable } from "../src/staff/Floor";
import { ReservationsPage } from "../src/staff/Reservations";
import { BookTable, WaitlistStatus } from "../src/guest/Booking";
import { GuestMenu } from "../src/guest/GuestMenu";

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}
const T = (over: Partial<FloorTable>): FloorTable => ({
  id: "t1", label: "T1", seats: 4, area: "", pos_x: 20, pos_y: 30, shape: "square", open_orders: 0, open_total_paise: 0,
  unpaid_orders: 0, oldest_at: null, open_calls: 0, reservation: null, state: "free", ...over,
});
const restaurant = {
  id: "r1", slug: "spice-route", name: "Spice Route",
  branding: { displayName: "", tagline: "", primaryColor: "#0F766E", logoUrl: "", coverUrl: "" },
  ordering: { allowPayLater: true, requirePrepay: false, acceptingOrders: true },
  tax: { pricesIncludeTax: false, gstRegistered: false },
  modules: ["qr_ordering", "tables_waiter", "reservations"],
  reservations: { allowOnline: true, maxPartySize: 8, maxDaysAhead: 30 },
};

let calls: { url: string; init?: RequestInit }[] = [];
let routes: Record<string, () => Promise<Response>> = {};
beforeEach(() => {
  modules = ["tables_waiter", "reservations"];
  role = "manager";
  calls = [];
  routes = {};
  localStorage.setItem("rs.token", "x");
  vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const h = routes[`${init?.method ?? "GET"} ${url}`] ?? routes[url];
    return h ? h() : json({ message: "not found" }, 404);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});
const body = (i: number) => JSON.parse(String(calls[i]!.init!.body));
const findCall = (method: string, url: string) => calls.findIndex((c) => c.url === url && (c.init?.method ?? "GET") === method);

describe("floor plan", () => {
  it("lays out unplaced tables on a grid", () => {
    const out = placed([T({ id: "a", pos_x: 0, pos_y: 0 }), T({ id: "b", pos_x: 0, pos_y: 0 }), T({ id: "c", pos_x: 0, pos_y: 0 })]);
    expect(new Set(out.map((t) => `${t.pos_x},${t.pos_y}`)).size).toBe(3);
    // A saved layout is left alone.
    expect(placed([T({ id: "a", pos_x: 40, pos_y: 50 })])[0]!.pos_x).toBe(40);
  });

  it("shows table states and lets staff answer a call", async () => {
    let calls1 = [{ id: "c1", table_id: "t2", table_label: "T2", kind: "bill", status: "open", created_at: new Date().toISOString(), acknowledged_by_name: null }];
    routes["/api/floor"] = () => json({
      tables: [T({}), T({ id: "t2", label: "T2", state: "attention", open_orders: 1, open_total_paise: 45000, open_calls: 1, pos_x: 60 })],
      calls: calls1,
    });
    routes["POST /api/floor/calls/c1/resolve"] = () => { calls1 = []; return json({ ok: true }); };
    render(<FloorPage />);
    expect(await screen.findByLabelText("Table T2, Needs you")).toBeTruthy();
    expect(screen.getByLabelText("Table T1, Free")).toBeTruthy();
    expect(screen.getByText(/wants the bill/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(findCall("POST", "/api/floor/calls/c1/resolve")).toBeGreaterThan(-1));
    await waitFor(() => expect(screen.queryByText(/wants the bill/)).toBeNull());
  });

  it("saves a changed layout", async () => {
    routes["/api/floor"] = () => json({ tables: [T({})], calls: [] });
    routes["PUT /api/floor/layout"] = () => json({ ok: true });
    render(<FloorPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit layout" }));
    fireEvent.click(screen.getByLabelText("Table T1, Free"));
    fireEvent.change(screen.getByDisplayValue("Square"), { target: { value: "round" } });
    fireEvent.click(screen.getByRole("button", { name: "Save layout" }));
    await waitFor(() => expect(findCall("PUT", "/api/floor/layout")).toBeGreaterThan(-1));
    expect(body(findCall("PUT", "/api/floor/layout"))).toEqual({ tables: [{ id: "t1", area: "", posX: 20, posY: 30, shape: "round" }] });
  });

  it("hides layout editing from waiters", async () => {
    role = "waiter";
    routes["/api/floor"] = () => json({ tables: [T({})], calls: [] });
    render(<FloorPage />);
    await screen.findByLabelText("Table T1, Free");
    expect(screen.queryByRole("button", { name: "Edit layout" })).toBeNull();
  });
});

describe("reservations", () => {
  it("confirms an online request and moves a booking along", async () => {
    const req = { id: "r1", number: 3, guest_name: "Asha", phone: "9876543210", party_size: 4, starts_at: "2026-12-24T14:00:00.000Z", duration_min: 90, table_id: null, table_label: null, status: "requested", source: "online", notes: "" };
    const booked = { ...req, id: "r2", number: 4, guest_name: "Ravi", status: "booked", source: "staff", table_label: "T3" };
    routes["/api/tables"] = () => json({ tables: [] });
    routes["/api/reservations?status=requested"] = () => json({ reservations: [req] });
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.startsWith("/api/reservations?date=")) return json({ reservations: [booked] });
      const h = routes[`${init?.method ?? "GET"} ${url}`] ?? routes[url];
      return h ? h() : json({ ok: true });
    });
    render(<ReservationsPage />);
    expect(await screen.findByText("Online requests to confirm")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(findCall("POST", "/api/reservations/r1/status")).toBeGreaterThan(-1));
    expect(body(findCall("POST", "/api/reservations/r1/status"))).toEqual({ status: "booked" });
    const row = (await screen.findByText("Ravi")).closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Seat" }));
    await waitFor(() => expect(findCall("POST", "/api/reservations/r2/status")).toBeGreaterThan(-1));
    expect(body(findCall("POST", "/api/reservations/r2/status"))).toEqual({ status: "seated" });
  });
});

describe("guest side", () => {
  it("calls a waiter from the table menu", async () => {
    routes["/api/public/r/spice-route/menu"] = () => json({ restaurant, categories: [], items: [], defaultTaxRateBp: 500 });
    routes["/api/public/r/spice-route/tables/tok"] = () => json({ label: "T4" });
    routes["POST /api/public/r/spice-route/tables/tok/call"] = () => json({ kind: "bill", status: "open" }, 201);
    render(<MemoryRouter initialEntries={["/r/spice-route/t/tok"]}><Routes><Route path="/r/:slug/t/:tableToken" element={<GuestMenu />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Ask for the bill" }));
    expect(await screen.findByText("The staff have been told.")).toBeTruthy();
    expect(body(findCall("POST", "/api/public/r/spice-route/tables/tok/call"))).toEqual({ kind: "bill" });
    expect(screen.getByRole("button", { name: "Asked" })).toHaveProperty("disabled", true);
  });

  it("sends a booking request", async () => {
    routes["/api/public/r/spice-route"] = () => json(restaurant);
    routes["POST /api/public/r/spice-route/reservations"] = () => json({ number: 1, token: "btok", status: "requested" }, 201);
    render(<MemoryRouter initialEntries={["/r/spice-route/book"]}><Routes><Route path="/r/:slug/book" element={<BookTable />} /><Route path="/b/:token" element={<div>status page</div>} /></Routes></MemoryRouter>);
    fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: "Asha" } });
    fireEvent.change(screen.getByLabelText(/Phone/), { target: { value: "9876543210" } });
    fireEvent.change(screen.getByLabelText(/People/), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Request booking" }));
    expect(await screen.findByText("status page")).toBeTruthy();
    const b = body(findCall("POST", "/api/public/r/spice-route/reservations"));
    expect(b).toMatchObject({ guestName: "Asha", phone: "9876543210", partySize: 3 });
    expect(Number.isNaN(Date.parse(b.startsAt))).toBe(false);
  });

  it("shows a waiting guest their place", async () => {
    routes["/api/public/waitlist/w1"] = () => json({ entry: { guestName: "Asha", partySize: 2, status: "waiting", quotedMin: 20, joinedAt: new Date().toISOString(), ahead: 2 }, restaurant });
    render(<MemoryRouter initialEntries={["/w/w1"]}><Routes><Route path="/w/:token" element={<WaitlistStatus />} /></Routes></MemoryRouter>);
    expect(await screen.findByText("2 parties ahead of you")).toBeTruthy();
  });
});
