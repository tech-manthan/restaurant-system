import { describe, expect, it } from "vitest";
import { allocateDiscount, computeBill, couponDiscount, couponInput, maxRedeemable, normalizePhone, pointsEarned, shareTips, whatsappLink } from "../src";

describe("discounts", () => {
  it("spreads a discount across lines in proportion, to the paisa", () => {
    expect(allocateDiscount([30000, 10000], 1000)).toEqual([750, 250]);
    const parts = allocateDiscount([333, 333, 334], 100);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(100);
    expect(allocateDiscount([500, 100], 10_000)).toEqual([500, 100]); // never more than a line is worth
  });

  it("charges GST on the discounted price", () => {
    const b = computeBill([{ unitPricePaise: 10000, qty: 1, taxRateBp: 500 }], { pricesIncludeTax: false, gstRegistered: true, roundToRupee: false, discountPaise: 1000 });
    expect(b.discount).toBe(1000);
    expect(b.subtotal).toBe(9000);
    expect(b.tax).toBe(450);
    expect(b.total).toBe(9450);
  });

  it("works out coupon value with the cap and minimum", () => {
    const pct = { kind: "percent" as const, value: 1000, minOrderPaise: 20000, maxDiscountPaise: 5000 };
    expect(couponDiscount(pct, 10000)).toBe(0);
    expect(couponDiscount(pct, 30000)).toBe(3000);
    expect(couponDiscount(pct, 90000)).toBe(5000);
    expect(couponDiscount({ kind: "flat", value: 50000, minOrderPaise: 0, maxDiscountPaise: null }, 20000)).toBe(20000);
  });

  it("rejects coupons over 100% or ending before they start", () => {
    expect(couponInput.safeParse({ code: "X100", kind: "percent", value: 10001 }).success).toBe(false);
    expect(couponInput.safeParse({ code: "BAD", kind: "flat", value: 1, startsAt: "2026-02-01T00:00:00Z", endsAt: "2026-01-01T00:00:00Z" }).success).toBe(false);
    expect(couponInput.safeParse({ code: "a b", kind: "flat", value: 1 }).success).toBe(false);
  });
});

describe("loyalty", () => {
  const s = { pointsPer100: 10, pointValuePaise: 25, minRedeemPoints: 100, maxRedeemBp: 5000 };
  it("earns and caps redemption", () => {
    expect(pointsEarned(26500, s)).toBe(26);
    expect(maxRedeemable(1000, 20000, s)).toBe(400); // half of ₹200 is ₹100 = 400 points
    expect(maxRedeemable(50, 20000, s)).toBe(0); // under the minimum balance
  });
  it("stores Indian numbers with the country code", () => {
    expect(normalizePhone("98765 43210")).toBe("919876543210");
    expect(normalizePhone("098765-43210")).toBe("919876543210");
    expect(whatsappLink("+91 98765 43210", "Hi & bye")).toBe("https://wa.me/919876543210?text=Hi%20%26%20bye");
  });
});

describe("tips", () => {
  it("shares by hours and adds up exactly", () => {
    const m = shareTips(1001, [{ userId: "a", minutes: 120 }, { userId: "b", minutes: 60 }, { userId: "c", minutes: 0 }], "hours");
    expect([...m.values()].reduce((x, y) => x + y, 0)).toBe(1001);
    expect(m.get("a")).toBe(667);
    expect(m.has("c")).toBe(false);
  });
  it("shares equally when asked", () => {
    const m = shareTips(100, [{ userId: "a", minutes: 600 }, { userId: "b", minutes: 30 }, { userId: "c", minutes: 30 }], "equal");
    expect([...m.values()].sort()).toEqual([33, 33, 34]);
    expect(m.get("a")).toBe(34);
  });
});
