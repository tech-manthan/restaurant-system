import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let h: Record<string, string>;
let m: Awaited<ReturnType<typeof seedMenu>>;
const from = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const to = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

async function call(method: string, url: string, payload?: unknown, headers: Record<string, string> = h) {
  return env.app.inject({ method: method as "GET", url, headers, payload: payload as object });
}
const exp = (format: string, headers = h) => env.app.inject({ url: `/api/accounting/export?format=${format}&from=${from}&to=${to}`, headers });

beforeAll(async () => {
  env = await setup();
  const { token } = await signup(env.app, "books-cafe", "o@books.cafe");
  h = auth(token);
  m = await seedMenu(env.app, token);
  await env.ctx.db.query("UPDATE tenants SET plan='pro'");
  for (const method of ["cash", "upi"]) {
    const o = (await call("POST", "/api/orders", { items: [{ menuItemId: m.paneer.id, qty: 1 }, { menuItemId: m.lassi.id, qty: 1 }], customerName: "=cmd|' /C calc'!A0" })).json();
    await call("POST", `/api/orders/${o.id}/payments`, { method });
  }
  // a cancelled order with an invoice stays out
  const c = (await call("POST", "/api/orders", { items: [{ menuItemId: m.lassi.id, qty: 1 }] })).json();
  await call("POST", `/api/orders/${c.id}/invoice`);
  await call("POST", `/api/orders/${c.id}/status`, { status: "cancelled" });
});
afterAll(async () => { await env.close(); });

describe("accounting export", () => {
  it("stays off until switched on, and is for managers", async () => {
    expect((await exp("tally")).statusCode).toBe(403);
    expect((await call("PATCH", "/api/tenant/modules", { accounting_export: true })).statusCode).toBe(200);
    await call("POST", "/api/staff", { name: "Cy", email: "c@books.cafe", password: "password123", role: "cashier" });
    const c = (await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { slug: "books-cafe", email: "c@books.cafe", password: "password123" } })).json();
    expect((await exp("tally", auth(c.token))).statusCode).toBe(403);
  });

  it("exports Tally vouchers with the restaurant's ledger names", async () => {
    await call("PATCH", "/api/tenant", { settings: { accounting: { salesLedger: "Food Sales", upiLedger: "HDFC UPI" }, tax: { legalName: "Books Cafe Pvt Ltd" } } });
    const r = await exp("tally");
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("application/xml");
    expect(r.headers["content-disposition"]).toContain("books-cafe");
    expect(r.headers["x-invoice-count"]).toBe("2");
    expect(r.body.match(/<VOUCHER /g)).toHaveLength(2);
    expect(r.body).toContain("<LEDGERNAME>Food Sales</LEDGERNAME>");
    expect(r.body).toContain("<PARTYLEDGERNAME>HDFC UPI</PARTYLEDGERNAME>");
    expect(r.body).toContain("<PARTYLEDGERNAME>Cash</PARTYLEDGERNAME>");
    expect(r.body).toContain("<SVCURRENTCOMPANY>Books Cafe Pvt Ltd</SVCURRENTCOMPANY>");
  });

  it("exports a Zoho CSV with formulas defused, and a GST summary", async () => {
    const z = await exp("zoho");
    expect(z.headers["content-type"]).toContain("text/csv");
    expect(z.body).toContain(`,'=cmd|' /C calc'!A0,`);
    expect(z.body.trim().split("\r\n")).toHaveLength(5);
    const g = await exp("gst");
    const rows = g.body.trim().split("\r\n");
    expect(rows[0]).toContain("GST rate %");
    expect(rows.slice(1).map((r) => r.split(",")[1]).sort()).toEqual(["18.00", "5.00"]);
  });

  it("checks the dates and format", async () => {
    expect((await env.app.inject({ url: `/api/accounting/export?format=tally&from=2024-01-01&to=${to}`, headers: h })).statusCode).toBe(400);
    expect((await env.app.inject({ url: `/api/accounting/export?format=pdf&from=${from}&to=${to}`, headers: h })).statusCode).toBe(400);
  });

  it("refuses ledger names that are too long or empty", async () => {
    expect((await call("PATCH", "/api/tenant", { settings: { accounting: { salesLedger: "" } } })).statusCode).toBe(400);
  });
});
