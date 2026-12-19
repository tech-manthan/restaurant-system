import type { Config } from "./config";

export interface SendResult {
  ok: boolean;
  error?: string;
}

/**
 * Sends a bill over the WhatsApp Business Cloud API using an approved template.
 * In mock mode nothing leaves the server; the message is only recorded.
 */
export async function sendWhatsAppTemplate(cfg: Config, to: string, body: string, fetchFn: typeof fetch = fetch, template = cfg.WHATSAPP_TEMPLATE): Promise<SendResult> {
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
        template: { name: template, language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: body.slice(0, 1000) }] }] },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return { ok: false, error: `WhatsApp said ${r.status}` };
    return { ok: true };
  } catch {
    return { ok: false, error: "Couldn't reach WhatsApp" };
  }
}

export interface CodeSendResult extends SendResult {
  /** Only in development with OTP_MODE=mock, so a code can be tried without a phone. */
  devCode?: string;
}

/** Sends a one-time code to a phone, as OTP_MODE says. */
export type CodeSender = (to: string, code: string, restaurant: string) => Promise<CodeSendResult>;

export function makeCodeSender(cfg: Config, fetchFn: typeof fetch = fetch): CodeSender {
  return async (to, code, restaurant) => {
    const text = `${code} is your ${restaurant} loyalty code. It works for 10 minutes. Give it to staff only when you want to use your points.`;
    if (cfg.OTP_MODE === "mock") {
      // a live server must really send the code, or anyone could read it off the screen
      if (cfg.NODE_ENV === "production") return { ok: false, error: "Text codes aren't set up on this server" };
      return { ok: true, devCode: code };
    }
    if (cfg.OTP_MODE === "whatsapp") {
      if (cfg.WHATSAPP_MODE === "mock") return { ok: false, error: "Text codes aren't set up on this server" };
      return sendWhatsAppTemplate(cfg, to, code, fetchFn, cfg.OTP_WHATSAPP_TEMPLATE);
    }
    if (!cfg.OTP_HTTP_URL || !cfg.OTP_HTTP_TOKEN) return { ok: false, error: "Text codes aren't set up on this server" };
    try {
      const r = await fetchFn(cfg.OTP_HTTP_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${cfg.OTP_HTTP_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ to, text }),
        signal: AbortSignal.timeout(10_000),
      });
      return r.ok ? { ok: true } : { ok: false, error: "The text message service didn't take the code" };
    } catch {
      return { ok: false, error: "Couldn't reach the text message service" };
    }
  };
}
