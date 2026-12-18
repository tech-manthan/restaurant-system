import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DeliveryPage } from "../src/staff/Delivery";
import { orderSource, orderWhere } from "../src/lib/format";

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}
let calls: { url: string; init?: RequestInit }[] = [];
let routes: Record<string, () => Promise<Response>> = {};
const channel = (p: "swiggy" | "zomato", connected: boolean) => ({
  platform: p, label: p === "swiggy" ? "Swiggy" : "Zomato", connected, externalStoreId: connected ? "SW-1" : null,
  isActive: connected, autoAccept: false, hasApiToken: false, webhookUrl: `http://x/api/webhooks/delivery/${p}/cafe`,
});
beforeEach(() => {
  calls = [];
  routes = {
    "/api/delivery/channels": () => json({ mode: "mock", channels: [channel("swiggy", true), channel("zomato", false)] }),
    "/api/delivery/events": () => json({ events: [{ id: 1, platform: "swiggy", direction: "in", kind: "order.placed", ok: true, detail: null, createdAt: new Date().toISOString(), orderNumber: 12 }] }),
  };
  localStorage.setItem("rs.token", "x");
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

describe("delivery page", () => {
  it("shows practice mode, each platform's state and recent activity", async () => {
    render(<DeliveryPage />);
    expect(await screen.findByText(/Practice mode/)).toBeTruthy();
    expect(screen.getByText("Taking orders")).toBeTruthy();
    expect(screen.getByText("Not connected")).toBeTruthy();
    expect(screen.getByDisplayValue("http://x/api/webhooks/delivery/swiggy/cafe")).toBeTruthy();
    expect(await screen.findByText("New order")).toBeTruthy();
    expect(screen.getByText("#12")).toBeTruthy();
  });

  it("connects a platform and shows the secret once", async () => {
    routes["PUT /api/delivery/channels/zomato"] = () => json({ channel: channel("zomato", true), webhookSecret: "s3cret-value" });
    render(<DeliveryPage />);
    fireEvent.click(await screen.findByText("Connect Zomato"));
    fireEvent.change(screen.getByLabelText(/Zomato store id/), { target: { value: " ZO-9 " } });
    fireEvent.click(screen.getByText("Save"));
    expect(await screen.findByText("s3cret-value")).toBeTruthy();
    const put = calls.find((c) => c.init?.method === "PUT")!;
    expect(JSON.parse(String(put.init!.body))).toMatchObject({ externalStoreId: "ZO-9", isActive: true, autoAccept: false });
    expect(JSON.parse(String(put.init!.body))).not.toHaveProperty("apiToken");
  });
});

describe("order labels", () => {
  it("names the platform and rider state", () => {
    const o = { table_label: null, order_type: "delivery", source: "delivery", delivery_platform: "swiggy", external_order_id: "SW-9", delivery_status: "rider_assigned" };
    expect(orderWhere(o)).toBe("Swiggy SW-9 · rider assigned");
    expect(orderSource(o)).toBe("Swiggy");
    expect(orderWhere({ table_label: "T4", order_type: "dine_in", source: "qr" })).toBe("Table T4");
    expect(orderSource({ table_label: null, order_type: "takeaway", source: "pos" })).toBe("POS");
  });
});
