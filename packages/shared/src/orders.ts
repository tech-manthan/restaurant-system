import { z } from "zod";

export const ORDER_STATUSES = ["placed", "accepted", "preparing", "ready", "served", "completed", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = ["unpaid", "pending", "paid", "refunded"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_METHODS = ["cash", "card", "upi", "online"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const ROLES = ["owner", "manager", "cashier", "kitchen", "waiter"] as const;
export type Role = (typeof ROLES)[number];

/** Which status moves are allowed. Kitchen and POS both use this. */
const NEXT: Record<OrderStatus, OrderStatus[]> = {
  placed: ["accepted", "preparing", "cancelled"],
  accepted: ["preparing", "ready", "cancelled"],
  preparing: ["ready", "cancelled"],
  ready: ["served", "completed"],
  served: ["completed"],
  completed: [],
  cancelled: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return NEXT[from].includes(to);
}

export function nextStatuses(from: OrderStatus): OrderStatus[] {
  return NEXT[from];
}

export const orderLineInput = z.object({
  menuItemId: z.string().uuid(),
  qty: z.number().int().min(1).max(99),
  addonIds: z.array(z.string().max(40)).max(20).default([]),
  notes: z.string().max(200).optional(),
});

export const placeOrderInput = z.object({
  tableToken: z.string().max(64).optional(),
  tableId: z.string().uuid().optional(),
  customerName: z.string().max(80).optional(),
  customerPhone: z.string().regex(/^[0-9+ -]{6,16}$/).optional().or(z.literal("")),
  notes: z.string().max(300).optional(),
  orderType: z.enum(["dine_in", "takeaway"]).default("dine_in"),
  items: z.array(orderLineInput).min(1).max(100),
  couponCode: z.string().trim().max(24).optional(),
});

export type PlaceOrderInput = z.infer<typeof placeOrderInput>;

export const addonSchema = z.object({
  id: z.string().min(1).max(40),
  name: z.string().min(1).max(80),
  pricePaise: z.number().int().min(0).max(10_000_000),
});

export const menuItemInput = z.object({
  categoryId: z.string().uuid().nullable().optional(),
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional().default(""),
  pricePaise: z.number().int().min(0).max(100_000_000),
  taxRateBp: z.number().int().min(0).max(2800).nullable().optional(),
  isVeg: z.boolean().default(true),
  isAvailable: z.boolean().default(true),
  imageUrl: z.string().url().max(500).optional().or(z.literal("")),
  sort: z.number().int().default(0),
  addons: z.array(addonSchema).max(30).default([]),
});

export const categoryInput = z.object({
  name: z.string().min(1).max(80),
  sort: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

export const signupInput = z.object({
  restaurantName: z.string().min(2).max(120),
  slug: z.string().regex(SLUG_RE, "Use 3-40 lowercase letters, digits or dashes"),
  ownerName: z.string().min(1).max(80),
  email: z.string().email().max(200),
  password: z.string().min(8).max(200),
});
