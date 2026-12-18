import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { accountingSettingsSchema } from "@parosa/shared";

const refresh = vi.fn(async () => {});
vi.mock("../src/session", () => ({
  useSession: () => ({ refresh, me: { tenant: { settings: { accounting: accountingSettingsSchema.parse({}) } } } }),
}));
import { AccountingPage } from "../src/staff/Accounting";

let calls: { url: string; init?: RequestInit }[] = [];
beforeEach(() => {
  calls = [];
  localStorage.setItem("rs.token", "tok");
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.startsWith("/api/accounting/export")) {
      return Promise.resolve(new Response("<ENVELOPE/>", { status: 200, headers: { "content-disposition": 'attachment; filename="parosa-x-tally.xml"', "x-invoice-count": "4" } }));
    }
    return Promise.resolve(new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("accounting page", () => {
  it("downloads the Tally file with the sign-in token", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<AccountingPage />);
    fireEvent.click(screen.getAllByText("Download")[0]!);
    expect(await screen.findByText("4 invoices exported.")).toBeTruthy();
    const c = calls.find((x) => x.url.startsWith("/api/accounting/export"))!;
    expect(c.url).toContain("format=tally");
    expect((c.init!.headers as Record<string, string>).authorization).toBe("Bearer tok");
    expect(click).toHaveBeenCalled();
  });

  it("saves ledger names", async () => {
    render(<AccountingPage />);
    fireEvent.change(screen.getByLabelText("Sales"), { target: { value: "Food Sales" } });
    fireEvent.click(screen.getByText("Save ledger names"));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const body = JSON.parse(String(calls.find((x) => x.url === "/api/tenant")!.init!.body));
    expect(body.settings.accounting.salesLedger).toBe("Food Sales");
  });
});
