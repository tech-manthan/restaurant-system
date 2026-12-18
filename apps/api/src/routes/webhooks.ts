import type { FastifyInstance } from "fastify";
import { tenantBySlug, type AppContext } from "../context";
import { badRequest, forbidden } from "../errors";
import { captureOnlinePayment, failOnlinePayment } from "../services/payments";

interface RazorpayWebhook {
  event: string;
  payload?: { payment?: { entity?: { id: string; order_id: string; amount: number; status: string } } };
}

/**
 * Razorpay webhooks: point the Razorpay dashboard at /api/webhooks/razorpay/<restaurant-address>
 * with the same webhook secret saved in Settings > Payments. Captures payments even if the
 * guest closed the page before the browser callback.
 */
export async function webhookRoutes(app: FastifyInstance, ctx: AppContext) {
  app.register(async (scope) => {
    scope.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
      (req as unknown as { rawBody: string }).rawBody = body as string;
      try {
        done(null, JSON.parse(body as string));
      } catch {
        done(badRequest("Invalid JSON"), undefined);
      }
    });

    scope.post<{ Params: { slug: string } }>("/api/webhooks/razorpay/:slug", async (req) => {
      const t = await tenantBySlug(ctx, req.params.slug);
      const provider = ctx.payments(t);
      const sig = req.headers["x-razorpay-signature"];
      const raw = (req as unknown as { rawBody?: string }).rawBody ?? "";
      if (!provider || typeof sig !== "string" || !provider.verifyWebhook(raw, sig)) throw forbidden("Bad webhook signature");
      const body = req.body as RazorpayWebhook;
      const p = body.payload?.payment?.entity;
      if (!p?.order_id) return { ok: true, ignored: true };
      try {
        if (body.event === "payment.captured" || body.event === "order.paid") {
          await captureOnlinePayment(ctx, t, p.order_id, p.id, p.amount);
        } else if (body.event === "payment.failed") {
          await failOnlinePayment(ctx, t, p.order_id);
        }
      } catch (e) {
        // unknown gateway orders (e.g. from another system on the same account) are acknowledged, not retried forever
        if ((e as { status?: number }).status === 404) return { ok: true, ignored: true };
        throw e;
      }
      return { ok: true };
    });
  });
}
