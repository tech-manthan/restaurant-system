import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

let role = "cashier";
vi.mock("../src/session", () => ({
  useSession: () => ({
    has: (m: string) => ["pos", "offline_billing"].includes(m),
    can: (...roles: string[]) => roles.includes(role),
    me: { tenant: { id: "t1", settings: { tax: { pricesIncludeTax: false, gstRegistered: true, defaultRateBp: 500, roundToRupee: true } } } },
  }),
}));

import { PosPage } from "../src/staff/Pos";
import { queued, queueBill, saveBundle, syncNow } from "../src/lib/offline";

const bundle = {
  savedAt: "2026-12-18T10:00:00Z",
  tax: { pricesIncludeTax: false, gstRegistered: true, defaultRateBp: 500, roundToRupee: true },
  categories: [{ id: "c1", name: "Mains", sort: 0, is_active: true }],
  items: [{ id: "11111111-1111-4111-8111-111111111111", category_id: "c1", name: "Dal", description: "", price_paise: 20000, tax_rate_bp: null, is_veg: true, is_available: true, image_url: "", sort: 0, addons: [] }],
  tables: [{ id: "22222222-2222-4222-8222-222222222222", label: "T1", seats: 4, is_active: true, sort: 0 }],
};

let calls: { url: string; init?: RequestInit }[] = [];
let respond: (url: string, init?: RequestInit) => Promise<Response>;
const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));

beforeEach(() => {
  role = "cashier";
  calls = [];
  localStorage.setItem("rs.token", "x");
  respond = () => Promise.reject(new TypeError("Failed to fetch"));
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return respond(url, init);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("offline POS", () => {
  it("bills from the saved menu with no internet and queues the bill", async () => {
    saveBundle("t1", bundle);
    render(<PosPage />);
    expect(await screen.findByText(/billing from the menu saved on this device/)).toBeTruthy();
    fireEvent.click(screen.getByText("Dal"));
    fireEvent.click(screen.getByText("Send to kitchen"));
    expect(await screen.findByText("No internet")).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/already served/));
    fireEvent.click(screen.getByText("Paid by cash"));
    expect(await screen.findByText("Offline bill 1")).toBeTruthy();
    const q = queued("t1");
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ paidBy: "cash", served: true, clientTotalPaise: 21000, localNumber: 1, items: [{ menuItemId: bundle.items[0].id, qty: 1 }] });
  });

  it("hides payment choices from waiters", async () => {
    role = "waiter";
    saveBundle("t1", bundle);
    render(<PosPage />);
    fireEvent.click(await screen.findByText("Dal"));
    fireEvent.click(screen.getByText("Send to kitchen"));
    await screen.findByText("No internet");
    expect(screen.queryByText("Paid by cash")).toBeNull();
    fireEvent.click(screen.getByText("Save, not paid yet"));
    expect(queued("t1")[0].paidBy).toBeNull();
  });
});

describe("sync", () => {
  it("removes saved bills, keeps refused ones with the reason, and sends one request", async () => {
    const a = queueBill("t1", { items: [{ menuItemId: bundle.items[0].id, qty: 1, addonIds: [] }], orderType: "dine_in", paidBy: null, served: false, clientTotalPaise: 21000 });
    const b = queueBill("t1", { items: [{ menuItemId: bundle.items[0].id, qty: 2, addonIds: [] }], orderType: "dine_in", paidBy: null, served: false, clientTotalPaise: 42000 });
    expect(a.key).not.toBe(b.key);
    expect(a.key).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    respond = (_u, init) => {
      const body = JSON.parse(String(init!.body));
      return json({ results: [{ key: body.orders[0].key, ok: true }, { key: body.orders[1].key, ok: false, error: "No longer on the menu" }] });
    };
    const [r1, r2] = await Promise.all([syncNow("t1"), syncNow("t1")]);
    expect(r1).toBe(r2);
    expect(calls.filter((c) => c.url === "/api/offline/sync")).toHaveLength(1);
    const left = queued("t1");
    expect(left.map((x) => x.key)).toEqual([b.key]);
    expect(left[0].error).toBe("No longer on the menu");
  });

  it("keeps everything when the network is still down", async () => {
    queueBill("t1", { items: [{ menuItemId: bundle.items[0].id, qty: 1, addonIds: [] }], orderType: "takeaway", paidBy: "upi", served: true, clientTotalPaise: 21000 });
    await expect(syncNow("t1")).rejects.toThrow();
    expect(queued("t1")).toHaveLength(1);
  });
});
