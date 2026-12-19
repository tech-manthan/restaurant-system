import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

let modules = ["coupons", "loyalty", "feedback", "whatsapp_bills", "staff_shifts"];
let role = "manager";
vi.mock("../src/session", () => ({
  useSession: () => ({
    has: (m: string) => modules.includes(m),
    can: (...roles: string[]) => role === "owner" || roles.includes(role),
    me: { tenant: { settings: { tax: { pricesIncludeTax: false } } } },
  }),
}));

import { CouponsPage } from "../src/staff/Coupons";
import { Discounts } from "../src/staff/OrderExtras";
import { FeedbackPage } from "../src/staff/Feedback";
import { Feedback } from "../src/guest/Extras";
import { MyTime } from "../src/staff/StaffTime";
import type { Order } from "../src/lib/types";

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}
let calls: { url: string; init?: RequestInit }[] = [];
let routes: Record<string, () => Promise<Response>> = {};
beforeEach(() => {
  modules = ["coupons", "loyalty", "feedback", "whatsapp_bills", "staff_shifts"];
  role = "manager";
  calls = [];
  routes = {};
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
const sent = (method: string, url: string) => {
  const c = calls.find((x) => x.url === url && (x.init?.method ?? "GET") === method);
  return c ? JSON.parse(String(c.init!.body ?? "null")) : undefined;
};

const order = (over: Partial<Order> = {}): Order => ({
  id: "o1", number: 7, table_label: "T1", source: "pos", order_type: "dine_in", status: "placed", payment_status: "unpaid", payment_method: null,
  customer_name: "Ravi", customer_phone: "9876543210", notes: null, subtotal_paise: 28000, tax_paise: 1400, round_off_paise: 0, total_paise: 29400,
  public_token: "tok", kitchen_visible: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), items: [],
  discount_paise: 0, coupon_id: null, loyalty_points_used: 0, ...over,
});

describe("coupons page", () => {
  it("makes a percent coupon in basis points", async () => {
    routes["/api/coupons"] = () => json({ coupons: [] });
    routes["POST /api/coupons"] = () => json({ id: "c1" }, 201);
    render(<MemoryRouter><CouponsPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "New coupon" }));
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "diwali" } });
    fireEvent.change(screen.getByLabelText("Percent off"), { target: { value: "12.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save coupon" }));
    await waitFor(() => expect(sent("POST", "/api/coupons")).toBeTruthy());
    expect(sent("POST", "/api/coupons")).toMatchObject({ code: "DIWALI", kind: "percent", value: 1250, maxDiscountPaise: null, guestCanApply: true });
  });
});

describe("discounts on an order", () => {
  it("applies a coupon and offers the guest's points", async () => {
    routes["/api/orders/o1/customer"] = () => json({ customer: { points: 400, pendingPoints: 0, verified: true, maxRedeemable: 300 }, pointValuePaise: 25, minRedeemPoints: 100 });
    routes["POST /api/orders/o1/coupon"] = () => json(order({ coupon_id: "c1", discount_paise: 2800 }));
    const changed = vi.fn();
    render(<Discounts order={order()} onChanged={changed} />);
    expect(await screen.findByText(/400 points\. Up to 300 can be used/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Coupon code"), { target: { value: "save10" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(changed).toHaveBeenCalled());
    expect(sent("POST", "/api/orders/o1/coupon")).toEqual({ code: "SAVE10" });
  });

  it("uses points only with the code texted to the guest", async () => {
    routes["/api/orders/o1/customer"] = () => json({ customer: { points: 0, pendingPoints: 380, verified: false, maxRedeemable: 300 }, pointValuePaise: 25, minRedeemPoints: 100 });
    routes["POST /api/orders/o1/loyalty/code"] = () => json({ sent: true });
    routes["POST /api/orders/o1/loyalty"] = () => json(order({ loyalty_points_used: 200 }));
    const changed = vi.fn();
    render(<Discounts order={order()} onChanged={changed} />);
    expect(await screen.findByText(/380 points.*checked with the code/)).toBeTruthy();
    expect(screen.queryByLabelText("Points to use")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Text the guest a code" }));
    fireEvent.change(await screen.findByLabelText("Code from the guest's phone"), { target: { value: "12a3456" } });
    fireEvent.change(screen.getByLabelText("Points to use"), { target: { value: "200" } });
    fireEvent.click(screen.getByRole("button", { name: "Use points" }));
    await waitFor(() => expect(changed).toHaveBeenCalled());
    expect(sent("POST", "/api/orders/o1/loyalty")).toEqual({ points: 200, code: "123456" });
  });

  it("hides points from waiters and hides everything once paid", async () => {
    role = "waiter";
    routes["/api/orders/o1/customer"] = () => json({ customer: { points: 400, pendingPoints: 0, verified: true, maxRedeemable: 300 }, pointValuePaise: 25, minRedeemPoints: 100 });
    const { unmount } = render(<Discounts order={order()} onChanged={() => {}} />);
    await screen.findByLabelText("Coupon code");
    expect(screen.queryByLabelText("Points to use")).toBeNull();
    unmount();
    render(<Discounts order={order({ payment_status: "paid" })} onChanged={() => {}} />);
    expect(screen.queryByLabelText("Coupon code")).toBeNull();
  });
});

describe("guest feedback", () => {
  it("sends stars and shows the review link only when it's https", async () => {
    routes["POST /api/public/orders/tok/feedback"] = () => json({ ok: true, reviewUrl: "https://g.page/r/x" }, 201);
    render(<Feedback token="tok" state={{ given: false, reviewUrl: null }} onSent={() => {}} />);
    fireEvent.click(screen.getAllByRole("radio", { name: "5 stars" })[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));
    const link = await screen.findByRole("link", { name: "Share a review online" });
    expect(link.getAttribute("href")).toBe("https://g.page/r/x");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(sent("POST", "/api/public/orders/tok/feedback")).toMatchObject({ rating: 5 });
  });

  it("never links to a non-https review address", () => {
    render(<Feedback token="tok" state={{ given: true, reviewUrl: "javascript:alert(1)" }} onSent={() => {}} />);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows guest comments as text, not HTML", async () => {
    routes["/api/feedback?days=30"] = () => json({
      summary: { count: 1, rating: 1, food: null, service: null, ambience: null, unhappy: 1 },
      feedback: [{ id: "f1", rating: 1, food: null, service: null, ambience: null, comment: "<img src=x onerror=alert(1)>", createdAt: new Date().toISOString(), orderNumber: 3, table: null, customerName: null }],
    });
    const { container } = render(<FeedbackPage />);
    expect(await screen.findByText("<img src=x onerror=alert(1)>")).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("staff time", () => {
  it("clocks in", async () => {
    let open: unknown = null;
    routes["/api/me/attendance"] = () => json({ open, upcoming: [] });
    routes["POST /api/attendance/clock-in"] = () => { open = { id: "a1", clockInAt: new Date().toISOString() }; return json(open, 201); };
    render(<MemoryRouter><Routes><Route path="*" element={<MyTime />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Clock in" }));
    expect(await screen.findByText("You're clocked in")).toBeTruthy();
  });
});
