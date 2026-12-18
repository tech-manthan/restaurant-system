import { SignJWT, jwtVerify } from "jose";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Queryable } from "./db";
import type { Role } from "@parosa/shared";
import { forbidden, unauthorized } from "./errors";

export interface StaffClaims {
  userId: string;
  tenantId: string;
  role: Role;
  name: string;
  /** The account's token_version when the login was made. */
  tv?: number;
}

declare module "fastify" {
  interface FastifyRequest {
    staff?: StaffClaims;
  }
  interface FastifyInstance {
    parosaRoutes: { method: string; url: string }[];
    /** Where requireStaff checks that a login is still good. */
    authDb: Queryable;
  }
}

const ISSUER = "restaurant-system";

function key(secret: string): Uint8Array {
  return new TextEncoder().encode("rs-jwt:" + secret);
}

export async function signStaffToken(c: StaffClaims, secret: string, ttl = "12h"): Promise<string> {
  return new SignJWT({ tid: c.tenantId, role: c.role, name: c.name, tv: c.tv ?? 0 })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(c.userId)
    .setIssuer(ISSUER)
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(key(secret));
}

export async function verifyStaffToken(token: string, secret: string): Promise<StaffClaims> {
  const { payload } = await jwtVerify(token, key(secret), { issuer: ISSUER, algorithms: ["HS256"] });
  // a stream ticket is not a login
  if (payload.aud !== undefined) throw new Error("Not a login token");
  return { userId: String(payload.sub), tenantId: String(payload.tid), role: payload.role as Role, name: String(payload.name ?? ""), tv: Number(payload.tv ?? 0) };
}

/**
 * Is this login still good right now? The account must still exist, be switched on, belong to
 * an active restaurant, and not have been signed out everywhere since the token was made. The
 * role comes from the database, so a demotion takes effect at once.
 */
export async function currentStaff(db: Queryable, c: StaffClaims): Promise<StaffClaims | null> {
  const r = await db.query<{ role: Role; name: string; is_active: boolean; status: string; token_version: number }>(
    "SELECT u.role, u.name, u.is_active, t.status, u.token_version FROM users u JOIN tenants t ON t.id=u.tenant_id WHERE u.id=$1 AND u.tenant_id=$2",
    [c.userId, c.tenantId],
  );
  const u = r.rows[0];
  if (!u || !u.is_active || u.status !== "active" || (c.tv ?? 0) !== u.token_version) return null;
  return { userId: c.userId, tenantId: c.tenantId, role: u.role, name: u.name, tv: u.token_version };
}

/** A two-minute ticket to open the live order stream, so the login itself never goes in a URL. */
export async function signStreamTicket(c: StaffClaims, secret: string): Promise<string> {
  return new SignJWT({ tid: c.tenantId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(c.userId)
    .setIssuer(ISSUER)
    .setAudience("stream")
    .setIssuedAt()
    .setExpirationTime("2m")
    .sign(key(secret));
}

export async function verifyStreamTicket(ticket: string, secret: string): Promise<{ userId: string; tenantId: string }> {
  const { payload } = await jwtVerify(ticket, key(secret), { issuer: ISSUER, audience: "stream", algorithms: ["HS256"] });
  return { userId: String(payload.sub), tenantId: String(payload.tid) };
}

export function bearer(req: FastifyRequest): string | undefined {
  const h = req.headers.authorization;
  if (h?.startsWith("Bearer ")) return h.slice(7);
  return undefined;
}

/** Route guard: signed-in staff with one of these roles (owner always passes). */
export function requireStaff(secret: string, roles?: Role[]) {
  return async (req: FastifyRequest, _reply: FastifyReply) => {
    const token = bearer(req);
    if (!token) throw unauthorized();
    let claims: StaffClaims;
    try {
      claims = await verifyStaffToken(token, secret);
    } catch {
      throw unauthorized("Your session has expired. Please sign in again.");
    }
    const staff = await currentStaff(req.server.authDb, claims);
    if (!staff) throw unauthorized("Your session has ended. Please sign in again.");
    if (roles && staff.role !== "owner" && !roles.includes(staff.role)) throw forbidden();
    req.staff = staff;
  };
}
