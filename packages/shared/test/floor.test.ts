import { describe, expect, it } from "vitest";
import { overlaps, splitByItems, splitEqual, splitInput } from "../src/floor";

describe("bill splits", () => {
  it("splits evenly and puts the spare paise on the first parts", () => {
    expect(splitEqual(1000, 3)).toEqual([334, 333, 333]);
    expect(splitEqual(900, 3)).toEqual([300, 300, 300]);
  });

  it("splits by items and always adds up to the bill", () => {
    const lines = [{ id: "a", qty: 3, totalPaise: 1000 }, { id: "b", qty: 1, totalPaise: 550 }];
    const parts = splitByItems(lines, [[{ orderItemId: "a", qty: 1 }], [{ orderItemId: "a", qty: 2 }, { orderItemId: "b", qty: 1 }]], 1628);
    expect(parts.reduce((s, p) => s + p, 0)).toBe(1628);
    expect(parts[0]).toBe(333);
  });

  it("refuses splits that miss or repeat items", () => {
    const lines = [{ id: "a", qty: 2, totalPaise: 1000 }];
    expect(() => splitByItems(lines, [[{ orderItemId: "a", qty: 1 }]], 1000)).toThrow(/exactly once/);
    expect(() => splitByItems(lines, [[{ orderItemId: "a", qty: 2 }], [{ orderItemId: "a", qty: 1 }]], 1000)).toThrow(/exactly once/);
    expect(() => splitByItems(lines, [[{ orderItemId: "zzz", qty: 2 }]], 1000)).toThrow(/not on this order/);
  });

  it("limits how many ways a bill can be split", () => {
    expect(splitInput.safeParse({ mode: "equal", parts: 1 }).success).toBe(false);
    expect(splitInput.safeParse({ mode: "equal", parts: 21 }).success).toBe(false);
    expect(splitInput.safeParse({ mode: "equal", parts: 4 }).success).toBe(true);
  });
});

describe("booking overlap", () => {
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 24, h, m));
  it("spots clashing bookings and lets back-to-back ones through", () => {
    expect(overlaps(at(19), 90, at(20), 60)).toBe(true);
    expect(overlaps(at(19), 90, at(20, 30), 60)).toBe(false);
  });
});
