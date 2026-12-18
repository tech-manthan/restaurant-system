import { createHmac, timingSafeEqual } from "node:crypto";
import { deliveryOrderSchema, type DeliveryEventType, type DeliveryOrder, type DeliveryPlatform } from "@parosa/shared";
import type { Config } from "../config";
import { badRequest } from "../errors";

/**
 * One adapter per delivery platform. It knows the platform's webhook shape and its
 * status calls; everything else in Parosa only sees the normalised DeliveryOrder.
 *
 * Swiggy and Zomato only share their partner APIs with approved partners, so the field
 * names below are a draft mapping. When a restaurant gets partner access, confirm them
 * against the partner docs and adjust only this file. Until then DELIVERY_MODE=mock keeps
 * every outbound call on this server.
 */
export interface InboundEvent {
  type: DeliveryEventType;
  externalOrderId: string;
  externalStoreId: string;
  order?: DeliveryOrder;
  reason?: string;
}

export type OutboundAction = "accept" | "food_ready" | "reject";

export interface DeliveryAdapter {
  platform: DeliveryPlatform;
  parse(body: unknown): InboundEvent;
}

const rupees = (v: unknown) => Math.round(Number(v ?? 0) * 100);
const str = (v: unknown) => (v === undefined || v === null ? undefined : String(v));
const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

function parseOrder(raw: unknown): DeliveryOrder {
  const r = deliveryOrderSchema.safeParse(raw);
  if (!r.success) throw badRequest("The delivery order is missing details");
  return r.data;
}

const SWIGGY_EVENTS: Record<string, DeliveryEventType> = {
  ORDER_PLACED: "order.placed",
  ORDER_CANCELLED: "order.cancelled",
  DE_ASSIGNED: "rider.assigned",
  DE_ARRIVED: "rider.arrived",
  ORDER_PICKEDUP: "order.picked_up",
  ORDER_DELIVERED: "order.delivered",
};

export const swiggy: DeliveryAdapter = {
  platform: "swiggy",
  parse(body) {
    const b = obj(body);
    const type = SWIGGY_EVENTS[String(b.event ?? "")];
    if (!type) throw badRequest("Unknown Swiggy event");
    const o = obj(b.order);
    const externalOrderId = str(o.order_id);
    const externalStoreId = str(o.outlet_id);
    if (!externalOrderId || !externalStoreId) throw badRequest("The Swiggy event has no order or outlet id");
    const ev: InboundEvent = { type, externalOrderId, externalStoreId, reason: str(o.cancel_reason) };
    if (type === "order.placed") {
      ev.order = parseOrder({
        externalOrderId,
        externalStoreId,
        customerName: str(obj(o.customer).name),
        notes: str(o.instructions),
        items: (Array.isArray(o.items) ? o.items : []).map((i) => {
          const it = obj(i);
          return {
            externalItemId: str(it.item_id),
            name: str(it.name),
            qty: Number(it.quantity),
            unitPricePaise: rupees(it.price),
            addons: (Array.isArray(it.addons) ? it.addons : []).map((a) => String(obj(a).name ?? "")).filter(Boolean),
          };
        }),
        packagingPaise: rupees(o.packing_charges),
        discountPaise: rupees(o.restaurant_discount),
        taxPaise: rupees(o.gst),
        totalPaise: rupees(o.order_total),
        prepMinutes: o.prep_time ? Number(o.prep_time) : undefined,
      });
    }
    return ev;
  },
};

const ZOMATO_EVENTS: Record<string, DeliveryEventType> = {
  "order.new": "order.placed",
  "order.cancelled": "order.cancelled",
  "rider.assigned": "rider.assigned",
  "rider.arrived": "rider.arrived",
  "order.picked_up": "order.picked_up",
  "order.delivered": "order.delivered",
};

export const zomato: DeliveryAdapter = {
  platform: "zomato",
  parse(body) {
    const b = obj(body);
    const type = ZOMATO_EVENTS[String(b.event_type ?? "")];
    if (!type) throw badRequest("Unknown Zomato event");
    const d = obj(b.data);
    const externalOrderId = str(d.order_id);
    const externalStoreId = str(d.res_id);
    if (!externalOrderId || !externalStoreId) throw badRequest("The Zomato event has no order or restaurant id");
    const ev: InboundEvent = { type, externalOrderId, externalStoreId, reason: str(d.reason) };
    if (type === "order.placed") {
      ev.order = parseOrder({
        externalOrderId,
        externalStoreId,
        customerName: str(d.customer_name),
        notes: str(d.special_instructions),
        items: (Array.isArray(d.dishes) ? d.dishes : []).map((i) => {
          const it = obj(i);
          return {
            externalItemId: str(it.dish_id),
            name: str(it.name),
            qty: Number(it.quantity),
            unitPricePaise: rupees(it.unit_cost),
            addons: (Array.isArray(it.customisations) ? it.customisations : []).map((a) => String(obj(a).name ?? "")).filter(Boolean),
          };
        }),
        packagingPaise: rupees(d.packaging_charge),
        discountPaise: rupees(d.merchant_discount),
        taxPaise: rupees(d.tax),
        totalPaise: rupees(d.net_amount),
      });
    }
    return ev;
  },
};

export const ADAPTERS: Record<DeliveryPlatform, DeliveryAdapter> = { swiggy, zomato };

export function hmacHex(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

export const MAX_SKEW_SECONDS = 300;

/**
 * Webhooks carry `x-parosa-timestamp` (unix seconds) and `x-parosa-signature`
 * = hex HMAC-SHA256 of `${timestamp}.${rawBody}` with the channel's webhook secret.
 * The timestamp stops an old, captured webhook from being replayed later.
 */
export function verifySignature(secret: string, raw: string, ts: string | undefined, sig: string | undefined, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!ts || !sig || !/^\d{9,11}$/.test(ts) || !/^[0-9a-f]{64}$/.test(sig)) return false;
  if (Math.abs(nowSec - Number(ts)) > MAX_SKEW_SECONDS) return false;
  const want = Buffer.from(hmacHex(secret, `${ts}.${raw}`), "hex");
  return timingSafeEqual(want, Buffer.from(sig, "hex"));
}

export function signBody(secret: string, raw: string, nowSec = Math.floor(Date.now() / 1000)) {
  const ts = String(nowSec);
  return { "x-parosa-timestamp": ts, "x-parosa-signature": hmacHex(secret, `${ts}.${raw}`) };
}

export interface SendResult {
  ok: boolean;
  error?: string;
}

/** Tell the platform about a status change. Mock mode records it and sends nothing. */
export async function sendToPlatform(
  cfg: Config,
  platform: DeliveryPlatform,
  apiToken: string | null,
  path: string,
  payload: Record<string, unknown>,
  fetchFn: typeof fetch = fetch,
): Promise<SendResult> {
  if (cfg.DELIVERY_MODE === "mock") return { ok: true };
  const base = platform === "swiggy" ? cfg.SWIGGY_API_BASE : cfg.ZOMATO_API_BASE;
  if (!base) return { ok: false, error: `The ${platform} partner API address isn't set on this server` };
  if (!apiToken) return { ok: false, error: "No partner API token saved for this channel" };
  try {
    const r = await fetchFn(`${base.replace(/\/$/, "")}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    return r.ok ? { ok: true } : { ok: false, error: `${platform} said ${r.status}` };
  } catch {
    return { ok: false, error: `Couldn't reach ${platform}` };
  }
}
