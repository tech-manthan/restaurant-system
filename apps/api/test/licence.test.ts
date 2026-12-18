import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkLicence, generateLicenceKeyPair, issueLicence } from "../src/licence";
import { decryptSecret, encryptSecret } from "../src/security";
import { auth, setup, signup, type TestEnv } from "./helpers";

const kp = generateLicenceKeyPair();

describe("licence keys", () => {
  it("accepts a key we signed and rejects tampering or expiry", () => {
    const key = issueLicence({ licensee: "Spice Route", maxTenants: 2, issuedAt: new Date().toISOString() }, kp.privateKey);
    expect(checkLicence(key, kp.publicKey).valid).toBe(true);
    const [body, sig] = key.split(".");
    const forged = Buffer.from(JSON.stringify({ licensee: "x", maxTenants: 999, issuedAt: "" })).toString("base64url");
    expect(checkLicence(`${forged}.${sig}`, kp.publicKey).valid).toBe(false);
    expect(checkLicence(`${body}.${sig}`, generateLicenceKeyPair().publicKey).valid).toBe(false);
    const old = issueLicence({ licensee: "x", maxTenants: 1, expiresAt: "2020-01-01", issuedAt: "2019-01-01" }, kp.privateKey);
    expect(checkLicence(old, kp.publicKey)).toMatchObject({ valid: false, reason: "Licence has expired" });
    expect(checkLicence(undefined, kp.publicKey).valid).toBe(false);
  });
});

describe("secret encryption", () => {
  it("round-trips and fails with the wrong key", () => {
    const blob = encryptSecret("rzp-secret", "app-secret-123456");
    expect(decryptSecret(blob, "app-secret-123456")).toBe("rzp-secret");
    expect(() => decryptSecret(blob, "other-secret-123456")).toThrow();
  });
});

describe("self-hosted without a licence", () => {
  let env: TestEnv;
  beforeAll(async () => { env = await setup({ DEPLOY_MODE: "selfhost" }, { licence: { valid: false, reason: "No licence key set" } }); });
  afterAll(async () => { await env.close(); });

  it("runs the core modules only and allows one restaurant", async () => {
    const { token } = await signup(env.app, "solo-dhaba", "o@solo.dhaba");
    const me = (await env.app.inject({ url: "/api/auth/me", headers: auth(token) })).json();
    expect(me.tenant.modules.sort()).toEqual(["kds", "pos", "qr_ordering"]);
    const second = await env.app.inject({ method: "POST", url: "/api/auth/signup", payload: { restaurantName: "Two", slug: "two-dhaba", ownerName: "B", email: "b@two.example", password: "password123" } });
    expect(second.statusCode).toBe(403);
    const meta = (await env.app.inject({ url: "/api/meta" })).json();
    expect(meta.licence.valid).toBe(false);
    const turnOn = await env.app.inject({ method: "PATCH", url: "/api/tenant/modules", headers: auth(token), payload: { invoices: true } });
    expect(turnOn.statusCode).toBe(403);
  });
});

import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { licencePublicKey } from "../src/licence";

describe("baked licence key", () => {
  it("ignores a public key swapped in through the environment once one is baked in", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lic-"));
    const file = path.join(dir, "licence-public-key.txt");
    expect(licencePublicKey("FROM-ENV", file)).toBe("FROM-ENV");
    writeFileSync(file, "BAKED-KEY\n");
    expect(licencePublicKey("ATTACKER-KEY", file)).toBe("BAKED-KEY");
  });
});
