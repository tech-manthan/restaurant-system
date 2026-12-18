import type { PoolClient } from "pg";
import { nextCounter, type Queryable } from "../db";
import { conflict, notFound } from "../errors";
import type { Tenant } from "../tenant";
import { getOrder } from "./orders";

/** Indian financial year label for a date, e.g. 2026-12-18 -> "2627" (Apr 2026 - Mar 2027). */
export function financialYear(d: Date, timeZone = "Asia/Kolkata"): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(d);
  const y = Number(parts.find((p) => p.type === "year")!.value);
  const m = Number(parts.find((p) => p.type === "month")!.value);
  const start = m >= 4 ? y : y - 1;
  return `${String(start % 100).padStart(2, "0")}${String((start + 1) % 100).padStart(2, "0")}`;
}

/** GST rules cap invoice numbers at 16 characters, unique within a financial year. */
export function formatInvoiceNo(prefix: string, fy: string, seq: number): string {
  const base = `${prefix ? prefix + "/" : ""}${fy}/`;
  const digits = Math.max(4, String(seq).length);
  const no = base + String(seq).padStart(digits, "0");
  if (no.length > 16) return `${fy}/${String(seq).padStart(digits, "0")}`;
  return no;
}

export interface InvoiceRow {
  id: string;
  tenant_id: string;
  order_id: string;
  seq: number;
  invoice_no: string;
  data: InvoiceData;
  total_paise: number;
  issued_at: string;
}

export interface InvoiceData {
  seller: { name: string; legalName?: string; gstin?: string; address?: string; stateCode?: string; gstRegistered: boolean };
  buyer: { name?: string | null; phone?: string | null };
  order: { id: string; number: number; table?: string | null; type: string; placedAt: string };
  lines: { name: string; addons: string[]; qty: number; unitPaise: number; rateBp: number; discountPaise?: number; taxablePaise: number; taxPaise: number; totalPaise: number }[];
  summary: { rateBp: number; taxablePaise: number; cgstPaise: number; sgstPaise: number }[];
  totals: { grossPaise?: number; discountPaise?: number; subtotalPaise: number; cgstPaise: number; sgstPaise: number; roundOffPaise: number; totalPaise: number };
  discounts?: { label: string; amountPaise: number }[];
  payment: { status: string; method: string | null };
  footer?: string;
  pricesIncludeTax: boolean;
}

/** Issue the GST invoice for an order once (returns the existing one if already issued). */
export async function issueInvoice(c: PoolClient, t: Tenant, orderId: string): Promise<InvoiceRow> {
  const existing = await c.query<InvoiceRow>("SELECT * FROM invoices WHERE tenant_id=$1 AND order_id=$2", [t.id, orderId]);
  if (existing.rows[0]) return existing.rows[0];
  const o = await getOrder(c, t.id, orderId);
  if (o.status === "cancelled") throw conflict("Can't invoice a cancelled order");

  const now = new Date();
  const fy = financialYear(now, t.settings.timezone);
  const seq = await nextCounter(c, t.id, `invoice:${fy}`);
  const invoiceNo = formatInvoiceNo(t.settings.invoice.prefix, fy, seq);

  const byRate = new Map<number, { rateBp: number; taxablePaise: number; cgstPaise: number; sgstPaise: number }>();
  let cgst = 0;
  let sgst = 0;
  for (const it of o.items) {
    const c1 = Math.floor(it.tax_paise / 2);
    const s1 = it.tax_paise - c1;
    cgst += c1;
    sgst += s1;
    const row = byRate.get(it.tax_rate_bp) ?? { rateBp: it.tax_rate_bp, taxablePaise: 0, cgstPaise: 0, sgstPaise: 0 };
    row.taxablePaise += it.taxable_paise;
    row.cgstPaise += c1;
    row.sgstPaise += s1;
    byRate.set(it.tax_rate_bp, row);
  }
  const s = t.settings;
  const data: InvoiceData = {
    seller: {
      name: s.branding.displayName || t.name,
      legalName: s.tax.legalName,
      gstin: s.tax.gstin || undefined,
      address: s.tax.address,
      stateCode: s.tax.stateCode,
      gstRegistered: s.tax.gstRegistered,
    },
    buyer: { name: o.customer_name, phone: o.customer_phone },
    order: { id: o.id, number: o.number, table: o.table_label, type: o.order_type, placedAt: new Date(o.created_at).toISOString() },
    lines: o.items.map((it) => ({
      name: it.name,
      addons: it.addons.map((a) => a.name),
      qty: it.qty,
      unitPaise: it.unit_price_paise,
      rateBp: it.tax_rate_bp,
      discountPaise: it.discount_paise,
      taxablePaise: it.taxable_paise,
      taxPaise: it.tax_paise,
      totalPaise: it.total_paise,
    })),
    summary: [...byRate.values()].sort((a, b) => a.rateBp - b.rateBp),
    discounts: await discountLines(c, t, o),
    totals: { grossPaise: o.gross_paise, discountPaise: o.discount_paise, subtotalPaise: o.subtotal_paise, cgstPaise: cgst, sgstPaise: sgst, roundOffPaise: o.round_off_paise, totalPaise: o.total_paise },
    payment: { status: o.payment_status, method: o.payment_method },
    footer: s.invoice.footer,
    pricesIncludeTax: s.tax.pricesIncludeTax,
  };
  const r = await c.query<InvoiceRow>(
    "INSERT INTO invoices (tenant_id, order_id, seq, invoice_no, data, total_paise) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *",
    [t.id, o.id, seq, invoiceNo, JSON.stringify(data), o.total_paise],
  );
  return r.rows[0]!;
}

async function discountLines(c: PoolClient, t: Tenant, o: { id: string; coupon_id: string | null; loyalty_points_used: number }) {
  const out: { label: string; amountPaise: number }[] = [];
  if (o.coupon_id) {
    const r = await c.query<{ code: string; discount_paise: number }>(
      "SELECT cp.code, r.discount_paise FROM coupon_redemptions r JOIN coupons cp ON cp.id=r.coupon_id WHERE r.order_id=$1 AND r.status<>'void'",
      [o.id],
    );
    if (r.rows[0]) out.push({ label: `Coupon ${r.rows[0].code}`, amountPaise: r.rows[0].discount_paise });
  }
  if (o.loyalty_points_used > 0) out.push({ label: `${o.loyalty_points_used} loyalty points`, amountPaise: o.loyalty_points_used * t.settings.loyalty.pointValuePaise });
  return out;
}

export async function getInvoice(db: Queryable, tenantId: string, id: string): Promise<InvoiceRow> {
  const r = await db.query<InvoiceRow>("SELECT * FROM invoices WHERE tenant_id=$1 AND id=$2", [tenantId, id]);
  if (!r.rows[0]) throw notFound("Invoice not found");
  return r.rows[0];
}
