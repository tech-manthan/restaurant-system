import { describe, expect, it } from "vitest";
import { lineCost, roundQty, stockMovementInput, supplierInput, weightedAvgCost } from "../src/inventory";

describe("inventory helpers", () => {
  it("averages cost across purchases", () => {
    expect(weightedAvgCost(5, 32000, 5, 36000)).toBe(34000);
    expect(weightedAvgCost(0, 0, 2, 5000)).toBe(5000);
    // Negative stock (sold before it was logged) counts as empty, not as a discount.
    expect(weightedAvgCost(-3, 10000, 2, 20000)).toBe(20000);
  });
  it("rounds quantities to grams and costs to paise", () => {
    expect(roundQty(0.1 + 0.2)).toBe(0.3);
    expect(lineCost(0.333, 30000)).toBe(9990);
  });
  it("checks supplier GSTIN and movement inputs", () => {
    expect(supplierInput.safeParse({ name: "Fresh Farms", gstin: "27aapfu0939f1zv" }).data?.gstin).toBe("27AAPFU0939F1ZV");
    expect(supplierInput.safeParse({ name: "X", gstin: "123" }).success).toBe(false);
    expect(stockMovementInput.safeParse({ kind: "wastage", qty: -1 }).success).toBe(false);
    expect(stockMovementInput.safeParse({ kind: "count", qty: 4 }).success).toBe(true);
  });
});
