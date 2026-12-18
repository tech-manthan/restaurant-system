import { z } from "zod";

/**
 * Accounting export: the restaurant's GST invoices as Tally Prime vouchers (XML),
 * a Zoho Books invoice import (CSV), and a GST summary by tax rate (CSV).
 * Ledger names follow the restaurant's own chart of accounts.
 */
export const accountingSettingsSchema = z.object({
  salesLedger: z.string().trim().min(1).max(80).default("Sales"),
  cgstLedger: z.string().trim().min(1).max(80).default("Output CGST"),
  sgstLedger: z.string().trim().min(1).max(80).default("Output SGST"),
  roundOffLedger: z.string().trim().min(1).max(80).default("Round Off"),
  discountLedger: z.string().trim().min(1).max(80).default("Discount Allowed"),
  cashLedger: z.string().trim().min(1).max(80).default("Cash"),
  cardLedger: z.string().trim().min(1).max(80).default("Card Receipts"),
  upiLedger: z.string().trim().min(1).max(80).default("UPI Receipts"),
  onlineLedger: z.string().trim().min(1).max(80).default("Razorpay"),
  /** Bills not paid yet go to this customer ledger. */
  unpaidLedger: z.string().trim().min(1).max(80).default("Sundry Debtors"),
  deliveryLedger: z.string().trim().min(1).max(80).default("Delivery Platforms"),
});
export type AccountingSettings = z.infer<typeof accountingSettingsSchema>;

export const EXPORT_FORMATS = ["tally", "zoho", "gst"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export interface ExportInvoice {
  invoiceNo: string;
  issuedAt: string; // ISO
  customerName: string | null;
  paymentStatus: string;
  paymentMethod: string | null;
  lines: { name: string; qty: number; unitPaise: number; rateBp: number; discountPaise?: number; taxablePaise: number; taxPaise: number; totalPaise: number }[];
  totals: { subtotalPaise: number; cgstPaise: number; sgstPaise: number; roundOffPaise: number; totalPaise: number; discountPaise?: number };
}

const rupees = (p: number) => (p / 100).toFixed(2);

export function xmlEscape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
}

/** CSV cell, with formula characters defused so a spreadsheet never runs a cell as a formula. */
export function csvCell(v: string | number | null | undefined): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** Date in YYYYMMDD (Tally) or YYYY-MM-DD, in the restaurant's time zone. */
export function localDate(iso: string, timeZone: string, compact = false): string {
  const d = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  return compact ? d.replace(/-/g, "") : d;
}

export function partyLedger(inv: ExportInvoice, s: AccountingSettings): string {
  if (inv.paymentStatus !== "paid") return s.unpaidLedger;
  switch (inv.paymentMethod) {
    case "cash": return s.cashLedger;
    case "card": return s.cardLedger;
    case "upi": return s.upiLedger;
    case "online": return s.onlineLedger;
    case "swiggy":
    case "zomato": return s.deliveryLedger;
    default: return s.cashLedger;
  }
}

/**
 * Tally Prime import: one Sales voucher per invoice. The party (cash, bank or debtor)
 * is debited the total; sales, CGST, SGST and round off are credited, so it balances.
 */
export function tallyXml(invoices: ExportInvoice[], s: AccountingSettings, opts: { company?: string; timeZone: string }): string {
  const entry = (ledger: string, paise: number, debit: boolean) =>
    `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${xmlEscape(ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${debit ? "Yes" : "No"}</ISDEEMEDPOSITIVE><AMOUNT>${debit ? "-" : ""}${rupees(Math.abs(paise))}</AMOUNT></ALLLEDGERENTRIES.LIST>`;
  const vouchers = invoices.map((inv) => {
    const t = inv.totals;
    const party = partyLedger(inv, s);
    const parts = [entry(party, t.totalPaise, true), entry(s.salesLedger, t.subtotalPaise, false)];
    if (t.cgstPaise) parts.push(entry(s.cgstLedger, t.cgstPaise, false));
    if (t.sgstPaise) parts.push(entry(s.sgstLedger, t.sgstPaise, false));
    // a negative round off is money given away: it sits on the debit side
    if (t.roundOffPaise) parts.push(entry(s.roundOffLedger, t.roundOffPaise, t.roundOffPaise < 0));
    return `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="Sales" ACTION="Create"><DATE>${localDate(inv.issuedAt, opts.timeZone, true)}</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>${xmlEscape(inv.invoiceNo)}</VOUCHERNUMBER><PARTYLEDGERNAME>${xmlEscape(party)}</PARTYLEDGERNAME><NARRATION>${xmlEscape(`Parosa bill ${inv.invoiceNo}${inv.customerName ? ` for ${inv.customerName}` : ""}`)}</NARRATION><PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>${parts.join("")}</VOUCHER></TALLYMESSAGE>`;
  });
  const company = opts.company ? `<STATICVARIABLES><SVCURRENTCOMPANY>${xmlEscape(opts.company)}</SVCURRENTCOMPANY></STATICVARIABLES>` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>\n<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME>${company}</REQUESTDESC><REQUESTDATA>${vouchers.join("")}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>\n`;
}

/** Zoho Books "Import Invoices" CSV: one row per line, grouped by invoice number. */
export function zohoCsv(invoices: ExportInvoice[], s: AccountingSettings, opts: { timeZone: string }): string {
  const rows: (string | number | null)[][] = [[
    "Invoice Date", "Invoice Number", "Invoice Status", "Customer Name", "Place of Supply", "Item Name", "Quantity", "Item Price", "Discount Amount", "Item Tax %", "Item Tax Amount", "Item Total", "Adjustment", "Payment Mode", "Account",
  ]];
  for (const inv of invoices) {
    inv.lines.forEach((l, i) => {
      rows.push([
        localDate(inv.issuedAt, opts.timeZone), inv.invoiceNo, inv.paymentStatus === "paid" ? "Paid" : "Sent", inv.customerName || "Walk-in customer", "",
        l.name, l.qty, rupees(l.unitPaise), rupees(l.discountPaise ?? 0), (l.rateBp / 100).toFixed(2), rupees(l.taxPaise), rupees(l.totalPaise),
        i === 0 ? rupees(inv.totals.roundOffPaise) : "", i === 0 ? partyLedger(inv, s) : "", s.salesLedger,
      ]);
    });
  }
  return toCsv(rows);
}

/** Taxable value and tax by GST rate for each day: the numbers a GSTR-1 B2C summary needs. */
export function gstSummaryCsv(invoices: ExportInvoice[], opts: { timeZone: string }): string {
  const by = new Map<string, { date: string; rate: number; count: Set<string>; taxable: number; tax: number; total: number }>();
  for (const inv of invoices) {
    const date = localDate(inv.issuedAt, opts.timeZone);
    for (const l of inv.lines) {
      const k = `${date}|${l.rateBp}`;
      const r = by.get(k) ?? { date, rate: l.rateBp, count: new Set<string>(), taxable: 0, tax: 0, total: 0 };
      r.count.add(inv.invoiceNo);
      r.taxable += l.taxablePaise;
      r.tax += l.taxPaise;
      r.total += l.totalPaise;
      by.set(k, r);
    }
  }
  const rows: (string | number)[][] = [["Date", "GST rate %", "Invoices", "Taxable value", "CGST", "SGST", "Total tax", "Invoice value"]];
  for (const r of [...by.values()].sort((a, b) => a.date.localeCompare(b.date) || a.rate - b.rate)) {
    const cgst = Math.floor(r.tax / 2);
    rows.push([r.date, (r.rate / 100).toFixed(2), r.count.size, rupees(r.taxable), rupees(cgst), rupees(r.tax - cgst), rupees(r.tax), rupees(r.total)]);
  }
  return toCsv(rows);
}
