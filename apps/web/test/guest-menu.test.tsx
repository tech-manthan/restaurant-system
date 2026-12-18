import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { GuestMenu } from "../src/guest/GuestMenu";

const restaurant = {
  id: "t1", slug: "spice-route", name: "Spice Route",
  branding: { displayName: "", tagline: "South Indian kitchen", primaryColor: "#0F766E", logoUrl: "", coverUrl: "" },
  ordering: { allowPayLater: true, requirePrepay: false, acceptingOrders: true },
  tax: { pricesIncludeTax: false, gstRegistered: true },
  modules: ["qr_ordering", "online_payments"],
};
const items = [
  { id: "11111111-1111-4111-8111-111111111111", category_id: "c1", name: "Masala Dosa", description: "Crisp and golden", price_paise: 12000, tax_rate_bp: null, is_veg: true, is_available: true, image_url: "", sort: 0, addons: [] },
  { id: "22222222-2222-4222-8222-222222222222", category_id: "c1", name: "Chicken 65", description: "", price_paise: 22000, tax_rate_bp: null, is_veg: false, is_available: false, image_url: "", sort: 1, addons: [] },
];

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

let calls: { url: string; init?: RequestInit }[] = [];

beforeEach(() => {
  localStorage.clear();
  calls = [];
  vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url === "/api/public/r/spice-route/menu") return json({ restaurant, categories: [{ id: "c1", name: "Dosas", sort: 0, is_active: true }], items, defaultTaxRateBp: 500 });
    if (url === "/api/public/r/spice-route/tables/tok123") return json({ label: "T4", seats: 4 });
    if (url === "/api/public/r/spice-route/orders") return json({ id: "o1", number: 7, token: "guesttok", status: "placed", paymentStatus: "unpaid", mustPayNow: false }, 201);
    return json({ message: "not found" }, 404);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/r/:slug/t/:tableToken" element={<GuestMenu />} />
        <Route path="/o/:token" element={<div>order page</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("guest QR menu", () => {
  it("shows the table, the menu and sold-out dishes", async () => {
    renderAt("/r/spice-route/t/tok123");
    expect(await screen.findByText("Masala Dosa")).toBeTruthy();
    expect(await screen.findByText("Table T4")).toBeTruthy();
    expect(screen.getByText("Sold out")).toBeTruthy();
    expect(screen.queryByLabelText("Add Chicken 65")).toBeNull();
  });

  it("adds a dish, shows the total with GST and places the order for the table", async () => {
    renderAt("/r/spice-route/t/tok123");
    fireEvent.click(await screen.findByLabelText("Add Masala Dosa"));
    fireEvent.click(screen.getByLabelText("One more Masala Dosa"));
    expect(screen.getByText(/2 items · ₹252/)).toBeTruthy();
    fireEvent.click(screen.getByText("View order"));
    fireEvent.click(screen.getByText("Place order"));
    await screen.findByText("order page");
    const post = calls.find((c) => c.url === "/api/public/r/spice-route/orders")!;
    const body = JSON.parse(String(post.init!.body));
    expect(body).toMatchObject({ tableToken: "tok123", orderType: "dine_in", items: [{ menuItemId: items[0]!.id, qty: 2, addonIds: [] }] });
    await waitFor(() => expect(JSON.parse(localStorage.getItem("rs.recentOrders")!)[0].token).toBe("guesttok"));
  });
});
