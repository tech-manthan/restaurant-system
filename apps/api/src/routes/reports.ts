import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireStaff } from "../auth";
import { tenantById, type AppContext } from "../context";
import { badRequest } from "../errors";
import { requireModule } from "../tenant";
import { parse } from "../validate";

export async function reportRoutes(app: FastifyInstance, ctx: AppContext) {
  const managers = requireStaff(ctx.cfg.APP_SECRET, ["manager"]);
  const q = z.object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  });

  app.get("/api/reports/summary", { preHandler: managers }, async (req) => {
    const { from, to } = parse(q, req.query);
    if (Date.parse(to) - Date.parse(from) > 366 * 86_400_000 || Date.parse(to) < Date.parse(from)) throw badRequest("Pick a range of up to one year");
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "reports");
    const tz = t.settings.timezone;
    const range = `o.tenant_id=$1 AND (o.created_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date`;
    const args = [t.id, tz, from, to];
    const totals = await ctx.db.query(
      `SELECT count(*)::int AS orders,
              count(*) FILTER (WHERE o.status='cancelled')::int AS cancelled,
              coalesce(sum(o.total_paise) FILTER (WHERE o.payment_status='paid'),0)::float8 AS sales_paise,
              coalesce(sum(o.tax_paise) FILTER (WHERE o.payment_status='paid'),0)::float8 AS tax_paise,
              coalesce(sum(o.total_paise) FILTER (WHERE o.payment_status<>'paid' AND o.status<>'cancelled'),0)::float8 AS unpaid_paise
         FROM orders o WHERE ${range}`,
      args,
    );
    const byMethod = await ctx.db.query(
      // From captured payments, so a bill split across cash and UPI counts in both.
      `SELECT p.method, count(DISTINCT p.order_id)::int AS orders, sum(p.amount_paise)::float8 AS amount_paise
         FROM payments p JOIN orders o ON o.id=p.order_id
        WHERE ${range} AND o.payment_status='paid' AND p.status='captured' GROUP BY 1 ORDER BY 3 DESC`,
      args,
    );
    const topItems = await ctx.db.query(
      `SELECT oi.name, sum(oi.qty)::int AS qty, sum(oi.total_paise)::float8 AS amount_paise
         FROM order_items oi JOIN orders o ON o.id=oi.order_id
        WHERE ${range} AND o.status<>'cancelled' GROUP BY oi.name ORDER BY 2 DESC, 3 DESC LIMIT 10`,
      args,
    );
    const byHour = await ctx.db.query(
      `SELECT extract(hour FROM o.created_at AT TIME ZONE $2)::int AS hour, count(*)::int AS orders,
              coalesce(sum(o.total_paise) FILTER (WHERE o.payment_status='paid'),0)::float8 AS sales_paise
         FROM orders o WHERE ${range} AND o.status<>'cancelled' GROUP BY 1 ORDER BY 1`,
      args,
    );
    const byDay = await ctx.db.query(
      `SELECT to_char((o.created_at AT TIME ZONE $2)::date,'YYYY-MM-DD') AS day, count(*)::int AS orders,
              coalesce(sum(o.total_paise) FILTER (WHERE o.payment_status='paid'),0)::float8 AS sales_paise
         FROM orders o WHERE ${range} AND o.status<>'cancelled' GROUP BY 1 ORDER BY 1`,
      args,
    );
    const tot = totals.rows[0];
    const paidOrders = byMethod.rows.reduce((s: number, r: { orders: number }) => s + r.orders, 0);
    return {
      from,
      to,
      totals: { ...tot, avg_order_paise: paidOrders ? Math.round(tot.sales_paise / paidOrders) : 0 },
      byMethod: byMethod.rows,
      topItems: topItems.rows,
      byHour: byHour.rows,
      byDay: byDay.rows,
    };
  });
}
