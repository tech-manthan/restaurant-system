import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const signIn = vi.fn(async () => {});
vi.mock("../src/session", () => ({
  useSession: () => ({
    has: () => true,
    can: () => true,
    signIn,
    me: { tenant: { id: "t1", settings: { tax: { defaultRateBp: 500 } } } },
  }),
}));

import { OutletsPage } from "../src/staff/Outlets";

const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
let calls: { url: string; init?: RequestInit }[] = [];
let routes: Record<string, () => Promise<Response>> = {};
beforeEach(() => {
  calls = [];
  routes = {};
  signIn.mockClear();
  localStorage.setItem("rs.token", "x");
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const h = routes[`${init?.method ?? "GET"} ${url}`] ?? routes[url.split("?")[0]!];
    return h ? h() : json({ message: "not found" }, 404);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});
const page = () => render(<MemoryRouter><OutletsPage /></MemoryRouter>);
const group = {
  org: { id: "g1", name: "Chain Foods", isAdmin: true },
  outlets: [{ id: "t1", slug: "main", name: "Main", status: "active", isCurrent: true }, { id: "t2", slug: "andheri", name: "Andheri", status: "active", isCurrent: false }],
};

describe("outlets page", () => {
  it("starts a group", async () => {
    let started = false;
    routes["/api/org"] = () => json(started ? group : { org: null, outlets: [] });
    routes["POST /api/org"] = () => { started = true; return json(group, 201); };
    routes["/api/org/summary"] = () => json({ totals: { outlets: 2, orders: 0, salesPaise: 0, avgBillPaise: 0 }, outlets: [], topDishes: [] });
    page();
    fireEvent.change(await screen.findByLabelText(/Name of your group/), { target: { value: "Chain Foods" } });
    fireEvent.click(screen.getByText("Start a group"));
    expect(await screen.findByRole("heading", { name: "Chain Foods" })).toBeTruthy();
    expect(JSON.parse(String(calls.find((c) => c.init?.method === "POST")!.init!.body))).toEqual({ name: "Chain Foods" });
  });

  it("shows sales by outlet and switches to another outlet", async () => {
    routes["/api/org"] = () => json(group);
    routes["/api/org/summary"] = () => json({
      totals: { outlets: 2, orders: 3, salesPaise: 31800, avgBillPaise: 10600 },
      outlets: [{ id: "t2", name: "Andheri", slug: "andheri", orders: 2, cancelled: 0, salesPaise: 21200, avgBillPaise: 10600, openOrders: 1, lowStock: 2, isCurrent: false }],
      topDishes: [{ name: "Lassi", qty: 3, amountPaise: 31800, outlets: 2 }],
    });
    routes["POST /api/org/switch/t2"] = () => json({ token: "tok2" });
    page();
    expect((await screen.findAllByText("₹318.00")).length).toBe(2);
    expect(screen.getByText("₹212.00")).toBeTruthy();
    expect(screen.getByText("Lassi")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Outlets" }));
    fireEvent.click(await screen.findByText("Switch to it"));
    await waitFor(() => expect(signIn).toHaveBeenCalledWith("tok2"));
  });

  it("tells a non-owner they can't see the group", async () => {
    routes["/api/org"] = () => json({ org: { id: "g1", name: "Chain Foods", isAdmin: false }, outlets: [] });
    page();
    expect(await screen.findByText(/Only the group's owner/)).toBeTruthy();
  });
});
