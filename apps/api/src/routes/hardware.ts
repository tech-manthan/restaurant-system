import type { FastifyInstance } from "fastify";
import { drawerKick, encodeEscPos, kotLines, receiptLines, renderText, type PrintLine, type Printer, type TicketOrder } from "@parosa/shared";
import { z } from "zod";
import { requireStaff } from "../auth";
import { tenantById, type AppContext } from "../context";
import { badRequest, conflict, forbidden, notFound } from "../errors";
import { lanPrintingAllowed, sendRaw, type RawSender } from "../hardware/printer";
import { getOrder } from "../services/orders";
import { requireModule, type Tenant } from "../tenant";
import { parse } from "../validate";

const ticketQuery = z.object({
  orderId: z.string().uuid().optional(),
  kind: z.enum(["kot", "receipt", "test"]),
  printerId: z.string().max(40),
});

const RECEIPT_ROLES = new Set(["owner", "manager", "cashier", "waiter"]);

export async function hardwareRoutes(app: FastifyInstance, ctx: AppContext, send: RawSender = sendRaw) {
  const S = ctx.cfg.APP_SECRET;
  const anyStaff = requireStaff(S, ["manager", "cashier", "kitchen", "waiter"]);
  const cashiers = requireStaff(S, ["manager", "cashier"]);

  function printer(t: Tenant, id: string): Printer {
    const p = t.settings.hardware.printers.find((x) => x.id === id);
    if (!p) throw notFound("Printer not found");
    return p;
  }

  async function ticket(t: Tenant, role: string, p: Printer, kind: "kot" | "receipt" | "test", orderId?: string): Promise<Uint8Array> {
    const r = await ticketLines(t, role, p, kind, orderId);
    return encodeEscPos(r.lines, { widthMm: p.widthMm, drawer: r.drawer });
  }

  async function ticketLines(t: Tenant, role: string, p: Printer, kind: "kot" | "receipt" | "test", orderId?: string): Promise<{ lines: PrintLine[]; drawer: boolean }> {
    if (kind === "test") {
      return {
        drawer: false,
        lines: [
          { t: "text", text: "Parosa test print", big: true, bold: true, align: "center" },
          { t: "text", text: `${p.name} (${p.widthMm} mm)`, align: "center" },
          { t: "rule" },
          { t: "pair", left: "Left", right: "Right" },
        ],
      };
    }
    if (!orderId) throw badRequest("Pick an order to print");
    if (kind === "receipt" && !RECEIPT_ROLES.has(role)) throw forbidden("Your role can't print bills");
    const o = await getOrder(ctx.db, t.id, orderId);
    const cats = await ctx.db.query<{ id: string; category_id: string | null }>(
      "SELECT id, category_id FROM menu_items WHERE tenant_id=$1 AND id = ANY($2::uuid[])",
      [t.id, o.items.map((i) => i.menu_item_id).filter(Boolean)],
    );
    const cat = new Map(cats.rows.map((r) => [r.id, r.category_id]));
    const order: TicketOrder = { ...o, items: o.items.map((i) => ({ ...i, category_id: i.menu_item_id ? cat.get(i.menu_item_id) ?? null : null })) };
    const tz = t.settings.timezone;
    if (kind === "kot") {
      const station = t.settings.hardware.stations.find((s) => s.id === p.stationId) ?? null;
      return { lines: kotLines(order, { timeZone: tz, station }), drawer: false };
    }
    const tax = t.settings.tax;
    return {
      lines: receiptLines(order, { name: t.settings.branding.displayName || t.name, address: tax.address, gstin: tax.gstRegistered ? tax.gstin : undefined, footer: t.settings.invoice.footer, timeZone: tz }),
      drawer: p.openDrawer && order.payment_status === "paid" && order.payment_method === "cash",
    };
  }

  app.get("/api/hardware/status", { preHandler: anyStaff }, async (req) => {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "hardware");
    return { lanPrinting: lanPrintingAllowed(ctx.cfg) };
  });

  // bytes for a printer the browser talks to directly (USB or Bluetooth through Web Serial)
  app.get("/api/hardware/ticket", { preHandler: anyStaff }, async (req) => {
    const q = parse(ticketQuery, req.query);
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "hardware");
    const p = printer(t, q.printerId);
    const r = await ticketLines(t, req.staff!.role, p, q.kind, q.orderId);
    const bytes = encodeEscPos(r.lines, { widthMm: p.widthMm, drawer: r.drawer });
    return { base64: Buffer.from(bytes).toString("base64"), text: renderText(r.lines, p.widthMm), copies: q.kind === "test" ? 1 : p.copies };
  });

  // the server prints to a network printer on the restaurant's own network
  app.post("/api/hardware/print", { preHandler: anyStaff, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const q = parse(ticketQuery, req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "hardware");
    if (!lanPrintingAllowed(ctx.cfg)) throw forbidden("Network printing only works on a server inside your restaurant");
    const p = printer(t, q.printerId);
    if (p.connection !== "network") throw badRequest("This printer isn't a network printer");
    const bytes = await ticket(t, req.staff!.role, p, q.kind, q.orderId);
    try {
      for (let i = 0; i < (q.kind === "test" ? 1 : p.copies); i++) await send(p.host, p.port, bytes);
    } catch (e) {
      throw conflict(`${p.name}: ${(e as Error).message}`);
    }
    return { ok: true };
  });

  app.post("/api/hardware/drawer", { preHandler: cashiers }, async (req) => {
    const { printerId } = parse(z.object({ printerId: z.string().max(40) }), req.body);
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "hardware");
    const p = printer(t, printerId);
    if (p.connection !== "network") return { base64: Buffer.from(drawerKick()).toString("base64") };
    if (!lanPrintingAllowed(ctx.cfg)) throw forbidden("Network printing only works on a server inside your restaurant");
    try {
      await send(p.host, p.port, drawerKick());
    } catch (e) {
      throw conflict(`${p.name}: ${(e as Error).message}`);
    }
    return { ok: true };
  });
}
