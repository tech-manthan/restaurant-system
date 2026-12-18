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
  /** Discount taken off this line before tax, in paise. */
  discount: number;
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
  /** Total discount, already taken off the lines. */
  discount: number;
  subtotal: number; // sum of taxable values
  cgst: number;
  sgst: number;
  tax: number;
  roundOff: number;
  total: number;
  summary: TaxSummaryRow[];
}

export function computeLineTax(line: TaxableLine, pricesIncludeTax: boolean, gstRegistered = true, discount = 0): LineTax {
  if (!Number.isInteger(line.unitPricePaise) || line.unitPricePaise < 0) throw new Error("unitPricePaise must be a non-negative integer");
  if (!Number.isInteger(line.qty) || line.qty <= 0) throw new Error("qty must be a positive integer");
  const full = line.unitPricePaise * line.qty;
  if (!Number.isInteger(discount) || discount < 0 || discount > full) throw new Error("discount must be between 0 and the line value");
  const gross = full - discount;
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
  return { discount, taxable, tax, cgst, sgst, total: taxable + tax };
}

/**
 * Spread a bill-level discount over the lines in proportion to their value,
 * so GST is charged on the discounted price. Shares are whole paise and add
 * up exactly; no line goes below zero.
 */
export function allocateDiscount(lineValues: number[], discount: number): number[] {
  const gross = lineValues.reduce((s, v) => s + v, 0);
  const d = Math.max(0, Math.min(Math.round(discount), gross));
  if (d === 0 || gross === 0) return lineValues.map(() => 0);
  const exact = lineValues.map((v) => (v * d) / gross);
  const out = exact.map(Math.floor);
  let left = d - out.reduce((s, v) => s + v, 0);
  const order = exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (left <= 0) break;
    if (out[i]! < lineValues[i]!) {
      out[i]! += 1;
      left--;
    }
  }
  return out;
}

export function computeBill(
  lines: TaxableLine[],
  opts: { pricesIncludeTax: boolean; gstRegistered?: boolean; roundToRupee?: boolean; discountPaise?: number },
): BillTotals {
  const gstRegistered = opts.gstRegistered ?? true;
  const shares = allocateDiscount(lines.map((l) => l.unitPricePaise * l.qty), opts.discountPaise ?? 0);
  const lt = lines.map((l, i) => computeLineTax(l, opts.pricesIncludeTax, gstRegistered, shares[i]));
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
    discount: shares.reduce((s, v) => s + v, 0),
    subtotal,
    cgst,
    sgst,
    tax: cgst + sgst,
    roundOff: total - exact,
    total,
    summary: [...byRate.values()].sort((a, b) => a.rateBp - b.rateBp),
  };
}
