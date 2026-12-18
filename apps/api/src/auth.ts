import { SignJWT, jwtVerify } from "jose";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Role } from "@parosa/shared";
import { forbidden, unauthorized } from "./errors";

export interface StaffClaims {
  userId: string;
  tenantId: string;
  role: Role;
  name: string;
}

declare module "fastify" {
  interface FastifyRequest {
    staff?: StaffClaims;
  }
}

const ISSUER = "restaurant-system";

function key(secret: string): Uint8Array {
  return new TextEncoder().encode("rs-jwt:" + secret);
}

export async function signStaffToken(c: StaffClaims, secret: string, ttl = "12h"): Promise<string> {
  return new SignJWT({ tid: c.tenantId, role: c.role, name: c.name })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(c.userId)
    .setIssuer(ISSUER)
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(key(secret));
}

export async function verifyStaffToken(token: string, secret: string): Promise<StaffClaims> {
  const { payload } = await jwtVerify(token, key(secret), { issuer: ISSUER, algorithms: ["HS256"] });
  return { userId: String(payload.sub), tenantId: String(payload.tid), role: payload.role as Role, name: String(payload.name ?? "") };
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
    if (roles && claims.role !== "owner" && !roles.includes(claims.role)) throw forbidden();
    req.staff = claims;
  };
}
