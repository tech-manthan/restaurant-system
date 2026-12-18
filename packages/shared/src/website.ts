import { z } from "zod";

/** Simple restaurant website: one page built from the restaurant's own details and menu. */
export const httpsUrl = z.string().trim().max(500).refine((v) => v === "" || (/^https:\/\/[^\s"'<>\\]+$/.test(v) && URL.canParse(v)), "Use a link that starts with https://");

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:30");

export const openingHoursSchema = z.object({
  day: z.number().int().min(0).max(6),
  closed: z.boolean().default(false),
  open: time.default("11:00"),
  close: time.default("23:00"),
});

export const WEBSITE_THEMES = ["classic", "bold", "minimal"] as const;

export const websiteSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  theme: z.enum(WEBSITE_THEMES).default("classic"),
  headline: z.string().trim().max(120).default(""),
  intro: z.string().trim().max(600).default(""),
  about: z.string().trim().max(2000).default(""),
  heroImage: httpsUrl.default(""),
  gallery: z.array(httpsUrl.refine((v) => v !== "", "Add a link")).max(12).default([]),
  address: z.string().trim().max(300).default(""),
  phone: z.string().trim().regex(/^[0-9+ -]{0,16}$/, "Use digits, spaces, + or -").default(""),
  email: z.string().trim().email().max(200).or(z.literal("")).default(""),
  mapUrl: httpsUrl.default(""),
  hours: z.array(openingHoursSchema).max(7).default([]),
  links: z
    .object({ instagram: httpsUrl.default(""), facebook: httpsUrl.default(""), google: httpsUrl.default(""), swiggy: httpsUrl.default(""), zomato: httpsUrl.default("") })
    .prefault({}),
  show: z
    .object({ menu: z.boolean().default(true), order: z.boolean().default(true), reservations: z.boolean().default(true), gallery: z.boolean().default(true), hours: z.boolean().default(true), contact: z.boolean().default(true) })
    .prefault({}),
  seoTitle: z.string().trim().max(70).default(""),
  seoDescription: z.string().trim().max(160).default(""),
});
export type WebsiteSettings = z.infer<typeof websiteSettingsSchema>;

/** Is the restaurant open at this local day and time ("HH:MM")? Handles hours past midnight. */
export function isOpenAt(hours: z.infer<typeof openingHoursSchema>[], day: number, hhmm: string): boolean {
  const today = hours.find((h) => h.day === day);
  if (today && !today.closed) {
    if (today.open <= today.close ? hhmm >= today.open && hhmm < today.close : hhmm >= today.open) return true;
  }
  const y = hours.find((h) => h.day === (day + 6) % 7);
  return Boolean(y && !y.closed && y.open > y.close && hhmm < y.close);
}
