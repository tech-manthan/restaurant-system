import { z } from "zod";
import { deliverySettingsSchema } from "./delivery";
import { hardwareSettingsSchema } from "./hardware";
import { accountingSettingsSchema } from "./accounting";
import { websiteSettingsSchema } from "./website";
import { feedbackSettingsSchema, loyaltySettingsSchema, tipsSettingsSchema, whatsappSettingsSchema } from "./rewards";

/** Per-restaurant settings. Everything a restaurant can customise without code. */
export const brandingSchema = z.object({
  displayName: z.string().max(120).optional(),
  tagline: z.string().max(200).optional(),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#0F766E"),
  logoUrl: z.string().url().max(500).optional().or(z.literal("")),
  coverUrl: z.string().url().max(500).optional().or(z.literal("")),
});

export const taxSchema = z.object({
  gstRegistered: z.boolean().default(true),
  gstin: z.string().max(15).optional().or(z.literal("")),
  legalName: z.string().max(200).optional(),
  address: z.string().max(500).optional(),
  stateCode: z.string().max(2).optional(),
  defaultRateBp: z.number().int().min(0).max(2800).default(500),
  pricesIncludeTax: z.boolean().default(false),
  roundToRupee: z.boolean().default(true),
});

export const invoiceSchema = z.object({
  prefix: z.string().max(12).regex(/^[A-Za-z0-9/-]*$/).default("INV"),
  footer: z.string().max(500).optional(),
});

export const orderingSchema = z.object({
  /** Guests may order and pay at the counter later. */
  allowPayLater: z.boolean().default(true),
  /** Guests must pay online before the kitchen sees the order. */
  requirePrepay: z.boolean().default(false),
  acceptingOrders: z.boolean().default(true),
});

export const reservationSettingsSchema = z.object({
  /** Guests may request a table from the restaurant's page. Staff confirm each request. */
  allowOnline: z.boolean().default(false),
  maxPartySize: z.number().int().min(1).max(100).default(10),
  /** How long a booking holds a table, in minutes. */
  durationMin: z.number().int().min(15).max(600).default(90),
  /** How far ahead guests may book, in days. */
  maxDaysAhead: z.number().int().min(1).max(365).default(30),
});

export const settingsSchema = z.object({
  branding: brandingSchema.prefault({}),
  tax: taxSchema.prefault({}),
  invoice: invoiceSchema.prefault({}),
  ordering: orderingSchema.prefault({}),
  reservations: reservationSettingsSchema.prefault({}),
  loyalty: loyaltySettingsSchema.prefault({}),
  feedback: feedbackSettingsSchema.prefault({}),
  whatsapp: whatsappSettingsSchema.prefault({}),
  tips: tipsSettingsSchema.prefault({}),
  delivery: deliverySettingsSchema.prefault({}),
  hardware: hardwareSettingsSchema.prefault({}),
  accounting: accountingSettingsSchema.prefault({}),
  website: websiteSettingsSchema.prefault({}),
  currency: z.literal("INR").default("INR"),
  timezone: z.string().default("Asia/Kolkata"),
});

export type TenantSettings = z.infer<typeof settingsSchema>;

export function defaultSettings(): TenantSettings {
  return settingsSchema.parse({});
}

/** Deep-merge a partial settings patch into existing settings and validate. */
export function mergeSettings(current: unknown, patch: unknown): TenantSettings {
  const base = settingsSchema.parse(current ?? {});
  const p = (patch ?? {}) as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(p)) {
    const cur = (base as Record<string, unknown>)[k];
    if (v && typeof v === "object" && !Array.isArray(v) && cur && typeof cur === "object") {
      merged[k] = { ...(cur as object), ...(v as object) };
    } else {
      merged[k] = v;
    }
  }
  return settingsSchema.parse(merged);
}
