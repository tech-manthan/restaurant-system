import { z } from "zod";
import { orderLineInput } from "./orders";

/**
 * Offline billing: the POS keeps billing when the internet drops, saves each bill on the
 * device with its own key, and sends them when it's back. The key makes a resend harmless.
 * The server prices every bill again from the menu and flags any difference.
 */
export const OFFLINE_MAX_AGE_DAYS = 14;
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
  error?: string;
}
