import type { FastifyInstance } from "fastify";
import { DELIVERY_PLATFORMS, deliveryChannelInput, itemMapInput, PLATFORM_LABEL, type DeliveryPlatform } from "@parosa/shared";
import { z } from "zod";
import { requireStaff } from "../auth";
import { tenantById, tenantBySlug, type AppContext } from "../context";
import { badRequest, conflict, forbidden, notFound } from "../errors";
import { ADAPTERS, sendToPlatform, signBody, verifySignature } from "../delivery/adapters";
import { applyEvent, channelFor, logEvent, type ChannelRow } from "../delivery/service";
import { decryptSecret, encryptSecret, randomToken } from "../security";
import { has, requireModule } from "../tenant";
import { parse } from "../validate";

const platformParam = z.object({ platform: z.enum(DELIVERY_PLATFORMS) });

export async function deliveryRoutes(app: FastifyInstance, ctx: AppContext) {
  const S = ctx.cfg.APP_SECRET;
  const managers = requireStaff(S, ["manager"]);

  const webhookUrl = (slug: string, p: DeliveryPlatform) => `${ctx.cfg.PUBLIC_URL.replace(/\/$/, "")}/api/webhooks/delivery/${p}/${slug}`;
  const view = (ch: ChannelRow | null, slug: string, p: DeliveryPlatform) => ({
    platform: p,
    label: PLATFORM_LABEL[p],
    connected: Boolean(ch),
    externalStoreId: ch?.external_store_id ?? null,
    isActive: ch?.is_active ?? false,
    autoAccept: ch?.auto_accept ?? false,
    hasApiToken: Boolean(ch?.api_token_enc),
    webhookUrl: webhookUrl(slug, p),
  });

  async function managerTenant(req: { staff?: { tenantId: string } }) {
    const t = await tenantById(ctx, req.staff!.tenantId);
    requireModule(t, "delivery_sync");
    return t;
  }

  app.get("/api/delivery/channels", { preHandler: managers }, async (req) => {
    const t = await managerTenant(req);
    const r = await ctx.db.query<ChannelRow>("SELECT * FROM delivery_channels WHERE tenant_id=$1", [t.id]);
    const by = new Map(r.rows.map((c) => [c.platform, c]));
    return { mode: ctx.cfg.DELIVERY_MODE, channels: DELIVERY_PLATFORMS.map((p) => view(by.get(p) ?? null, t.slug, p)) };
  });

  // connect or update a platform. The webhook secret is shown once, when first created.
  app.put<{ Params: { platform: string } }>("/api/delivery/channels/:platform", { preHandler: managers }, async (req) => {
    const { platform } = parse(platformParam, req.params);
    const input = parse(deliveryChannelInput, req.body);
    const t = await managerTenant(req);
    const existing = await channelFor(ctx.db, t.id, platform);
    const token = input.apiToken ? encryptSecret(input.apiToken, S) : null;
    let secret: string | null = null;
    try {
      if (existing) {
        await ctx.db.query(
          `UPDATE delivery_channels SET external_store_id=$3, is_active=$4, auto_accept=$5,
             api_token_enc=COALESCE($6, api_token_enc), updated_at=now() WHERE tenant_id=$1 AND platform=$2`,
          [t.id, platform, input.externalStoreId, input.isActive, input.autoAccept, token],
        );
      } else {
        secret = randomToken(32);
        await ctx.db.query(
          `INSERT INTO delivery_channels (tenant_id, platform, external_store_id, is_active, auto_accept, webhook_secret_enc, api_token_enc)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [t.id, platform, input.externalStoreId, input.isActive, input.autoAccept, encryptSecret(secret, S), token],
        );
      }
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw conflict("That store id is already linked to another restaurant");
      throw e;
    }
    return { channel: view(await channelFor(ctx.db, t.id, platform), t.slug, platform), webhookSecret: secret };
  });

  app.post<{ Params: { platform: string } }>("/api/delivery/channels/:platform/rotate-secret", { preHandler: managers }, async (req) => {
    const { platform } = parse(platformParam, req.params);
    const t = await managerTenant(req);
    const secret = randomToken(32);
    const u = await ctx.db.query("UPDATE delivery_channels SET webhook_secret_enc=$3, updated_at=now() WHERE tenant_id=$1 AND platform=$2", [t.id, platform, encryptSecret(secret, S)]);
    if (!u.rowCount) throw notFound("Connect this platform first");
    return { webhookSecret: secret };
  });

  app.delete<{ Params: { platform: string } }>("/api/delivery/channels/:platform", { preHandler: managers }, async (req) => {
    const { platform } = parse(platformParam, req.params);
    const t = await managerTenant(req);
    await ctx.db.query("DELETE FROM delivery_channels WHERE tenant_id=$1 AND platform=$2", [t.id, platform]);
    return { ok: true };
  });

  // platform dishes seen so far and what they map to
  app.get<{ Params: { platform: string } }>("/api/delivery/:platform/items", { preHandler: managers }, async (req) => {
    const { platform } = parse(platformParam, req.params);
    const t = await managerTenant(req);
    const r = await ctx.db.query(
      `SELECT d.external_item_id AS "externalItemId", d.last_name AS "platformName", d.menu_item_id AS "menuItemId", m.name AS "menuName", d.updated_at AS "lastSeen"
         FROM delivery_item_map d LEFT JOIN menu_items m ON m.id=d.menu_item_id AND m.tenant_id=d.tenant_id
        WHERE d.tenant_id=$1 AND d.platform=$2 ORDER BY (d.menu_item_id IS NULL) DESC, d.last_name`,
      [t.id, platform],
    );
    return { items: r.rows };
  });

  app.put<{ Params: { platform: string } }>("/api/delivery/:platform/items", { preHandler: managers }, async (req) => {
    const { platform } = parse(platformParam, req.params);
    const input = parse(itemMapInput, req.body);
    const t = await managerTenant(req);
    if (input.menuItemId) {
      const m = await ctx.db.query("SELECT 1 FROM menu_items WHERE tenant_id=$1 AND id=$2 AND NOT is_deleted", [t.id, input.menuItemId]);
      if (!m.rows[0]) throw notFound("That dish isn't on your menu");
    }
    await ctx.db.query(
      `INSERT INTO delivery_item_map (tenant_id, platform, external_item_id, menu_item_id) VALUES ($1,$2,$3,$4)
       ON CONFLICT (tenant_id, platform, external_item_id) DO UPDATE SET menu_item_id=EXCLUDED.menu_item_id, updated_at=now()`,
      [t.id, platform, input.externalItemId, input.menuItemId],
    );
    return { ok: true };
  });

  app.get("/api/delivery/events", { preHandler: managers }, async (req) => {
    const t = await managerTenant(req);
    const r = await ctx.db.query(
      `SELECT e.id, e.platform, e.direction, e.kind, e.ok, e.detail, e.created_at AS "createdAt", o.number AS "orderNumber"
         FROM delivery_events e LEFT JOIN orders o ON o.id=e.order_id WHERE e.tenant_id=$1 ORDER BY e.id DESC LIMIT 100`,
      [t.id],
    );
    return { events: r.rows };
  });

  // push which dishes are available, so sold-out dishes stop showing on the platform
  app.post<{ Params: { platform: string } }>("/api/delivery/:platform/menu-sync", { preHandler: managers }, async (req) => {
    const { platform } = parse(platformParam, req.params);
    const t = await managerTenant(req);
    const ch = await channelFor(ctx.db, t.id, platform);
    if (!ch) throw notFound("Connect this platform first");
    const r = await ctx.db.query<{ external_item_id: string; available: boolean }>(
      `SELECT d.external_item_id, (m.is_available AND COALESCE(c.is_active, true)) AS available
         FROM delivery_item_map d JOIN menu_items m ON m.id=d.menu_item_id AND m.tenant_id=d.tenant_id AND NOT m.is_deleted
         LEFT JOIN menu_categories c ON c.id=m.category_id
        WHERE d.tenant_id=$1 AND d.platform=$2`,
      [t.id, platform],
    );
    const token = ch.api_token_enc ? decryptSecret(ch.api_token_enc, S) : null;
    const res = await sendToPlatform(ctx.cfg, platform, token, "/menu/availability", {
      storeId: ch.external_store_id,
      items: r.rows.map((x) => ({ id: x.external_item_id, available: x.available })),
    });
    await logEvent(ctx.db, t, platform, "out", "menu_sync", res.ok, res.error ?? `${r.rows.length} dishes`);
    if (!res.ok) throw conflict(res.error ?? "Menu sync failed");
    return { ok: true, items: r.rows.length, mode: ctx.cfg.DELIVERY_MODE };
  });

  // mock mode only: send yourself a sample platform order through the real webhook path
  app.post<{ Params: { platform: string } }>("/api/delivery/:platform/test-order", { preHandler: managers }, async (req) => {
    const { platform } = parse(platformParam, req.params);
    if (ctx.cfg.DELIVERY_MODE !== "mock") throw forbidden("Test orders only work while delivery sync is in mock mode");
    const t = await managerTenant(req);
    const ch = await channelFor(ctx.db, t.id, platform);
    if (!ch) throw notFound("Connect this platform first");
    const menu = await ctx.db.query<{ id: string; name: string; price_paise: number }>(
      "SELECT id, name, price_paise FROM menu_items WHERE tenant_id=$1 AND NOT is_deleted AND is_available ORDER BY sort, name LIMIT 2",
      [t.id],
    );
    if (!menu.rows.length) throw badRequest("Add a dish to your menu first");
    const orderId = `TEST-${randomToken(6)}`;
    const items = menu.rows.map((m, i) => ({ id: `test-${m.id.slice(0, 8)}`, name: m.name, qty: i + 1, rupees: m.price_paise / 100 }));
    const total = items.reduce((s, i) => s + i.rupees * i.qty, 0);
    const body = platform === "swiggy"
      ? { event: "ORDER_PLACED", order: { order_id: orderId, outlet_id: ch.external_store_id, customer: { name: "Test guest" }, items: items.map((i) => ({ item_id: i.id, name: i.name, quantity: i.qty, price: i.rupees })), packing_charges: 0, restaurant_discount: 0, gst: 0, order_total: total } }
      : { event_type: "order.new", data: { order_id: orderId, res_id: ch.external_store_id, customer_name: "Test guest", dishes: items.map((i) => ({ dish_id: i.id, name: i.name, quantity: i.qty, unit_cost: i.rupees })), net_amount: total } };
    const raw = JSON.stringify(body);
    const res = await app.inject({
      method: "POST",
      url: `/api/webhooks/delivery/${platform}/${t.slug}`,
      headers: { "content-type": "application/json", ...signBody(decryptSecret(ch.webhook_secret_enc, S), raw) },
      payload: raw,
    });
    if (res.statusCode >= 300) throw conflict(res.json().message ?? "The test order didn't go through");
    return res.json();
  });

  // ---- platform webhooks (no login; signed with the channel's webhook secret) ----
  app.register(async (scope) => {
    scope.addContentTypeParser("application/json", { parseAs: "string", bodyLimit: 256 * 1024 }, (req, body, done) => {
      (req as unknown as { rawBody: string }).rawBody = body as string;
      try {
        done(null, JSON.parse(body as string));
      } catch {
        done(badRequest("Invalid JSON"), undefined);
      }
    });

    scope.post<{ Params: { platform: string; slug: string } }>(
      "/api/webhooks/delivery/:platform/:slug",
      { config: { rateLimit: { max: 300, timeWindow: "1 minute" } } },
      async (req, reply) => {
        const { platform } = parse(platformParam, { platform: req.params.platform });
        const t = await tenantBySlug(ctx, req.params.slug);
        const ch = await channelFor(ctx.db, t.id, platform);
        const raw = (req as unknown as { rawBody?: string }).rawBody ?? "";
        const ts = req.headers["x-parosa-timestamp"];
        const sig = req.headers["x-parosa-signature"];
        // same answer for "not connected" and "bad signature", so nobody can probe which restaurants use which platform
        if (!ch || !verifySignature(decryptSecret(ch.webhook_secret_enc, S), raw, typeof ts === "string" ? ts : undefined, typeof sig === "string" ? sig : undefined)) {
          throw forbidden("Bad webhook signature");
        }
        if (!ch.is_active || !has(t, "delivery_sync")) {
          await logEvent(ctx.db, t, platform, "in", "ignored", false, "Channel or module is switched off");
          reply.code(409);
          return { ok: false, message: "This restaurant isn't taking orders from this platform right now" };
        }
        const ev = ADAPTERS[platform].parse(req.body);
        if (ev.externalStoreId !== ch.external_store_id) {
          await logEvent(ctx.db, t, platform, "in", ev.type, false, "Store id doesn't match this restaurant");
          throw forbidden("That store isn't linked to this restaurant");
        }
        try {
          const r = await applyEvent(ctx, t, ch, ev);
          await logEvent(ctx.db, t, platform, "in", ev.type, true, r.created === false ? "Already received" : null, r.orderId);
          return { ok: true, orderId: r.orderId, duplicate: r.created === false };
        } catch (e) {
          await logEvent(ctx.db, t, platform, "in", ev.type, false, (e as Error).message);
          throw e;
        }
      },
    );
  });
}
