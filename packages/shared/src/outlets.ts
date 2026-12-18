import { z } from "zod";
import { SLUG_RE } from "./orders";

/** Multi-outlet: one owner, several restaurants, one central menu. */
export const orgInput = z.object({ name: z.string().trim().min(2).max(120) });

export const outletInput = z.object({
  restaurantName: z.string().trim().min(2).max(120),
  slug: z.string().regex(SLUG_RE, "Use 3-40 lowercase letters, digits or dashes"),
  /** Copy settings (tax, branding, invoice rules) from the outlet you're in. */
  copySettings: z.boolean().default(true),
});

export const joinInput = z.object({ code: z.string().trim().min(10).max(64) });

export const menuPushInput = z.object({
  outletIds: z.array(z.string().uuid()).min(1).max(200),
  /** Overwrite prices an outlet set for itself. */
  resetPrices: z.boolean().default(false),
});

export const rangeInput = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
