import type { FastifyInstance } from "fastify";
import { EXPORT_FORMATS, gstSummaryCsv, tallyXml, zohoCsv, type ExportInvoice } from "@parosa/shared";
import { z } from "zod";
import { requireStaff } from "../auth";
import { tenantById, type AppContext } from "../context";
import { badRequest } from "../errors";
import type { InvoiceData } from "../services/invoices";
import { requireModule } from "../tenant";
import { parse } from "../validate";

const MAX_DAYS = 366;
const q = z.object({
  format: z.enum(EXPORT_FORMATS),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export async function accountingRoutes(app: FastifyInstance, ctx: AppContext) {
  const managers = requireStaff(ctx.cfg.APP_SECRET, ["manager"]);

  app.get("/api/accounting/export", { preHandler: managers }, async (req, reply) => {
    const { format, from, to } = parse(q, req.query);
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (!(days >= 0) || days > MAX_DAYS) throw badRequest(`Pick a range of up to ${MAX_DAYS} days`);
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "accounting_export");
    const tz = t.settings.timezone;
    const r = await ctx.db.query<{ invoice_no: string; issued_at: Date; data: InvoiceData; status: string; payment_status: string; payment_method: string | null }>(
      `SELECT i.invoice_no, i.issued_at, i.data, o.status, o.payment_status, o.payment_method
         FROM invoices i JOIN orders o ON o.id=i.order_id
        WHERE i.tenant_id=$1 AND (i.issued_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date AND o.status <> 'cancelled'
        ORDER BY i.seq`,
      [t.id, tz, from, to],
    );
    const invoices: ExportInvoice[] = r.rows.map((x) => ({
      invoiceNo: x.invoice_no,
      issuedAt: new Date(x.issued_at).toISOString(),
      customerName: x.data.buyer?.name ?? null,
      paymentStatus: x.payment_status,
      paymentMethod: x.payment_method,
      lines: x.data.lines,
      totals: x.data.totals,
    }));
    const s = t.settings.accounting;
    const base = `parosa-${t.slug}-${from}-to-${to}`;
    let body: string;
    let type: string;
    let name: string;
    if (format === "tally") {
      body = tallyXml(invoices, s, { company: t.settings.tax.legalName || undefined, timeZone: tz });
      type = "application/xml; charset=utf-8";
      name = `${base}-tally.xml`;
    } else if (format === "zoho") {
      body = zohoCsv(invoices, s, { timeZone: tz });
      type = "text/csv; charset=utf-8";
      name = `${base}-zoho-invoices.csv`;
    } else {
      body = gstSummaryCsv(invoices, { timeZone: tz });
      type = "text/csv; charset=utf-8";
      name = `${base}-gst-summary.csv`;
    }
    reply.header("content-type", type).header("content-disposition", `attachment; filename="${name}"`).header("x-invoice-count", String(invoices.length));
    return body;
  });
}
