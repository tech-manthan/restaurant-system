import { describe, expect, it } from "vitest";
import { addLine, estimate, itemCount, setQty, toOrderItems, unitPrice } from "../src/lib/cart";
import type { MenuItem } from "../src/lib/types";

const dosa: MenuItem = {
  id: "11111111-1111-4111-8111-111111111111", category_id: null, name: "Masala Dosa", description: "", price_paise: 12000,
  tax_rate_bp: null, is_veg: true, is_available: true, image_url: "", sort: 0,
  addons: [{ id: "ghee", name: "Ghee roast", pricePaise: 3000 }, { id: "cheese", name: "Cheese", pricePaise: 4000 }],
};

describe("cart", () => {
  it("merges the same dish with the same add-ons and keeps different add-ons apart", () => {
    let c = addLine([], dosa);
    c = addLine(c, dosa);
    c = addLine(c, dosa, ["cheese", "ghee"]);
    c = addLine(c, dosa, ["ghee", "cheese"]);
    expect(c).toHaveLength(2);
    expect(c[0]!.qty).toBe(2);
    expect(c[1]!.qty).toBe(2);
    expect(unitPrice(c[1]!)).toBe(19000);
    expect(itemCount(c)).toBe(4);
  });

  it("removes a line when its quantity reaches zero and caps at 99", () => {
    let c = addLine([], dosa);
    c = setQty(c, c[0]!.key, 150);
    expect(c[0]!.qty).toBe(99);
    expect(setQty(c, c[0]!.key, 0)).toHaveLength(0);
  });

  it("estimates GST at the default rate and builds the order payload", () => {
    const c = addLine([], dosa, ["ghee"], 2, "less spicy");
    const bill = estimate(c, { pricesIncludeTax: false, gstRegistered: true, defaultRateBp: 500 });
    expect(bill.subtotal).toBe(30000);
    expect(bill.tax).toBe(1500);
    expect(bill.total).toBe(31500);
    expect(toOrderItems(c)).toEqual([{ menuItemId: dosa.id, qty: 2, addonIds: ["ghee"], notes: "less spicy" }]);
  });

  it("charges no GST when the restaurant isn't registered", () => {
    const bill = estimate(addLine([], dosa), { pricesIncludeTax: false, gstRegistered: false, defaultRateBp: 500 });
    expect(bill.tax).toBe(0);
    expect(bill.total).toBe(12000);
  });
});
