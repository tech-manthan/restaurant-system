import { z } from "zod";

// ---------- coupons ----------
export const COUPON_KINDS = ["percent", "flat"] as const;
export type CouponKind = (typeof COUPON_KINDS)[number];

/** Codes are stored and compared in upper case. */
export function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

/** The coupon fields without cross-field checks, for partial updates. */
export const couponFields = z.object({
    code: z.string().trim().min(3).max(24).regex(/^[A-Za-z0-9_-]+$/, "Use letters, numbers, - or _").transform(normalizeCode),
    description: z.string().trim().max(120).default(""),
    kind: z.enum(COUPON_KINDS),
    /** percent: basis points (1000 = 10%); flat: paise. */
    value: z.number().int().min(1),
    minOrderPaise: z.number().int().min(0).max(100_000_000).default(0),
    maxDiscountPaise: z.number().int().min(0).max(100_000_000).nullable().default(null),
    startsAt: z.iso.datetime({ offset: true }).nullable().default(null),
    endsAt: z.iso.datetime({ offset: true }).nullable().default(null),
    maxUses: z.number().int().min(1).max(1_000_000).nullable().default(null),
    perGuestLimit: z.number().int().min(1).max(1000).nullable().default(null),
    guestCanApply: z.boolean().default(true),
    isActive: z.boolean().default(true),
  });
export const couponInput = couponFields
  .refine((c) => c.kind !== "percent" || c.value <= 10000, { message: "A percentage can't be over 100%", path: ["value"] })
  .refine((c) => c.kind !== "flat" || c.value <= 100_000_000, { message: "That amount is too large", path: ["value"] })
  .refine((c) => !c.startsAt || !c.endsAt || new Date(c.startsAt) < new Date(c.endsAt), { message: "The end must be after the start", path: ["endsAt"] });
export type CouponInput = z.infer<typeof couponInput>;

export interface CouponRule {
  kind: CouponKind;
  value: number;
  minOrderPaise: number;
  maxDiscountPaise: number | null;
}

/** Discount a coupon gives on a bill of `grossPaise` (menu value before tax). 0 when the bill is too small. */
export function couponDiscount(c: CouponRule, grossPaise: number): number {
  if (grossPaise <= 0 || grossPaise < c.minOrderPaise) return 0;
  let d = c.kind === "percent" ? Math.floor((grossPaise * c.value) / 10000) : c.value;
  if (c.maxDiscountPaise != null) d = Math.min(d, c.maxDiscountPaise);
  return Math.max(0, Math.min(d, grossPaise));
}

export function describeCoupon(c: CouponRule, inr: (p: number) => string): string {
  const off = c.kind === "percent" ? `${c.value / 100}% off` : `${inr(c.value)} off`;
  const cap = c.kind === "percent" && c.maxDiscountPaise != null ? `, up to ${inr(c.maxDiscountPaise)}` : "";
  const min = c.minOrderPaise > 0 ? ` on bills over ${inr(c.minOrderPaise)}` : "";
  return off + cap + min;
}

// ---------- loyalty ----------
export const loyaltySettingsSchema = z.object({
  /** Points earned per ₹100 of the paid bill. */
  pointsPer100: z.number().int().min(0).max(1000).default(10),
  /** What one point is worth when redeemed, in paise. */
  pointValuePaise: z.number().int().min(1).max(10_000).default(25),
  minRedeemPoints: z.number().int().min(1).max(1_000_000).default(100),
  /** Largest share of a bill points can pay, in basis points. */
  maxRedeemBp: z.number().int().min(100).max(10000).default(5000),
});
export type LoyaltySettings = z.infer<typeof loyaltySettingsSchema>;

export function pointsEarned(paidPaise: number, s: LoyaltySettings): number {
  return Math.max(0, Math.floor((paidPaise * s.pointsPer100) / 10000));
}

/** The most points a guest can use on a bill, given their balance. */
export function maxRedeemable(balance: number, grossPaise: number, s: LoyaltySettings): number {
  if (balance < s.minRedeemPoints) return 0;
  const capPaise = Math.floor((grossPaise * s.maxRedeemBp) / 10000);
  return Math.max(0, Math.min(balance, Math.floor(capPaise / s.pointValuePaise)));
}

/** Indian mobile numbers get the 91 prefix; anything else keeps its digits. */
export function normalizePhone(raw: string): string {
  const d = raw.replace(/\D/g, "");
  if (d.length === 10) return `91${d}`;
  if (d.length === 11 && d.startsWith("0")) return `91${d.slice(1)}`;
  return d;
}

export const pointsAdjustInput = z.object({
  points: z.number().int().min(-1_000_000).max(1_000_000).refine((n) => n !== 0, "Enter a number of points"),
  note: z.string().trim().min(1).max(200),
});

// ---------- feedback ----------
export const feedbackSettingsSchema = z.object({
  /** Shown to happy guests (4 or 5 stars) as a place to post a review. Must be https. */
  reviewUrl: z.union([z.literal(""), z.url({ protocol: /^https$/ })]).default(""),
});

const stars = z.number().int().min(1).max(5);
export const feedbackInput = z.object({
  rating: stars,
  food: stars.optional(),
  service: stars.optional(),
  ambience: stars.optional(),
  comment: z.string().trim().max(1000).default(""),
});

// ---------- WhatsApp bills ----------
export const whatsappSettingsSchema = z.object({
  /** link: staff send from their own WhatsApp; cloud: sent through the WhatsApp Business Cloud API. */
  mode: z.enum(["link", "cloud"]).default("link"),
});

export function billMessage(p: { restaurant: string; number: number; total: string; link: string; name?: string | null }): string {
  const hi = p.name ? `Hi ${p.name}, thank you` : "Thank you";
  return `${hi} for dining at ${p.restaurant}! Your bill for order #${p.number} is ${p.total}. View it here: ${p.link}`;
}

export function whatsappLink(phone: string, text: string): string {
  return `https://wa.me/${normalizePhone(phone)}?text=${encodeURIComponent(text)}`;
}

// ---------- shifts, attendance and tips ----------
export const tipsSettingsSchema = z.object({
  /** hours: share tips by hours clocked in; equal: same share for everyone who worked. */
  pool: z.enum(["hours", "equal"]).default("hours"),
  roles: z.array(z.enum(["manager", "cashier", "kitchen", "waiter"])).default(["cashier", "kitchen", "waiter"]),
  /** The largest tip a cashier can record alone; a manager records bigger ones. */
  cashierMaxPaise: z.number().int().min(0).max(10_000_000).default(200_000),
});

export const shiftInput = z
  .object({
    userId: z.uuid(),
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
    notes: z.string().trim().max(200).default(""),
  })
  .refine((s) => new Date(s.endsAt) > new Date(s.startsAt), { message: "The shift must end after it starts", path: ["endsAt"] })
  .refine((s) => new Date(s.endsAt).getTime() - new Date(s.startsAt).getTime() <= 16 * 3600_000, { message: "A shift can be at most 16 hours", path: ["endsAt"] });

export const attendanceEditInput = z
  .object({
    clockInAt: z.iso.datetime({ offset: true }),
    clockOutAt: z.iso.datetime({ offset: true }).nullable(),
    notes: z.string().trim().max(200).default(""),
  })
  .refine((a) => !a.clockOutAt || new Date(a.clockOutAt) > new Date(a.clockInAt), { message: "Clock-out must be after clock-in", path: ["clockOutAt"] });

export const tipInput = z.object({
  amountPaise: z.number().int().min(1).max(10_000_000),
  method: z.enum(["cash", "card", "upi"]),
  orderId: z.uuid().nullable().default(null),
  note: z.string().trim().max(200).default(""),
});

export interface WorkedHours {
  userId: string;
  minutes: number;
}

/** Share a tip pool. Whole paise, adds up exactly; leftover paise go to whoever worked longest. */
export function shareTips(totalPaise: number, worked: WorkedHours[], pool: "hours" | "equal"): Map<string, number> {
  const people = worked.filter((w) => w.minutes > 0);
  const out = new Map<string, number>();
  if (!people.length || totalPaise <= 0) return out;
  const weights = people.map((w) => (pool === "equal" ? 1 : w.minutes));
  const sum = weights.reduce((s, v) => s + v, 0);
  const exact = weights.map((w) => (totalPaise * w) / sum);
  const base = exact.map(Math.floor);
  let left = totalPaise - base.reduce((s, v) => s + v, 0);
  const order = people.map((p, i) => i).sort((a, b) => exact[b]! - base[b]! - (exact[a]! - base[a]!) || people[b]!.minutes - people[a]!.minutes);
  for (const i of order) {
    if (left <= 0) break;
    base[i]! += 1;
    left--;
  }
  people.forEach((p, i) => out.set(p.userId, base[i]!));
  return out;
}
