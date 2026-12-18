import { z } from "zod";

export const STOCK_UNITS = ["kg", "g", "l", "ml", "pcs", "pack", "box", "dozen"] as const;
export type StockUnit = (typeof STOCK_UNITS)[number];

/** Kinds of stock movement a person can record by hand. */
export const MANUAL_MOVEMENTS = ["purchase", "wastage", "adjustment", "count"] as const;
export const MOVEMENT_KINDS = ["purchase", "sale", "sale_reversal", "wastage", "adjustment", "count", "opening"] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];

export const MOVEMENT_LABEL: Record<MovementKind, string> = {
  purchase: "Purchase",
  sale: "Used in orders",
  sale_reversal: "Order cancelled",
  wastage: "Wastage",
  adjustment: "Adjustment",
  count: "Stock count",
  opening: "Opening stock",
};

const qty = z.number().finite().min(-1_000_000).max(1_000_000);
const posQty = z.number().finite().positive().max(1_000_000);

export const stockItemInput = z.object({
  name: z.string().trim().min(1).max(80),
  unit: z.enum(STOCK_UNITS),
  sku: z.string().trim().max(40).default(""),
  category: z.string().trim().max(40).default(""),
  lowStockLevel: z.number().finite().min(0).max(1_000_000).default(0),
  avgCostPaise: z.number().int().min(0).max(100_000_000).default(0),
  openingQty: z.number().finite().min(0).max(1_000_000).default(0),
  isActive: z.boolean().default(true),
});

export const stockMovementInput = z
  .object({
    kind: z.enum(MANUAL_MOVEMENTS),
    /** purchase/wastage: amount (positive); adjustment: signed change; count: the counted quantity. */
    qty,
    unitCostPaise: z.number().int().min(0).max(100_000_000).optional(),
    reason: z.string().trim().max(200).default(""),
  })
  .superRefine((v, c) => {
    if ((v.kind === "purchase" || v.kind === "wastage") && !(v.qty > 0)) c.addIssue({ code: "custom", message: "Enter an amount above zero", path: ["qty"] });
    if (v.kind === "count" && v.qty < 0) c.addIssue({ code: "custom", message: "A count can't be below zero", path: ["qty"] });
    if (v.kind === "adjustment" && v.qty === 0) c.addIssue({ code: "custom", message: "Enter a change other than zero", path: ["qty"] });
  });

export const recipeInput = z.object({
  lines: z.array(z.object({ stockItemId: z.string().uuid(), qty: posQty })).max(50),
});

export const supplierInput = z.object({
  name: z.string().trim().min(1).max(120),
  contactName: z.string().trim().max(80).default(""),
  phone: z.string().trim().regex(/^[0-9+ -]{0,16}$/, "Use digits, spaces, + or -").default(""),
  email: z.string().trim().email().max(200).or(z.literal("")).default(""),
  gstin: z.string().trim().toUpperCase().regex(/^([0-9]{2}[A-Z0-9]{13})?$/, "A GSTIN has 15 letters and digits").default(""),
  address: z.string().trim().max(300).default(""),
  notes: z.string().trim().max(500).default(""),
  isActive: z.boolean().default(true),
});

export const purchaseOrderInput = z.object({
  supplierId: z.string().uuid(),
  expectedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  notes: z.string().trim().max(500).default(""),
  lines: z
    .array(z.object({ stockItemId: z.string().uuid(), qty: posQty, unitCostPaise: z.number().int().min(0).max(100_000_000) }))
    .min(1)
    .max(100),
});

export const receivePoInput = z.object({
  lines: z.array(z.object({ lineId: z.string().uuid(), qty: z.number().finite().min(0).max(1_000_000) })).min(1).max(100),
});

export const PO_STATUSES = ["draft", "ordered", "partial", "received", "cancelled"] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

/** Round a stock quantity to 3 decimals, the precision the database keeps. */
export function roundQty(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Weighted average unit cost after receiving `addQty` at `addCost`. Negative stock counts as zero. */
export function weightedAvgCost(curQty: number, curCost: number, addQty: number, addCost: number): number {
  const base = Math.max(curQty, 0);
  if (base + addQty <= 0) return addCost;
  return Math.round((base * curCost + addQty * addCost) / (base + addQty));
}

/** What a PO line costs, in paise. */
export function lineCost(qtyOrdered: number, unitCostPaise: number): number {
  return Math.round(qtyOrdered * unitCostPaise);
}
