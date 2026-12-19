import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../src/session", () => ({ useSession: () => ({ has: () => true, can: () => true, me: null }) }));

import { openLive, wsUrl, type LiveEvent } from "../src/lib/live";
import { clearToasts, onToasts, toast, flash, showFlash, type Toast } from "../src/lib/toast";
import { Toaster, SoundToggle } from "../src/components/Toaster";
import { liveToast } from "../src/components/LiveToasts";
import { api } from "../src/lib/api";

/** A stand-in WebSocket the tests drive by hand. */
class FakeWS {
  static made: FakeWS[] = [];
  static failOpen = false;
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: ((c: { code: number }) => void) | null = null;
  sent: string[] = [];
  constructor(public url: string) {
    FakeWS.made.push(this);
    setTimeout(() => (FakeWS.failOpen ? this.onclose?.({ code: 1006 }) : this.onopen?.()), 0);
  }
  send(d: string) { this.sent.push(d); }
  close() { this.onclose?.({ code: 1000 }); }
}
class FakeES {
  static made: FakeES[] = [];
  listeners: Record<string, (m: { data: string }) => void> = {};
  onerror: (() => void) | null = null;
  constructor(public url: string) { FakeES.made.push(this); }
  addEventListener(k: string, fn: (m: { data: string }) => void) { this.listeners[k] = fn; }
  close() {}
}

const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
let shown: Toast[] = [];
beforeEach(() => {
  FakeWS.made = [];
  FakeES.made = [];
  FakeWS.failOpen = false;
  localStorage.setItem("rs.token", "x");
  vi.stubGlobal("fetch", (url: string) => (url === "/api/stream/ticket" ? json({ ticket: "tk" }) : json({ ok: true })));
  onToasts((l) => (shown = l));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  clearToasts();
  localStorage.clear();
  sessionStorage.clear();
});
const tick = (ms = 0) => act(() => new Promise((r) => setTimeout(r, ms)));

describe("live connection", () => {
  it("opens a WebSocket with a ticket, never the login, and passes events on", async () => {
    const got: LiveEvent[] = [];
    const stop = openLive({ wsPath: "/api/ws", ssePath: "/api/stream", staff: true, onEvent: (e) => got.push(e), WS: FakeWS as never, ES: FakeES as never });
    await tick(10);
    expect(FakeWS.made[0]!.url).toBe(`${wsUrl("/api/ws")}?ticket=tk`);
    expect(FakeWS.made[0]!.url).not.toContain("Bearer");
    FakeWS.made[0]!.onmessage!({ data: JSON.stringify({ type: "ready" }) });
    FakeWS.made[0]!.onmessage!({ data: JSON.stringify({ type: "order.created", number: 7 }) });
    FakeWS.made[0]!.onmessage!({ data: "pong" });
    expect(got).toEqual([{ type: "order.created", number: 7 }]);
    stop();
  });

  it("falls back to the event stream when a WebSocket can't connect", async () => {
    FakeWS.failOpen = true;
    const got: LiveEvent[] = [];
    const stop = openLive({ wsPath: "/api/public/orders/t/ws", ssePath: "/api/public/orders/t/stream", onEvent: (e) => got.push(e), WS: FakeWS as never, ES: FakeES as never });
    await tick(2000);
    await tick(2600);
    expect(FakeWS.made.length).toBe(2);
    expect(FakeES.made[0]!.url).toBe("/api/public/orders/t/stream");
    FakeES.made[0]!.listeners.order!({ data: JSON.stringify({ type: "order.updated", status: "ready" }) });
    expect(got).toEqual([{ type: "order.updated", status: "ready" }]);
    stop();
  }, 10_000);

  it("stops and says so when the login has ended", async () => {
    const stop = openLive({ wsPath: "/api/ws", ssePath: "/api/stream", staff: true, onEvent: () => {}, WS: FakeWS as never, ES: FakeES as never });
    await tick(10);
    FakeWS.made[0]!.onclose!({ code: 4401 });
    await tick(1500);
    expect(FakeWS.made.length).toBe(1);
    expect(shown.map((t) => t.text)).toContain("Your session has ended. Please sign in again.");
    stop();
  });
});

describe("toasts", () => {
  it("shows, stacks to five, merges repeats and closes", async () => {
    render(<Toaster />);
    for (let i = 0; i < 7; i++) act(() => void toast.info(`Message ${i}`));
    act(() => void toast.info("Message 6"));
    expect(screen.getAllByRole("status")).toHaveLength(5);
    act(() => void toast.error("Couldn't save"));
    expect(screen.getByRole("alert").textContent).toContain("Couldn't save");
    expect(screen.getAllByRole("status")).toHaveLength(4);
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]!);
    expect(screen.getAllByRole("status")).toHaveLength(3);
  });

  it("carries a message across a page change", () => {
    flash("warning", "Your session has ended. Please sign in again.");
    showFlash();
    expect(shown[0]).toMatchObject({ kind: "warning", text: "Your session has ended. Please sign in again." });
    showFlash();
    expect(shown).toHaveLength(1);
  });

  it("keeps sound off until someone turns it on for this device", () => {
    render(<SoundToggle />);
    expect(screen.getByRole("button", { name: "Sound off" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sound off" }));
    expect(localStorage.getItem("parosa.sound")).toBe("on");
    expect(screen.getByRole("button", { name: "Sound on" })).toBeTruthy();
  });
});

describe("what pops up", () => {
  const all = { manager: true, reservations: true, inventory: true };
  it("tells staff about guests' and delivery orders, calls, payments, bookings and low stock", () => {
    liveToast({ type: "order.created", number: 12, source: "qr", tableLabel: "T4" }, "staff", all);
    liveToast({ type: "order.created", number: 13, source: "delivery", detail: "swiggy" }, "staff", all);
    liveToast({ type: "order.created", number: 14, source: "pos" }, "staff", all);
    liveToast({ type: "waiter.called", tableLabel: "T2", callKind: "bill" }, "staff", all);
    expect(shown.map((t) => [t.text, t.detail ?? ""])).toEqual([
      ["New order #12", "Table T4"],
      ["New order #13", "Swiggy order"],
      ["Table T2 is calling", "Wants the bill"],
    ]);
    clearToasts();
    liveToast({ type: "order.paid", number: 12, tableLabel: "T4" }, "staff", all);
    liveToast({ type: "reservation.requested", detail: "Party of 4" }, "staff", all);
    liveToast({ type: "stock.low", detail: "Paneer" }, "staff", all);
    expect(shown.map((t) => [t.text, t.detail ?? ""])).toEqual([
      ["Order #12 is paid", "Table T4"],
      ["New table booking request", "Party of 4"],
      ["Running low: Paneer", "Order more from the Inventory page."],
    ]);
  });

  it("tells the kitchen about every order it has to cook, the till's too", () => {
    liveToast({ type: "order.created", number: 20, source: "pos", status: "placed", kitchenVisible: true }, "kitchen", all);
    liveToast({ type: "order.paid", number: 20, status: "completed", kitchenVisible: false }, "kitchen", all);
    expect(shown.map((t) => t.text)).toEqual(["New order #20"]);
    expect(shown[0]!.sound).toBe(true);
  });

  it("keeps low stock to managers", () => {
    liveToast({ type: "stock.low", detail: "Rice" }, "staff", { ...all, manager: false });
    expect(shown).toEqual([]);
  });
});

describe("toasts from the server's answers", () => {
  it("says Saved for changes, shows the server's reason when one fails, and stays quiet when asked", async () => {
    vi.stubGlobal("fetch", (_u: string, init?: RequestInit) =>
      init?.method === "PATCH" ? json({ ok: true }) : json({ message: "That code isn't valid right now" }, 400));
    await api("/api/tenant", { method: "PATCH", body: {} });
    await api("/api/orders/o1/coupon", { body: { code: "X" } }).catch(() => undefined);
    await api("/api/orders/o1/coupon", { body: { code: "X" }, quiet: true }).catch(() => undefined);
    expect(shown.map((t) => [t.kind, t.text])).toEqual([["success", "Saved"], ["warning", "That code isn't valid right now"]]);
  });

  it("warns when the server can't be reached", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    await api("/api/orders", { body: {} }).catch(() => undefined);
    expect(shown[0]).toMatchObject({ kind: "error", text: "Can't reach Parosa right now" });
  });
});
