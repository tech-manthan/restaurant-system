import { describe, expect, it } from "vitest";
import { drawerKick, encodeEscPos, hardwareSettingsSchema, isPrivateIPv4, kotLines, pairLine, receiptLines, toPrintable, type TicketOrder } from "../src/hardware";

const order: TicketOrder = {
  number: 42, created_at: "2026-12-18T14:30:00Z", table_label: "T4", order_type: "dine_in", source: "pos", customer_name: "Ravi", notes: "No onion",
  items: [
    { name: "Paneer Tikka", qty: 2, addons: [{ name: "Extra cheese" }], notes: "Less spicy", total_paise: 64000, menu_item_id: "a", category_id: "11111111-1111-4111-8111-111111111111" },
    { name: "Lassi", qty: 1, addons: [], notes: null, total_paise: 9000, menu_item_id: "b", category_id: "22222222-2222-4222-8222-222222222222" },
  ],
  discount_paise: 0, subtotal_paise: 73000, tax_paise: 3650, round_off_paise: -50, total_paise: 76600, payment_status: "paid", payment_method: "cash",
};
const ascii = (b: Uint8Array) => Array.from(b, (x) => (x >= 0x20 && x < 0x7f ? String.fromCharCode(x) : x === 0x0a ? "\n" : "")).join("");

describe("network printer addresses", () => {
  it("only allows private IPv4 addresses", () => {
    for (const ok of ["10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.50"]) expect(isPrivateIPv4(ok)).toBe(true);
    for (const bad of ["127.0.0.1", "169.254.169.254", "8.8.8.8", "172.32.0.1", "192.169.1.1", "localhost", "192.168.1.256", "::1", "0.0.0.0"]) expect(isPrivateIPv4(bad)).toBe(false);
  });
  it("refuses a network printer with a public or missing address", () => {
    const p = { id: "p-001", name: "Bar", role: "receipt", connection: "network" };
    expect(hardwareSettingsSchema.safeParse({ printers: [{ ...p, host: "8.8.8.8" }] }).success).toBe(false);
    expect(hardwareSettingsSchema.safeParse({ printers: [{ ...p, host: "" }] }).success).toBe(false);
    expect(hardwareSettingsSchema.safeParse({ printers: [{ ...p, host: "192.168.1.9", port: 22 }] }).success).toBe(false);
    expect(hardwareSettingsSchema.safeParse({ printers: [{ ...p, host: "192.168.1.9" }] }).success).toBe(true);
  });
});

describe("ESC/POS", () => {
  it("prints a kitchen ticket without prices, for one station", () => {
    const station = { id: "bar", name: "Bar", categoryIds: ["22222222-2222-4222-8222-222222222222"] };
    const text = ascii(encodeEscPos(kotLines(order, { timeZone: "Asia/Kolkata", station }), { widthMm: 58 }));
    expect(text).toContain("KOT #42");
    expect(text).toContain("Table T4");
    expect(text).toContain("1 x Lassi");
    expect(text).not.toContain("Paneer");
    expect(text).not.toContain("Rs.");
    expect(text).toContain("08:00 pm - Bar");
  });

  it("prints a bill with totals, and kicks the drawer when asked", () => {
    const bytes = encodeEscPos(receiptLines(order, { name: "Spice Route", gstin: "29ABCDE1234F1Z5", timeZone: "Asia/Kolkata" }), { widthMm: 80, drawer: true });
    const text = ascii(bytes);
    expect(text).toContain("2 x Paneer Tikka");
    expect(text).toMatch(/TOTAL\s+Rs\.766\.00/);
    expect(text).toContain("Paid by CASH");
    const b = Array.from(bytes);
    expect(b.slice(0, 2)).toEqual([0x1b, 0x40]);
    const kick = b.findIndex((x, i) => x === 0x1b && b[i + 1] === 0x70);
    expect(kick).toBeGreaterThan(0);
    expect(b.slice(-4)).toEqual([0x1d, 0x56, 66, 0]);
    expect(Array.from(drawerKick()).slice(2)).toEqual([0x1b, 0x70, 0, 25, 250]);
  });

  it("keeps to the paper width and to plain characters", () => {
    expect(pairLine("A very long dish name that keeps going", "Rs.100.00", 32).every((l) => l.length <= 32)).toBe(true);
    expect(toPrintable("₹250 · पनीर")).toBe("Rs.250 ? ????");
  });
});
