import { z } from "zod";

/**
 * Printers, cash drawer and kitchen stations. Receipts and kitchen tickets (KOTs) print
 * three ways: the browser's print dialog (any printer), straight to a USB or Bluetooth
 * thermal printer from Chrome (Web Serial), or from the server to a network printer on
 * the restaurant's own network (self-host only). Thermal printers speak ESC/POS.
 */
export const PRINTER_ROLES = ["receipt", "kitchen"] as const;
export const PRINTER_CONNECTIONS = ["browser", "serial", "network"] as const;

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Private network address (10/8, 172.16/12, 192.168/16). Anything else is refused. */
export function isPrivateIPv4(host: string): boolean {
  const m = IPV4.exec(host);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number) as [number, number, number, number];
  if ([a, b, c, d].some((x) => x > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export const printerSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]{4,40}$/),
    name: z.string().trim().min(1).max(60),
    role: z.enum(PRINTER_ROLES),
    connection: z.enum(PRINTER_CONNECTIONS).default("browser"),
    host: z.string().trim().max(15).default(""),
    port: z.number().int().min(9100).max(9109).default(9100),
    widthMm: z.union([z.literal(58), z.literal(80)]).default(80),
    /** Kitchen printers: print only this station's dishes; empty for all. */
    stationId: z.string().max(40).default(""),
    autoPrint: z.boolean().default(false),
    openDrawer: z.boolean().default(false),
    copies: z.number().int().min(1).max(3).default(1),
  })
  .refine((p) => p.connection !== "network" || isPrivateIPv4(p.host), { message: "Network printers need a local address like 192.168.1.50", path: ["host"] });

export const stationSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{2,40}$/),
  name: z.string().trim().min(1).max(40),
  categoryIds: z.array(z.string().uuid()).max(100).default([]),
});

export const hardwareSettingsSchema = z.object({
  printers: z.array(printerSchema).max(10).default([]),
  stations: z.array(stationSchema).max(10).default([]),
});

export type Printer = z.infer<typeof printerSchema>;
export type Station = z.infer<typeof stationSchema>;

// ---- ESC/POS ----

export type PrintLine =
  | { t: "text"; text: string; bold?: boolean; big?: boolean; align?: "left" | "center" | "right" }
  | { t: "pair"; left: string; right: string; bold?: boolean }
  | { t: "rule" }
  | { t: "feed"; n?: number };

/** Characters per line in the printer's normal font. */
export const charsPerLine = (widthMm: 58 | 80) => (widthMm === 58 ? 32 : 48);

/** Thermal printers' basic code page is ASCII; swap the rupee sign and drop the rest. */
export function toPrintable(s: string): string {
  return s.replace(/₹/g, "Rs.").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[×]/g, "x").replace(/[–—]/g, "-").replace(/[^\x20-\x7E]/g, "?");
}

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(" ")) {
      if (!line) line = word;
      else if ((line + " " + word).length <= width) line += " " + word;
      else {
        out.push(line);
        line = word;
      }
      while (line.length > width) {
        out.push(line.slice(0, width));
        line = line.slice(width);
      }
    }
    out.push(line);
  }
  return out;
}

export function pairLine(left: string, right: string, width: number): string[] {
  const room = width - right.length - 1;
  const ls = wrap(left, Math.max(8, room));
  const last = ls.pop() ?? "";
  return [...ls, last + " ".repeat(Math.max(1, width - last.length - right.length)) + right];
}

const ESC = 0x1b;
const GS = 0x1d;

export function encodeEscPos(lines: PrintLine[], opts: { widthMm: 58 | 80; cut?: boolean; drawer?: boolean }): Uint8Array {
  const w = charsPerLine(opts.widthMm);
  const bytes: number[] = [ESC, 0x40]; // initialise
  const text = (s: string) => {
    for (const ch of toPrintable(s)) bytes.push(ch.charCodeAt(0));
    bytes.push(0x0a);
  };
  for (const l of lines) {
    if (l.t === "rule") {
      bytes.push(ESC, 0x61, 0);
      text("-".repeat(w));
    } else if (l.t === "feed") {
      bytes.push(ESC, 0x64, Math.min(10, l.n ?? 1));
    } else if (l.t === "pair") {
      bytes.push(ESC, 0x61, 0, ESC, 0x45, l.bold ? 1 : 0);
      for (const s of pairLine(toPrintable(l.left), toPrintable(l.right), w)) text(s);
      bytes.push(ESC, 0x45, 0);
    } else {
      bytes.push(ESC, 0x61, l.align === "center" ? 1 : l.align === "right" ? 2 : 0, ESC, 0x45, l.bold ? 1 : 0, GS, 0x21, l.big ? 0x11 : 0);
      for (const s of wrap(toPrintable(l.text), l.big ? Math.floor(w / 2) : w)) text(s);
      bytes.push(GS, 0x21, 0, ESC, 0x45, 0);
    }
  }
  if (opts.drawer) bytes.push(ESC, 0x70, 0, 25, 250); // pulse the cash drawer on pin 2
  if (opts.cut !== false) bytes.push(ESC, 0x64, 4, GS, 0x56, 66, 0); // feed and partial cut
  return Uint8Array.from(bytes);
}

export function drawerKick(): Uint8Array {
  return Uint8Array.from([ESC, 0x40, ESC, 0x70, 0, 25, 250]);
}

export interface TicketOrder {
  number: number;
  created_at: string;
  table_label: string | null;
  order_type: string;
  source: string;
  delivery_platform?: string | null;
  customer_name: string | null;
  notes: string | null;
  items: { name: string; qty: number; addons: { name: string }[]; notes: string | null; total_paise: number; menu_item_id: string | null; category_id?: string | null }[];
  gross_paise?: number;
  discount_paise?: number;
  subtotal_paise: number;
  tax_paise: number;
  round_off_paise: number;
  total_paise: number;
  payment_status: string;
  payment_method: string | null;
}

const money = (p: number) => `Rs.${(p / 100).toFixed(2)}`;

function where(o: TicketOrder): string {
  if (o.source === "delivery") return `${o.delivery_platform ?? "Delivery"}`.toUpperCase();
  return o.table_label ? `Table ${o.table_label}` : o.order_type === "takeaway" ? "Takeaway" : "Counter";
}

export function timeText(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleString("en-IN", { timeZone, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true });
}

/** Kitchen ticket: big order number, where it goes, dishes and notes. No prices. */
export function kotLines(o: TicketOrder, opts: { timeZone: string; station?: Station | null }): PrintLine[] {
  const items = opts.station?.categoryIds.length ? o.items.filter((i) => i.category_id && opts.station!.categoryIds.includes(i.category_id)) : o.items;
  const out: PrintLine[] = [
    { t: "text", text: `KOT #${o.number}`, big: true, bold: true, align: "center" },
    { t: "text", text: where(o), bold: true, align: "center" },
    { t: "text", text: timeText(o.created_at, opts.timeZone) + (opts.station ? ` - ${opts.station.name}` : ""), align: "center" },
    { t: "rule" },
  ];
  for (const i of items) {
    out.push({ t: "text", text: `${i.qty} x ${i.name}`, bold: true, big: true });
    if (i.addons.length) out.push({ t: "text", text: `  + ${i.addons.map((a) => a.name).join(", ")}` });
    if (i.notes) out.push({ t: "text", text: `  "${i.notes}"` });
  }
  if (o.notes) out.push({ t: "rule" }, { t: "text", text: `Note: ${o.notes}`, bold: true });
  return out;
}

export interface ReceiptHeader {
  name: string;
  address?: string;
  gstin?: string;
  footer?: string;
  timeZone: string;
}

/** Customer bill with lines, discount, tax and total. */
export function receiptLines(o: TicketOrder, h: ReceiptHeader): PrintLine[] {
  const out: PrintLine[] = [{ t: "text", text: h.name, big: true, bold: true, align: "center" }];
  if (h.address) out.push({ t: "text", text: h.address, align: "center" });
  if (h.gstin) out.push({ t: "text", text: `GSTIN ${h.gstin}`, align: "center" });
  out.push(
    { t: "rule" },
    { t: "pair", left: `Bill #${o.number}`, right: where(o) },
    { t: "text", text: timeText(o.created_at, h.timeZone) },
  );
  if (o.customer_name) out.push({ t: "text", text: o.customer_name });
  out.push({ t: "rule" });
  for (const i of o.items) {
    out.push({ t: "pair", left: `${i.qty} x ${i.name}`, right: money(i.total_paise) });
    if (i.addons.length) out.push({ t: "text", text: `  + ${i.addons.map((a) => a.name).join(", ")}` });
  }
  out.push({ t: "rule" });
  if (o.discount_paise) out.push({ t: "pair", left: "Discount", right: `-${money(o.discount_paise)}` });
  out.push({ t: "pair", left: "Subtotal", right: money(o.subtotal_paise) });
  if (o.tax_paise) out.push({ t: "pair", left: "CGST + SGST", right: money(o.tax_paise) });
  if (o.round_off_paise) out.push({ t: "pair", left: "Round off", right: money(o.round_off_paise) });
  out.push({ t: "pair", left: "TOTAL", right: money(o.total_paise), bold: true });
  out.push({ t: "text", text: o.payment_status === "paid" ? `Paid${o.payment_method ? ` by ${o.payment_method.toUpperCase()}` : ""}` : "Not paid yet", align: "right" });
  if (h.footer) out.push({ t: "feed" }, { t: "text", text: h.footer, align: "center" });
  out.push({ t: "text", text: "Thank you!", align: "center" });
  return out;
}

/** The same ticket as plain text, for printing through the browser or showing on screen. */
export function renderText(lines: PrintLine[], widthMm: 58 | 80): string {
  const w = charsPerLine(widthMm);
  const pad = (s: string, align?: "left" | "center" | "right") =>
    align === "center" ? " ".repeat(Math.max(0, Math.floor((w - s.length) / 2))) + s : align === "right" ? s.padStart(w) : s;
  const out: string[] = [];
  for (const l of lines) {
    if (l.t === "rule") out.push("-".repeat(w));
    else if (l.t === "feed") for (let i = 0; i < (l.n ?? 1); i++) out.push("");
    else if (l.t === "pair") out.push(...pairLine(toPrintable(l.left), toPrintable(l.right), w));
    else out.push(...wrap(toPrintable(l.text), w).map((s) => pad(s, l.align)));
  }
  return out.join("\n");
}
