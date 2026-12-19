import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../context";
import { badRequest, forbidden } from "../errors";
import { checkLicence, issueLease, LEASE_DAYS, publicKeyFromPrivate } from "../licence";
import { parse } from "../validate";

/** An install that hasn't checked in for this long no longer holds one of the licence's places. */
const ACTIVE_DAYS = 30;

const checkinInput = z.object({
  licence: z.string().min(20).max(4000),
  instanceId: z.string().regex(/^[a-f0-9]{32}$/),
  tenantCount: z.number().int().min(0).max(100_000),
  version: z.string().max(40).optional(),
});

/**
 * The licence server. Only the server Parosa runs to sell self-host licences turns this on,
 * by setting LICENSING_PRIVATE_KEY. Self-host installs check in here for a lease.
 */
export async function licensingRoutes(app: FastifyInstance, ctx: AppContext) {
  const priv = ctx.cfg.LICENSING_PRIVATE_KEY;
  if (!priv) return;
  const pub = publicKeyFromPrivate(priv);

  app.post("/api/licensing/checkin", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const v = parse(checkinInput, req.body);
    const lic = checkLicence(v.licence, pub);
    if (!lic.valid || !lic.payload) throw forbidden(lic.reason ?? "Licence key isn't valid");
    const p = lic.payload;
    if (!p.id || !p.online) throw badRequest("This licence works without checking in");
    const revoked = await ctx.db.query<{ reason: string }>("SELECT reason FROM licence_revocations WHERE licence_id=$1", [p.id]);
    if (revoked.rows[0]) throw forbidden("This licence has been withdrawn. Contact Parosa.");
    if (v.tenantCount > p.maxTenants) throw forbidden(`This install runs ${v.tenantCount} restaurants, but its licence allows ${p.maxTenants}`);

    // one licence key on more servers than it was sold for: the other servers are refused
    const others = await ctx.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM licence_activations
        WHERE licence_id=$1 AND instance_id<>$2 AND last_seen > now() - make_interval(days => $3)`,
      [p.id, v.instanceId, ACTIVE_DAYS],
    );
    const seats = p.maxInstances ?? 1;
    const mine = await ctx.db.query("SELECT 1 FROM licence_activations WHERE licence_id=$1 AND instance_id=$2", [p.id, v.instanceId]);
    if (!mine.rowCount && others.rows[0]!.n >= seats) {
      throw forbidden(`This licence is already in use on ${seats === 1 ? "another server" : `${seats} other servers`}. Contact Parosa to move it.`);
    }
    await ctx.db.query(
      `INSERT INTO licence_activations (licence_id, instance_id, tenant_count) VALUES ($1,$2,$3)
       ON CONFLICT (licence_id, instance_id) DO UPDATE SET last_seen=now(), tenant_count=EXCLUDED.tenant_count`,
      [p.id, v.instanceId, v.tenantCount],
    );
    const now = new Date();
    const end = new Date(now.getTime() + LEASE_DAYS * 86_400_000);
    // the lease never outlasts the licence itself
    const expiresAt = p.expiresAt && new Date(p.expiresAt) < end ? new Date(p.expiresAt) : end;
    const lease = issueLease(
      { licenceId: p.id, instanceId: v.instanceId, licensee: p.licensee, maxTenants: p.maxTenants, modules: p.modules, issuedAt: now.toISOString(), expiresAt: expiresAt.toISOString() },
      priv,
    );
    return { lease, expiresAt: expiresAt.toISOString() };
  });
}
