import { z } from "zod";
import { orderLineInput } from "./orders";

/**
 * Offline billing: the POS keeps billing when the internet drops, saves each bill on the
 * device with its own key, and sends them when it's back. The key makes a resend harmless.
 * The server prices every bill again from the menu and flags any difference.
 */
export const OFFLINE_MAX_AGE_DAYS = 7;

/**
 * Each time the POS is online it gets an offline pass from the server. A bill made offline
 * must fall inside the time its pass was the device's newest, so a bill can't be dated back
 * to before the device last checked in. Anything outside that, or synced late, waits for a
 * manager to approve it.
 */
export const offlineSettingsSchema = z.object({
  /** How long one offline pass covers, in hours. */
  passHours: z.number().int().min(1).max(72).default(24),
  /** Bills synced more than this many hours after they were made wait for a manager. */
  reviewAfterHours: z.number().int().min(1).max(72).default(4),
});
export type OfflineSettings = z.infer<typeof offlineSettingsSchema>;
export const OFFLINE_BATCH = 50;

export const offlineOrderInput = z.object({
  key: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  /** When the bill was made on the device. */
  createdAt: z.iso.datetime({ offset: true }),
  localNumber: z.number().int().min(1).max(1_000_000),
  orderType: z.enum(["dine_in", "takeaway"]).default("dine_in"),
  tableId: z.string().uuid().optional(),
  customerName: z.string().max(80).optional(),
  notes: z.string().max(300).optional(),
  items: z.array(orderLineInput).min(1).max(100),
  /** How the guest paid, if they did. */
  paidBy: z.enum(["cash", "card", "upi"]).nullable().default(null),
  /** The bill is finished (food served) rather than still with the kitchen. */
  served: z.boolean().default(false),
  clientTotalPaise: z.number().int().min(0).max(100_000_000),
  /** The offline pass the device held when it made the bill. */
  pass: z.string().min(20).max(2000).optional(),
});
export type OfflineOrderInput = z.infer<typeof offlineOrderInput>;

export const offlineSyncInput = z.object({
  deviceId: z.string().regex(/^[A-Za-z0-9_-]{6,40}$/),
  orders: z.array(offlineOrderInput).min(1).max(OFFLINE_BATCH),
});

export interface OfflineSyncResult {
  key: string;
  ok: boolean;
  duplicate?: boolean;
  orderId?: string;
  number?: number;
  totalPaise?: number;
  /** Server total differs from what the device billed (menu or tax changed meanwhile). */
  mismatch?: boolean;
  /** Saved, but waits for a manager to approve it. */
  review?: boolean;
  error?: string;
}

export const OFFLINE_REVIEW_REASONS = {
  no_pass: "Made without an offline pass",
  before_pass: "Dated before the device last checked in",
  after_pass: "Dated after the device's offline pass ran out",
  superseded: "Dated after the device had already checked in again",
  late_sync: "Synced long after it was made",
  number_gap: "Bills are missing from this device's numbering",
  number_reused: "This device already sent a bill with this number",
  time_backwards: "Dated earlier than a bill this device numbered before it",
  mismatch: "The device's total differs from the menu price",
} as const;
export type OfflineReviewReason = keyof typeof OFFLINE_REVIEW_REASONS;

export const offlineReviewInput = z.object({
  decision: z.enum(["approve", "reject"]),
  note: z.string().max(300).optional(),
});
