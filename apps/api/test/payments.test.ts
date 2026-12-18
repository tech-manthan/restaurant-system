import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hmacHex, RazorpayProvider } from "../src/payments/razorpay";
import { financialYear, formatInvoiceNo } from "../src/services/invoices";
import { auth, seedMenu, setup, signup, type TestEnv } from "./helpers";

let env: TestEnv;
let token: string;
let m: Awaited<ReturnType<typeof seedMenu>>;

beforeAll(async () => {
  env = await setup();
  token = (await signup(env.app, "pay-cafe", "o@pay.cafe")).token;
  m = await seedMenu(env.app, token);
  await env.app.inject({ method: "PATCH", url: "/api/tenant", headers: auth(token), payload: { settings: { tax: { gstin: "29ABCDE1234F1Z5", legalName: "Pay Cafe LLP" }, invoice: { prefix: "PC" } } } });
});
afterAll(async () => { await env.close(); });

async function guestOrder() {
  return (await env.app.inject({ method: "POST", url: "/api/public/r/pay-cafe/orders", payload: { tableToken: m.table.qr_token, items: [{ menuItemId: m.paneer.id, qty: 1 }] } })).json();
}

describe("online payments (mock gateway, Razorpay-compatible)", () => {
  it("pays a guest order, issues one GST invoice and is safe to repeat", async () => {
    const o = await guestOrder();
    const checkout = (await env.app.inject({ method: "POST", url: `/api/public/orders/${o.token}/pay` })).json();
    expect(checkout.provider).toBe("mock");
    expect(checkout.amountPaise).toBe(o.totalPaise);
    const sig = (await env.app.inject({ method: "POST", url: `/api/public/orders/${o.token}/pay/mock-complete`, payload: { razorpay_order_id: checkout.providerOrderId } })).json();
    const v = await env.app.inject({ method: "POST", url: `/api/public/orders/${o.token}/pay/verify`, payload: sig });
    expect(v.statusCode).toBe(200);
    expect(v.json().order.paymentStatus).toBe("paid");
    expect(v.json().order.hasInvoice).toBe(true);

    const again = await env.app.inject({ method: "POST", url: `/api/public/orders/${o.token}/pay/verify`, payload: sig });
    expect(again.statusCode).toBe(200);
    const count = await env.ctx.db.query("SELECT count(*)::int AS n FROM invoices WHERE order_id=$1", [o.id]);
    expect(count.rows[0].n).toBe(1);

    const inv = (await env.app.inject({ url: `/api/public/orders/${o.token}/invoice` })).json();
    expect(inv.invoice_no).toMatch(/^PC\/\d{4}\/0001$/);
    expect(inv.data.seller.gstin).toBe("29ABCDE1234F1Z5");
    expect(inv.data.totals.cgstPaise + inv.data.totals.sgstPaise).toBe(o.taxPaise);
    expect(inv.data.payment.method).toBe("online");
  });

  it("rejects a forged signature", async () => {
    const o = await guestOrder();
    const checkout = (await env.app.inject({ method: "POST", url: `/api/public/orders/${o.token}/pay` })).json();
    const r = await env.app.inject({
      method: "POST", url: `/api/public/orders/${o.token}/pay/verify`,
      payload: { razorpay_order_id: checkout.providerOrderId, razorpay_payment_id: "pay_x", razorpay_signature: "0".repeat(64) },
    });
    expect(r.statusCode).toBe(403);
    const after = (await env.app.inject({ url: `/api/public/orders/${o.token}` })).json();
    expect(after.order.paymentStatus).not.toBe("paid");
  });

  it("won't accept another order's payment for this order", async () => {
    const a = await guestOrder();
    const b = await guestOrder();
    const ca = (await env.app.inject({ method: "POST", url: `/api/public/orders/${a.token}/pay` })).json();
    const sig = (await env.app.inject({ method: "POST", url: `/api/public/orders/${a.token}/pay/mock-complete`, payload: { razorpay_order_id: ca.providerOrderId } })).json();
    const r = await env.app.inject({ method: "POST", url: `/api/public/orders/${b.token}/pay/verify`, payload: sig });
    expect(r.statusCode).toBe(404);
  });

  it("captures through a signed webhook even if the guest left", async () => {
    const o = await guestOrder();
    const checkout = (await env.app.inject({ method: "POST", url: `/api/public/orders/${o.token}/pay` })).json();
    const body = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_wh1", order_id: checkout.providerOrderId, amount: checkout.amountPaise, status: "captured" } } } });
    const bad = await env.app.inject({ method: "POST", url: "/api/webhooks/razorpay/pay-cafe", headers: { "content-type": "application/json", "x-razorpay-signature": "bad" }, payload: body });
    expect(bad.statusCode).toBe(403);
    const sig = hmacHex("mock:test-secret-0123456789", body);
    const ok = await env.app.inject({ method: "POST", url: "/api/webhooks/razorpay/pay-cafe", headers: { "content-type": "application/json", "x-razorpay-signature": sig }, payload: body });
    expect(ok.statusCode).toBe(200);
    const after = (await env.app.inject({ url: `/api/public/orders/${o.token}` })).json();
    expect(after.order.paymentStatus).toBe("paid");
  });

  it("hides prepay orders from the kitchen until they're paid", async () => {
    await env.app.inject({ method: "PATCH", url: "/api/tenant", headers: auth(token), payload: { settings: { ordering: { requirePrepay: true } } } });
    const o = await guestOrder();
    expect(o.mustPayNow).toBe(true);
    let k = (await env.app.inject({ url: "/api/kitchen/orders", headers: auth(token) })).json();
    expect(k.orders.map((x: { id: string }) => x.id)).not.toContain(o.id);
    const c = (await env.app.inject({ method: "POST", url: `/api/public/orders/${o.token}/pay` })).json();
    const sig = (await env.app.inject({ method: "POST", url: `/api/public/orders/${o.token}/pay/mock-complete`, payload: { razorpay_order_id: c.providerOrderId } })).json();
    await env.app.inject({ method: "POST", url: `/api/public/orders/${o.token}/pay/verify`, payload: sig });
    k = (await env.app.inject({ url: "/api/kitchen/orders", headers: auth(token) })).json();
    expect(k.orders.map((x: { id: string }) => x.id)).toContain(o.id);
    await env.app.inject({ method: "PATCH", url: "/api/tenant", headers: auth(token), payload: { settings: { ordering: { requirePrepay: false } } } });
  });
});

describe("counter payments and invoices", () => {
  it("records cash, numbers invoices in order and blocks paying twice", async () => {
    const o1 = (await env.app.inject({ method: "POST", url: "/api/orders", headers: auth(token), payload: { items: [{ menuItemId: m.lassi.id, qty: 2 }] } })).json();
    const p1 = await env.app.inject({ method: "POST", url: `/api/orders/${o1.id}/payments`, headers: auth(token), payload: { method: "cash" } });
    expect(p1.statusCode).toBe(200);
    const twice = await env.app.inject({ method: "POST", url: `/api/orders/${o1.id}/payments`, headers: auth(token), payload: { method: "cash" } });
    expect(twice.statusCode).toBe(409);
    const o2 = (await env.app.inject({ method: "POST", url: "/api/orders", headers: auth(token), payload: { items: [{ menuItemId: m.lassi.id, qty: 1 }] } })).json();
    const p2 = (await env.app.inject({ method: "POST", url: `/api/orders/${o2.id}/payments`, headers: auth(token), payload: { method: "upi" } })).json();
    const seq1 = Number(p1.json().invoice.invoice_no.split("/").pop());
    const seq2 = Number(p2.invoice.invoice_no.split("/").pop());
    expect(seq2).toBe(seq1 + 1);
    const done = await env.app.inject({ method: "POST", url: `/api/orders/${o2.id}/status`, headers: auth(token), payload: { status: "accepted" } });
    expect(done.statusCode).toBe(200);
  });

  it("reports the day's sales", async () => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    const r = (await env.app.inject({ url: `/api/reports/summary?from=${today}&to=${today}`, headers: auth(token) })).json();
    expect(r.totals.orders).toBeGreaterThan(0);
    expect(r.totals.sales_paise).toBeGreaterThan(0);
    expect(r.byMethod.map((x: { method: string }) => x.method)).toEqual(expect.arrayContaining(["cash", "online"]));
    expect(r.topItems[0].qty).toBeGreaterThan(0);
  });
});

describe("invoice numbering helpers", () => {
  it("uses the Indian financial year", () => {
    expect(financialYear(new Date("2026-12-18T10:00:00Z"))).toBe("2627");
    expect(financialYear(new Date("2027-03-31T10:00:00Z"))).toBe("2627");
    expect(financialYear(new Date("2027-04-01T10:00:00Z"))).toBe("2728");
  });
  it("keeps numbers within GST's 16 characters", () => {
    expect(formatInvoiceNo("INV", "2627", 7)).toBe("INV/2627/0007");
    expect(formatInvoiceNo("VERYLONGPREFIX", "2627", 7).length).toBeLessThanOrEqual(16);
  });
});

describe("Razorpay provider", () => {
  it("creates an order with basic auth and checks signatures like Razorpay", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: "order_TEST123", amount: 42000, currency: "INR" }), { status: 200 });
    }) as unknown as typeof fetch;
    const p = new RazorpayProvider({ keyId: "rzp_test_k", keySecret: "s3cr3t", webhookSecret: "wh" }, "https://api.example/v1", fakeFetch);
    const c = await p.createOrder({ amountPaise: 42000, receipt: "x-1" });
    expect(c.providerOrderId).toBe("order_TEST123");
    expect(calls[0]!.url).toBe("https://api.example/v1/orders");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Basic " + Buffer.from("rzp_test_k:s3cr3t").toString("base64"));
    const sig = hmacHex("s3cr3t", "order_TEST123|pay_1");
    expect(p.verifyPayment({ providerOrderId: "order_TEST123", paymentId: "pay_1", signature: sig })).toBe(true);
    expect(p.verifyPayment({ providerOrderId: "order_TEST123", paymentId: "pay_2", signature: sig })).toBe(false);
    expect(p.verifyWebhook("{}", hmacHex("wh", "{}"))).toBe(true);
  });

  it("surfaces gateway errors", async () => {
    const fakeFetch = (async () => new Response("bad key", { status: 401 })) as unknown as typeof fetch;
    const p = new RazorpayProvider({ keyId: "k", keySecret: "s" }, "https://api.example/v1", fakeFetch);
    await expect(p.createOrder({ amountPaise: 100, receipt: "r" })).rejects.toThrow(/401/);
  });
});
