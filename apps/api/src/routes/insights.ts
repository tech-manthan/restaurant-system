import type { FastifyInstance } from "fastify";
import {
  classifyDishes,
  dishTrends,
  formatINR,
  hourLabel,
  peakAndQuiet,
  priceHints,
  weekdayForecast,
  WEEKDAYS,
  type DishStat,
  type HourCell,
} from "@parosa/shared";
import { z } from "zod";
import { requireStaff } from "../auth";
import { tenantById, type AppContext } from "../context";
import { has, requireModule } from "../tenant";
import { parse } from "../validate";

export async function insightRoutes(app: FastifyInstance, ctx: AppContext) {
  const managers = requireStaff(ctx.cfg.APP_SECRET, ["manager"]);

  app.get("/api/insights", { preHandler: managers }, async (req) => {
    const { days } = parse(z.object({ days: z.coerce.number().int().min(7).max(180).default(28) }), req.query);
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "ai_insights");
    const tz = t.settings.timezone;
    // whole local days ending yesterday, so a half-finished today doesn't skew anything
    const range = `o.tenant_id=$1 AND o.payment_status='paid' AND (o.created_at AT TIME ZONE $2)::date BETWEEN (now() AT TIME ZONE $2)::date - $3::int AND (now() AT TIME ZONE $2)::date - 1`;
    const args = [t.id, tz, days];

    const withCost = has(t, "recipe_inventory");
    const dishRows = await ctx.db.query<{ id: string; name: string; qty: number; revenue: string; price_paise: number; cost: string | null; recipe_lines: number }>(
      `SELECT m.id, m.name, coalesce(s.qty,0)::int AS qty, coalesce(s.revenue,0)::bigint AS revenue, m.price_paise,
              ${withCost ? "(SELECT sum(r.qty * si.avg_cost_paise) FROM recipe_lines r JOIN stock_items si ON si.id=r.stock_item_id WHERE r.menu_item_id=m.id)" : "NULL"} AS cost,
              ${withCost ? "(SELECT count(*)::int FROM recipe_lines r WHERE r.menu_item_id=m.id)" : "0"} AS recipe_lines
         FROM menu_items m
         LEFT JOIN (
           SELECT oi.menu_item_id, sum(oi.qty) AS qty, sum(oi.total_paise) AS revenue
             FROM order_items oi JOIN orders o ON o.id=oi.order_id
            WHERE ${range} GROUP BY oi.menu_item_id
         ) s ON s.menu_item_id=m.id
        WHERE m.tenant_id=$1 AND NOT m.is_deleted`,
      args,
    );
    const stats: DishStat[] = dishRows.rows.map((r) => ({
      id: r.id, name: r.name, qty: r.qty, revenuePaise: Number(r.revenue), pricePaise: r.price_paise,
      costPaise: r.recipe_lines > 0 && r.cost !== null ? Math.round(Number(r.cost)) : null,
    }));
    const dishes = classifyDishes(stats);
    const notSold = stats.filter((s) => s.qty === 0).map((s) => s.name);
    const hints = priceHints(dishes, formatINR);

    const cellRows = await ctx.db.query<{ weekday: number; hour: number; orders: number; sales: string }>(
      `SELECT extract(dow FROM o.created_at AT TIME ZONE $2)::int AS weekday, extract(hour FROM o.created_at AT TIME ZONE $2)::int AS hour,
              count(*)::int AS orders, sum(o.total_paise)::bigint AS sales
         FROM orders o WHERE ${range} GROUP BY 1, 2`,
      args,
    );
    const cells: HourCell[] = cellRows.rows.map((r) => ({ weekday: r.weekday, hour: r.hour, orders: r.orders, salesPaise: Number(r.sales) }));
    const { peaks, quiet } = peakAndQuiet(cells);

    const dayRows = await ctx.db.query<{ day: string; orders: number; sales: string }>(
      `SELECT to_char((o.created_at AT TIME ZONE $2)::date,'YYYY-MM-DD') AS day, count(*)::int AS orders, sum(o.total_paise)::bigint AS sales
         FROM orders o WHERE ${range} GROUP BY 1 ORDER BY 1`,
      args,
    );
    const history = dayRows.rows.map((r) => ({ day: r.day, orders: r.orders, salesPaise: Number(r.sales) }));
    const todayLocal = (await ctx.db.query<{ d: string }>("SELECT to_char((now() AT TIME ZONE $1)::date,'YYYY-MM-DD') AS d", [tz])).rows[0]!.d;
    const forecast = weekdayForecast(history, todayLocal, 7);

    // last 7 full days against the 7 before them
    const trendRows = await ctx.db.query<{ name: string; recent: boolean; qty: number }>(
      `SELECT oi.name, ((o.created_at AT TIME ZONE $2)::date >= (now() AT TIME ZONE $2)::date - 7) AS recent, sum(oi.qty)::int AS qty
         FROM order_items oi JOIN orders o ON o.id=oi.order_id
        WHERE o.tenant_id=$1 AND o.payment_status='paid'
          AND (o.created_at AT TIME ZONE $2)::date BETWEEN (now() AT TIME ZONE $2)::date - 14 AND (now() AT TIME ZONE $2)::date - 1
        GROUP BY 1, 2`,
      [t.id, tz],
    );
    const before = new Map<string, number>();
    const after = new Map<string, number>();
    for (const r of trendRows.rows) (r.recent ? after : before).set(r.name, r.qty);
    const trends = dishTrends(before, after);

    const totalSales = history.reduce((s, h) => s + h.salesPaise, 0);
    const totalOrders = history.reduce((s, h) => s + h.orders, 0);
    const highlights: string[] = [];
    if (totalOrders) {
      highlights.push(`${totalOrders} paid orders worth ${formatINR(totalSales)} in the last ${days} days, ${formatINR(Math.round(totalSales / totalOrders))} a bill on average.`);
      if (peaks[0]) highlights.push(`Your busiest slot is ${WEEKDAYS[peaks[0].weekday]} around ${hourLabel(peaks[0].hour)}, with ${peaks[0].orders} orders over the period.`);
      if (quiet[0]) highlights.push(`${WEEKDAYS[quiet[0].weekday]} around ${hourLabel(quiet[0].hour)} is quiet. A happy-hour offer or a combo could fill it.`);
      const top = dishes[0];
      if (top) highlights.push(`${top.name} is ${top.sharePct}% of dishes sold.`);
      if (trends.rising[0]) highlights.push(`${trends.rising[0].name} is up ${trends.rising[0].changePct}% this week.`);
      if (trends.falling[0]) highlights.push(`${trends.falling[0].name} is down ${Math.abs(trends.falling[0].changePct)}% this week.`);
      if (notSold.length) highlights.push(`${notSold.length} dish${notSold.length === 1 ? " hasn't" : "es haven't"} sold at all in this period.`);
    }
    return {
      days,
      costsFromRecipes: withCost,
      enoughData: totalOrders >= 20,
      totals: { orders: totalOrders, salesPaise: totalSales },
      highlights,
      dishes,
      notSold,
      hints,
      heatmap: cells,
      peaks,
      quiet,
      forecast,
      trends,
    };
  });
}
