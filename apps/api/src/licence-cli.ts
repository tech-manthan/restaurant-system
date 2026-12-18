/**
 * Licence tooling for whoever sells self-host licences.
 *   pnpm issue-licence keygen
 *   LICENCE_PRIVATE_KEY=... pnpm issue-licence issue "Spice Route Pvt Ltd" 1 2027-12-31
 */
import { generateLicenceKeyPair, issueLicence } from "./licence";

const [cmd, licensee, maxTenants, expiresAt] = process.argv.slice(2);
if (cmd === "keygen") {
  const kp = generateLicenceKeyPair();
  console.log("LICENSE_PUBLIC_KEY (put in self-host .env):\n" + kp.publicKey);
  console.log("\nLICENCE_PRIVATE_KEY (keep secret, never commit):\n" + kp.privateKey);
} else if (cmd === "issue" && licensee) {
  const pk = process.env.LICENCE_PRIVATE_KEY;
  if (!pk) throw new Error("Set LICENCE_PRIVATE_KEY");
  console.log(
    issueLicence(
      { licensee, maxTenants: Number(maxTenants ?? 1), expiresAt: expiresAt || undefined, issuedAt: new Date().toISOString() },
      pk,
    ),
  );
} else {
  console.log('Usage: keygen | issue "<licensee>" <maxTenants> [expiresAt]');
}
