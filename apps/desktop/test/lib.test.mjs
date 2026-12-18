import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import path from "node:path";
import { checkPrint, csp, isExternalAllowed, isPrivateIPv4, resolveAsset, sendRaw } from "../src/lib.mjs";

test("prints only to printers on the local network", () => {
  assert.equal(isPrivateIPv4("192.168.1.20"), true);
  for (const bad of ["127.0.0.1", "169.254.169.254", "8.8.8.8", "printer.local", "192.168.1.300"]) assert.equal(isPrivateIPv4(bad), false);
  assert.throws(() => checkPrint("8.8.8.8", 9100, "AA=="), /local network/);
  assert.throws(() => checkPrint("192.168.1.20", 22, "AA=="), /9100/);
  assert.throws(() => checkPrint("192.168.1.20", 9100, "not base64!"), /print job/);
  assert.throws(() => checkPrint("192.168.1.20", 9100, "A".repeat(400_000)), /print job/);
  assert.deepEqual([...checkPrint("192.168.1.20", 9100, Buffer.from([0x1b, 0x40]).toString("base64"))], [0x1b, 0x40]);
});

test("sends the bytes and closes", async () => {
  const got = [];
  const srv = createServer((s) => s.on("data", (d) => got.push(...d)));
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  await sendRaw("127.0.0.1", srv.address().port, Buffer.from([1, 2, 3]));
  await new Promise((r) => setTimeout(r, 50));
  srv.close();
  assert.deepEqual(got, [1, 2, 3]);
  await assert.rejects(sendRaw("127.0.0.1", 1, Buffer.from([1])), /Couldn't reach/);
});

test("serves bundled files and never files outside them", () => {
  const root = path.join(path.sep, "opt", "parosa", "web");
  const has = (f) => f.endsWith("app.js") || f.endsWith("logo.svg");
  assert.equal(resolveAsset(root, "/assets/app.js", has), path.join(root, "assets", "app.js"));
  assert.equal(resolveAsset(root, "/app/pos", has), path.join(root, "index.html"));
  assert.equal(resolveAsset(root, "/../../etc/passwd", () => true), path.join(root, "index.html"));
  assert.equal(resolveAsset(root, "/%2e%2e/%2e%2e/etc/passwd", () => true), path.join(root, "index.html"));
  assert.equal(resolveAsset(root, "/%E0%A4%A", has), path.join(root, "index.html"));
});

test("opens only https links outside, and keeps scripts to its own", () => {
  assert.equal(isExternalAllowed("https://razorpay.com"), true);
  for (const bad of ["http://x.com", "file:///etc/passwd", "javascript:alert(1)", "smb://share"]) assert.equal(isExternalAllowed(bad), false);
  assert.match(csp(), /script-src 'self';/);
  assert.match(csp(), /object-src 'none'/);
});
