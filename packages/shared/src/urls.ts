import { z } from "zod";

/** A picture's address: https only, and nothing that could break out of an attribute or a CSS url(). */
export const imageUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === "" || (/^https:\/\/[^\s"'()<>\\]+$/.test(v) && URL.canParse(v)), "Use a picture link that starts with https://");
