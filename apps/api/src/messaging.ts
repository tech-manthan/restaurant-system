import type { Config } from "./config";

export interface SendResult {
  ok: boolean;
  error?: string;
}

/**
 * Sends a bill over the WhatsApp Business Cloud API using an approved template.
 * In mock mode nothing leaves the server; the message is only recorded.
 */
export async function sendWhatsAppTemplate(cfg: Config, to: string, body: string, fetchFn: typeof fetch = fetch): Promise<SendResult> {
  if (cfg.WHATSAPP_MODE === "mock") return { ok: true };
  if (!cfg.WHATSAPP_CLOUD_TOKEN || !cfg.WHATSAPP_PHONE_NUMBER_ID) return { ok: false, error: "WhatsApp Cloud isn't set up on this server" };
  try {
    const r = await fetchFn(`${cfg.WHATSAPP_API_BASE}/${encodeURIComponent(cfg.WHATSAPP_PHONE_NUMBER_ID)}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.WHATSAPP_CLOUD_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to,
        type: "template",
        template: { name: cfg.WHATSAPP_TEMPLATE, language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: body.slice(0, 1000) }] }] },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return { ok: false, error: `WhatsApp said ${r.status}` };
    return { ok: true };
  } catch {
    return { ok: false, error: "Couldn't reach WhatsApp" };
  }
}
