import { z } from "zod";

/**
 * Delivery-platform sync (Swiggy, Zomato). Each platform has an adapter on the server that
 * turns its webhook into this one normalised order, and turns our status changes back into
 * the platform's calls. Real partner APIs need the platform's approval first, so the
 * adapters run in mock mode until a restaurant has its partner credentials.
 */
export const DELIVERY_PLATFORMS = ["swiggy", "zomato"] as const;
export type DeliveryPlatform = (typeof DELIVERY_PLATFORMS)[number];

export const PLATFORM_LABEL: Record<DeliveryPlatform, string> = { swiggy: "Swiggy", zomato: "Zomato" };

const paise = z.number().int().min(0).max(100_000_000);

export const deliveryLineSchema = z.object({
  externalItemId: z.string().min(1).max(80),
  name: z.string().min(1).max(160),
  qty: z.number().int().min(1).max(99),
  /** What the platform charged for one, add-ons included. */
  unitPricePaise: paise,
  addons: z.array(z.string().max(120)).max(20).default([]),
  notes: z.string().max(300).optional(),
});

export const deliveryOrderSchema = z.object({
  externalOrderId: z.string().min(1).max(80),
  externalStoreId: z.string().min(1).max(80),
  customerName: z.string().max(80).optional(),
  notes: z.string().max(500).optional(),
  items: z.array(deliveryLineSchema).min(1).max(100),
  packagingPaise: paise.default(0),
  /** Restaurant-funded discount. Platform-funded offers don't touch the restaurant's bill. */
  discountPaise: paise.default(0),
  taxPaise: paise.default(0),
  totalPaise: paise,
  prepMinutes: z.number().int().min(1).max(240).optional(),
});
export type DeliveryOrder = z.infer<typeof deliveryOrderSchema>;

export const DELIVERY_EVENT_TYPES = ["order.placed", "order.cancelled", "rider.assigned", "rider.arrived", "order.picked_up", "order.delivered"] as const;
export type DeliveryEventType = (typeof DELIVERY_EVENT_TYPES)[number];

export const deliverySettingsSchema = z.object({
  /** Under GST section 9(5) the platform pays the 5% on restaurant orders, so the bill carries no tax by default. */
  platformPaysGst: z.boolean().default(true),
  defaultPrepMinutes: z.number().int().min(5).max(120).default(20),
});

export const deliveryChannelInput = z.object({
  externalStoreId: z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/, "Use letters, digits, dashes or underscores"),
  isActive: z.boolean().default(true),
  autoAccept: z.boolean().default(false),
  /** Partner API token from the platform; stored encrypted and never shown again. */
  apiToken: z.string().max(500).optional(),
});

export const itemMapInput = z.object({
  externalItemId: z.string().trim().min(1).max(80),
  menuItemId: z.string().uuid().nullable(),
});

/** Which of our statuses the platform hears about, and as what. */
export const OUTBOUND_STATUS = { accepted: "accept", preparing: "accept", ready: "food_ready", cancelled: "reject" } as const;
