import { z } from "zod";

// ---------- floor plan and call-waiter ----------
export const TABLE_SHAPES = ["square", "round", "long"] as const;
export const CALL_KINDS = ["waiter", "bill", "water"] as const;
export type CallKind = (typeof CALL_KINDS)[number];
export const CALL_LABEL: Record<CallKind, string> = { waiter: "Needs a waiter", bill: "Wants the bill", water: "Wants water" };

export const layoutInput = z.object({
  tables: z
    .array(
      z.object({
        id: z.uuid(),
        area: z.string().trim().max(40).default(""),
        posX: z.number().int().min(0).max(100),
        posY: z.number().int().min(0).max(100),
        shape: z.enum(TABLE_SHAPES).default("square"),
      }),
    )
    .min(1)
    .max(500),
});

export const callInput = z.object({ kind: z.enum(CALL_KINDS).default("waiter") });

/** How a table looks on the floor plan right now. */
export type TableState = "free" | "occupied" | "reserved" | "attention";

// ---------- split bills ----------
export const splitInput = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("equal"), parts: z.number().int().min(2).max(20) }),
  z.object({
    mode: z.literal("items"),
    groups: z
      .array(z.array(z.object({ orderItemId: z.uuid(), qty: z.number().int().min(1).max(999) })).min(1))
      .min(2)
      .max(20),
  }),
]);
export type SplitInput = z.infer<typeof splitInput>;

/** Split a total into n parts that add up exactly; the first parts take the extra paise. */
export function splitEqual(totalPaise: number, parts: number): number[] {
  const base = Math.floor(totalPaise / parts);
  const extra = totalPaise - base * parts;
  return Array.from({ length: parts }, (_, i) => base + (i < extra ? 1 : 0));
}

export interface SplitLine {
  id: string;
  qty: number;
  totalPaise: number;
}

/**
 * Split by items. Every unit of every line must land in exactly one group.
 * Each group pays its share of each line (price × qty / line qty), and the
 * last group absorbs rounding so the parts add up to the order total.
 */
export function splitByItems(lines: SplitLine[], groups: { orderItemId: string; qty: number }[][], orderTotalPaise: number): number[] {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const used = new Map<string, number>();
  for (const g of groups) {
    for (const e of g) {
      const l = byId.get(e.orderItemId);
      if (!l) throw new Error("An item in the split is not on this order");
      used.set(e.orderItemId, (used.get(e.orderItemId) ?? 0) + e.qty);
    }
  }
  for (const l of lines) {
    const u = used.get(l.id) ?? 0;
    if (u !== l.qty) throw new Error("Every item must be split exactly once");
  }
  const amounts = groups.map((g) => g.reduce((s, e) => s + Math.round((byId.get(e.orderItemId)!.totalPaise * e.qty) / byId.get(e.orderItemId)!.qty), 0));
  const diff = orderTotalPaise - amounts.reduce((s, a) => s + a, 0);
  amounts[amounts.length - 1]! += diff;
  if (amounts.some((a) => a < 0)) throw new Error("This split doesn't add up");
  return amounts;
}

// ---------- reservations and waitlist ----------
export const RESERVATION_STATUSES = ["requested", "booked", "seated", "completed", "cancelled", "no_show"] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];
export const RESERVATION_LABEL: Record<ReservationStatus, string> = {
  requested: "Requested",
  booked: "Booked",
  seated: "Seated",
  completed: "Done",
  cancelled: "Cancelled",
  no_show: "No-show",
};
/** Which status changes staff may make. */
export const RESERVATION_FLOW: Record<ReservationStatus, ReservationStatus[]> = {
  requested: ["booked", "cancelled"],
  booked: ["seated", "cancelled", "no_show"],
  seated: ["completed"],
  completed: [],
  cancelled: [],
  no_show: [],
};

const phone = z.string().trim().regex(/^\+?[0-9 -]{0,16}$/, "Enter a valid phone number").default("");
const guestName = z.string().trim().min(1).max(80);

export const reservationInput = z.object({
  guestName,
  phone,
  partySize: z.number().int().min(1).max(100),
  startsAt: z.iso.datetime({ offset: true }),
  durationMin: z.number().int().min(15).max(600).default(90),
  tableId: z.uuid().nullable().default(null),
  notes: z.string().trim().max(500).default(""),
});

export const publicReservationInput = z.object({
  guestName,
  phone: z.string().trim().regex(/^\+?[0-9 -]{8,16}$/, "Enter a valid phone number"),
  partySize: z.number().int().min(1).max(100),
  startsAt: z.iso.datetime({ offset: true }),
  notes: z.string().trim().max(300).default(""),
});

export const WAITLIST_STATUSES = ["waiting", "notified", "seated", "left"] as const;
export const waitlistInput = z.object({
  guestName,
  phone,
  partySize: z.number().int().min(1).max(100),
  quotedMin: z.number().int().min(0).max(600).default(15),
  notes: z.string().trim().max(300).default(""),
});

/** True when two bookings on the same table overlap in time. */
export function overlaps(aStart: Date, aMin: number, bStart: Date, bMin: number): boolean {
  const aEnd = aStart.getTime() + aMin * 60_000;
  const bEnd = bStart.getTime() + bMin * 60_000;
  return aStart.getTime() < bEnd && bStart.getTime() < aEnd;
}
