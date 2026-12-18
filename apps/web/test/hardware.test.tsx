import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const refresh = vi.fn(async () => {});
const printers = [
  { id: "p-net", name: "Counter", role: "receipt", connection: "network", host: "192.168.1.20", port: 9100, widthMm: 80, stationId: "", autoPrint: true, openDrawer: true, copies: 1 },
  { id: "p-kot", name: "Kitchen", role: "kitchen", connection: "browser", host: "", port: 9100, widthMm: 58, stationId: "", autoPrint: true, openDrawer: false, copies: 1 },
];
vi.mock("../src/session", () => ({
  useSession: () => ({
    has: () => true,
    can: () => true,
    refresh,
    me: { tenant: { settings: { hardware: { printers, stations: [] } } } },
  }),
}));

import { HardwarePage } from "../src/staff/Hardware";
import { autoPrint, browserPrint } from "../src/lib/printing";

const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
let calls: { url: string; init?: RequestInit }[] = [];
beforeEach(() => {
  calls = [];
  localStorage.setItem("rs.token", "x");
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url === "/api/hardware/status") return json({ lanPrinting: false });
    if (url === "/api/menu") return json({ categories: [{ id: "c1", name: "Drinks", sort: 0, is_active: true }], items: [] });
    if (url.startsWith("/api/hardware/ticket")) return json({ base64: "", text: "KOT #7", copies: 1 });
    if (url === "/api/hardware/print") return json({ message: "Counter: The printer didn't answer" }, 409);
    return json({ ok: true });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("printers page", () => {
  it("lists printers and hides network printing on the cloud", async () => {
    render(<HardwarePage />);
    expect(await screen.findByText("Counter")).toBeTruthy();
    expect(screen.getByText(/Network printers need Parosa running on a server inside your restaurant/)).toBeTruthy();
    fireEvent.click(screen.getByText("Add printer"));
    const options = Array.from(screen.getByLabelText("Connected").querySelectorAll("option")).map((o) => o.textContent);
    expect(options.some((o) => o?.startsWith("Network"))).toBe(false);
  });

  it("adds a station", async () => {
    render(<HardwarePage />);
    fireEvent.click(await screen.findByText("Add station"));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Bar" } });
    fireEvent.click(screen.getByLabelText("Drinks"));
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const body = JSON.parse(String(calls.find((c) => c.url === "/api/tenant")!.init!.body));
    expect(body.settings.hardware.stations[0]).toMatchObject({ name: "Bar", categoryIds: ["c1"] });
    expect(body.settings.hardware.printers).toHaveLength(2);
  });
});

describe("auto printing", () => {
  it("prints kitchen tickets through the browser and reports a printer that fails", async () => {
    const print = vi.fn();
    const orig = HTMLIFrameElement.prototype;
    Object.defineProperty(orig, "contentWindow", { configurable: true, get() { return { print }; } });
    expect(await autoPrint(printers as never, "kot", "o1")).toEqual([]);
    await new Promise((r) => setTimeout(r, 80));
    expect(print).toHaveBeenCalled();
    expect(await autoPrint(printers as never, "receipt", "o1")).toEqual(["Counter: The printer didn't answer"]);
    expect(typeof browserPrint).toBe("function");
  });
});
