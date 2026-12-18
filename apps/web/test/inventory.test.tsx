import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

let modules = ["inventory"];
let role = "manager";
vi.mock("../src/session", () => ({
  useSession: () => ({
    has: (m: string) => modules.includes(m),
    can: (...roles: string[]) => role === "owner" || roles.includes(role),
  }),
}));

import { InventoryPage } from "../src/staff/Inventory";

const items = [
  { id: "a", name: "Paneer", unit: "kg", sku: "", category: "Dairy", quantity: 1.5, low_stock_level: 2, avg_cost_paise: 34000, is_active: true, is_low: true },
  { id: "b", name: "Rice", unit: "kg", sku: "R1", category: "Grains", quantity: 20, low_stock_level: 5, avg_cost_paise: 6000, is_active: true, is_low: false },
];

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}
let calls: { url: string; init?: RequestInit }[] = [];

beforeEach(() => {
  modules = ["inventory"];
  role = "manager";
  calls = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.startsWith("/api/inventory/items?all=1")) return json({ items });
    if (url === "/api/inventory/summary") return json({ items: 2, stockValuePaise: 171000, low: [items[0]] });
    if (url === "/api/inventory/items/a/movements") return json({ ok: true }, 201);
    return json({ message: "not found" }, 404);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("inventory screen", () => {
  it("lists stock, flags low items and shows the totals", async () => {
    render(<InventoryPage />);
    expect(await screen.findByText("Paneer")).toBeTruthy();
    expect(screen.getByText("Low")).toBeTruthy();
    expect(await screen.findByText("₹1,710.00")).toBeTruthy();
    // Recipes and purchase orders stay hidden while their modules are off.
    expect(screen.queryByRole("tab", { name: "Recipes" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Purchase orders" })).toBeNull();
    fireEvent.click(screen.getByLabelText("Low stock only"));
    expect(screen.queryByText("Rice")).toBeNull();
  });

  it("records wastage for an item", async () => {
    render(<InventoryPage />);
    const row = (await screen.findByText("Paneer")).closest("tr")!;
    fireEvent.click(within(row).getByText("Update stock"));
    fireEvent.click(screen.getByRole("button", { name: "Wastage" }));
    fireEvent.change(screen.getByLabelText(/Amount wasted/), { target: { value: "0.25" } });
    fireEvent.change(screen.getByLabelText(/Note/), { target: { value: "Spoiled" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/inventory/items/a/movements")).toBe(true));
    const post = calls.find((c) => c.url === "/api/inventory/items/a/movements")!;
    expect(JSON.parse(post.init!.body as string)).toEqual({ kind: "wastage", qty: 0.25, reason: "Spoiled" });
  });

  it("hides edits from kitchen staff and shows the extra tabs when switched on", async () => {
    role = "kitchen";
    modules = ["inventory", "recipe_inventory", "supplier_pos"];
    render(<InventoryPage />);
    await screen.findByText("Paneer");
    expect(screen.queryByText("Add stock item")).toBeNull();
    expect(screen.queryByText("Update stock")).toBeNull();
    expect(screen.getByRole("tab", { name: "Recipes" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Suppliers" })).toBeTruthy();
  });
});
