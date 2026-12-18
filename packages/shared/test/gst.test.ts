import { describe, it, expect } from "vitest";
import { computeBill, computeLineTax } from "../src/gst";

describe("GST", () => {
  it("adds 5% on top when prices exclude tax", () => {
    const t = computeLineTax({ unitPricePaise: 20000, qty: 2, taxRateBp: 500 }, false);
    expect(t).toEqual({ discount: 0, taxable: 40000, tax: 2000, cgst: 1000, sgst: 1000, total: 42000 });
  });

  it("backs tax out of tax-inclusive prices", () => {
    const t = computeLineTax({ unitPricePaise: 10500, qty: 1, taxRateBp: 500 }, true);
    expect(t.taxable).toBe(10000);
    expect(t.tax).toBe(500);
    expect(t.total).toBe(10500);
  });

  it("splits an odd tax amount without losing a paisa", () => {
    const t = computeLineTax({ unitPricePaise: 1010, qty: 1, taxRateBp: 500 }, false);
    expect(t.tax).toBe(51);
    expect(t.cgst + t.sgst).toBe(51);
  });

  it("charges no tax when the restaurant is not GST-registered", () => {
    const b = computeBill([{ unitPricePaise: 10000, qty: 1, taxRateBp: 500 }], { pricesIncludeTax: false, gstRegistered: false });
    expect(b.tax).toBe(0);
    expect(b.total).toBe(10000);
  });

  it("summarises by rate and rounds the total to the rupee", () => {
    const b = computeBill(
      [
        { unitPricePaise: 14950, qty: 1, taxRateBp: 500 },
        { unitPricePaise: 9900, qty: 2, taxRateBp: 1800 },
      ],
      { pricesIncludeTax: false, roundToRupee: true },
    );
    expect(b.summary.map((r) => r.rateBp)).toEqual([500, 1800]);
    expect(b.subtotal).toBe(34750);
    expect(b.tax).toBe(748 + 3564);
    expect(b.total % 100).toBe(0);
    expect(b.total - b.roundOff).toBe(b.subtotal + b.tax);
  });

  it("rejects bad quantities", () => {
    expect(() => computeLineTax({ unitPricePaise: 100, qty: 0, taxRateBp: 0 }, false)).toThrow();
  });
});
