import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("../src/session", () => ({
  useSession: () => ({ has: () => true, can: () => true, me: { tenant: { id: "t1", settings: {} } } }),
}));

import { deviceId, queueBill, refreshBundle } from "../src/lib/offline";
import { OfflineReviewPage } from "../src/staff/OfflineReview";
import { VerifyPhone } from "../src/guest/Extras";

const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
let calls: { url: string; init?: RequestInit }[] = [];
let routes: Record<string, () => Promise<Response>> = {};
beforeEach(() => {
  calls = [];
  routes = {};
  localStorage.setItem("rs.token", "x");
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const h = routes[`${init?.method ?? "GET"} ${url.split("?")[0]}`] ?? routes[url.split("?")[0]!];
    return h ? h() : json({ message: "not found" }, 404);
  });
  vi.stubGlobal("confirm", () => true);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});
const body = (method: string, url: string) => {
  const c = calls.find((x) => x.url === url && (x.init?.method ?? "GET") === method);
  return c ? JSON.parse(String(c.init!.body ?? "null")) : undefined;
};

describe("offline pass", () => {
  it("asks for the bundle for this device and puts its pass on each bill", async () => {
    routes["/api/offline/bundle"] = () => json({ savedAt: "2026-12-19T00:00:00Z", pass: "signed-pass-0123456789", tax: {}, categories: [], items: [], tables: [] });
    await refreshBundle("t1");
    expect(calls[0]!.url).toBe(`/api/offline/bundle?deviceId=${deviceId()}`);
    const b = queueBill("t1", { items: [], orderType: "dine_in", paidBy: null, served: false, clientTotalPaise: 0 });
    expect(b.pass).toBe("signed-pass-0123456789");
  });
});

describe("offline bills to check", () => {
  it("lists held bills with their reasons and lets a manager keep or reject them", async () => {
    routes["/api/offline/review"] = () =>
      json({ bills: [{ orderId: "o1", number: 41, device: "dev-a", localNumber: 7, madeAt: "2026-12-10T10:00:00Z", syncedAt: "2026-12-19T00:00:00Z", syncedBy: "Cas", totalPaise: 29400, deviceTotalPaise: 19400, paymentStatus: "paid", reasons: [{ key: "before_pass", text: "Dated before the device last checked in" }] }] });
    routes["POST /api/offline/review/o1"] = () => json({ review: "rejected" });
    render(<OfflineReviewPage />);
    expect(await screen.findByText("Dated before the device last checked in")).toBeTruthy();
    expect(screen.getByText(/Device said/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(body("POST", "/api/offline/review/o1")).toEqual({ decision: "reject" }));
  });
});

describe("guest phone check", () => {
  it("texts a code and checks it", async () => {
    routes["POST /api/public/orders/tok/loyalty/code"] = () => json({ sent: true });
    routes["POST /api/public/orders/tok/loyalty/verify"] = () => json({ verified: true, points: 26 });
    const done = vi.fn();
    render(<VerifyPhone token="tok" onDone={done} />);
    fireEvent.click(screen.getByRole("button", { name: "Text me a code" }));
    fireEvent.change(await screen.findByLabelText("Code from your phone"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(body("POST", "/api/public/orders/tok/loyalty/verify")).toEqual({ code: "654321" });
  });
});
