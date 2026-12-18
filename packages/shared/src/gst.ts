/**
 * GST maths for restaurant bills. Rates are in basis points (500 = 5%).
 * Dine-in supplies are intra-state, so tax splits equally into CGST + SGST.
 * When `pricesIncludeTax` is true, menu prices already contain GST and the
 * tax is backed out of them.
 */
export interface TaxableLine {
  unitPricePaise: number;
  qty: number;
  taxRateBp: number;
}

export interface LineTax {
  /** Value before tax, in paise. */
  taxable: number;
  tax: number;
  cgst: number;
  sgst: number;
  total: number;
}

export interface TaxSummaryRow {
  rateBp: number;
  taxable: number;
  cgst: number;
  sgst: number;
}

export interface BillTotals {
  lines: LineTax[];
  subtotal: number; // sum of taxable values
  cgst: number;
  sgst: number;
  tax: number;
  roundOff: number;
  total: number;
  summary: TaxSummaryRow[];
}

export function computeLineTax(line: TaxableLine, pricesIncludeTax: boolean, gstRegistered = true): LineTax {
  if (!Number.isInteger(line.unitPricePaise) || line.unitPricePaise < 0) throw new Error("unitPricePaise must be a non-negative integer");
  if (!Number.isInteger(line.qty) || line.qty <= 0) throw new Error("qty must be a positive integer");
  const gross = line.unitPricePaise * line.qty;
  const rate = gstRegistered ? line.taxRateBp : 0;
  let taxable: number;
  let tax: number;
  if (pricesIncludeTax) {
    taxable = Math.round((gross * 10000) / (10000 + rate));
    tax = gross - taxable;
  } else {
    taxable = gross;
    tax = Math.round((gross * rate) / 10000);
  }
  const cgst = Math.floor(tax / 2);
  const sgst = tax - cgst;
  return { taxable, tax, cgst, sgst, total: taxable + tax };
}

export function computeBill(
  lines: TaxableLine[],
  opts: { pricesIncludeTax: boolean; gstRegistered?: boolean; roundToRupee?: boolean },
): BillTotals {
  const gstRegistered = opts.gstRegistered ?? true;
  const lt = lines.map((l) => computeLineTax(l, opts.pricesIncludeTax, gstRegistered));
  const byRate = new Map<number, TaxSummaryRow>();
  lines.forEach((l, i) => {
    const t = lt[i]!;
    const rate = gstRegistered ? l.taxRateBp : 0;
    const row = byRate.get(rate) ?? { rateBp: rate, taxable: 0, cgst: 0, sgst: 0 };
    row.taxable += t.taxable;
    row.cgst += t.cgst;
    row.sgst += t.sgst;
    byRate.set(rate, row);
  });
  const subtotal = lt.reduce((s, t) => s + t.taxable, 0);
  const cgst = lt.reduce((s, t) => s + t.cgst, 0);
  const sgst = lt.reduce((s, t) => s + t.sgst, 0);
  const exact = subtotal + cgst + sgst;
  const total = opts.roundToRupee ? Math.round(exact / 100) * 100 : exact;
  return {
    lines: lt,
    subtotal,
    cgst,
    sgst,
    tax: cgst + sgst,
    roundOff: total - exact,
    total,
    summary: [...byRate.values()].sort((a, b) => a.rateBp - b.rateBp),
  };
}
