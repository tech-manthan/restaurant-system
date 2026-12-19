/**
 * Licence tooling for whoever sells self-host licences.
 *   pnpm issue-licence keygen
 *   LICENCE_PRIVATE_KEY=... pnpm issue-licence issue "Spice Route Pvt Ltd" 1 2027-12-31 [--servers 2] [--offline]
 *   DATABASE_URL=<licence server db> pnpm issue-licence revoke <licence id> "reason"
 *
 * Licences check in with the licence server by default. --offline makes one that never
 * checks in, for a restaurant with no internet; it can't be withdrawn or limited to one server.
 */
import { randomBytes } from "node:crypto";
import pg from "pg";
import { generateLicenceKeyPair, issueLicence, LEASE_DAYS } from "./licence";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const positional = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1] === "--servers"));
const [cmd, a1, a2, a3] = positional;

if (cmd === "keygen") {
  const kp = generateLicenceKeyPair();
  console.log("LICENSE_PUBLIC_KEY (bake into self-host images, see the README):\n" + kp.publicKey);
  console.log("\nLICENCE_PRIVATE_KEY (keep secret, never commit; also LICENSING_PRIVATE_KEY on the licence server):\n" + kp.privateKey);
} else if (cmd === "issue" && a1) {
  const pk = process.env.LICENCE_PRIVATE_KEY;
  if (!pk) throw new Error("Set LICENCE_PRIVATE_KEY");
  const offline = flag("--offline");
  const id = offline ? undefined : `lic_${randomBytes(8).toString("hex")}`;
  const key = issueLicence(
    {
      id,
      online: offline ? undefined : true,
      maxInstances: offline ? undefined : Number(option("--servers") ?? 1),
      licensee: a1,
      maxTenants: Number(a2 ?? 1),
      expiresAt: a3 || undefined,
      issuedAt: new Date().toISOString(),
    },
    pk,
  );
  if (id) console.log(`Licence id: ${id}`);
  console.log(key);
} else if (cmd === "revoke" && a1) {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  await db.query("INSERT INTO licence_revocations (licence_id, reason) VALUES ($1,$2) ON CONFLICT (licence_id) DO UPDATE SET reason=EXCLUDED.reason", [a1, a2 ?? ""]);
  await db.end();
  console.log(`Withdrawn: ${a1}. Its install stops at its next check-in, or within ${LEASE_DAYS} days if it stays offline.`);
} else {
  console.log('Usage: keygen | issue "<licensee>" <maxTenants> [expiresAt] [--servers N] [--offline] | revoke <licence id> [reason]');
}
