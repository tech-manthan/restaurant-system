import type { z } from "zod";
import { badRequest } from "./errors";

export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const first = r.error.issues[0];
    const where = first?.path?.length ? `${first.path.join(".")}: ` : "";
    throw badRequest(`${where}${first?.message ?? "Invalid input"}`);
  }
  return r.data;
}

/**
 * Parse a partial update. Zod applies a field's default even inside
 * .partial(), which would quietly reset fields the client never sent
 * (a table's seats, a dish's tax rate). Keep only the keys that were sent.
 */
export function parsePatch<T extends z.ZodObject>(schema: T, data: unknown): Partial<z.infer<T>> {
  const v = parse(schema.partial(), data) as Record<string, unknown>;
  const sent = data && typeof data === "object" ? new Set(Object.keys(data)) : new Set<string>();
  return Object.fromEntries(Object.entries(v).filter(([k]) => sent.has(k))) as Partial<z.infer<T>>;
}
