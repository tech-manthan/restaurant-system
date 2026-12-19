import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const cfg = JSON.parse(readFileSync(new URL("../capacitor.config.json", import.meta.url)));
const flavor = cfg.appId.endsWith(".guest") ? "guest" : "staff";

test("app points at the web app built for it", () => {
  assert.equal(cfg.webDir, `../web/dist-${flavor}`);
  assert.equal(cfg.server.androidScheme, "https");
  // only the staff app may reach a restaurant's own server over plain http on its network
  assert.equal(cfg.server.cleartext, flavor === "staff");
});

test("native projects exist with the Parosa name", () => {
  assert.ok(existsSync(new URL("../android/app/src/main/AndroidManifest.xml", import.meta.url)));
  const strings = readFileSync(new URL("../android/app/src/main/res/values/strings.xml", import.meta.url), "utf8");
  assert.match(strings, new RegExp(`<string name="app_name">${cfg.appName}</string>`));
  assert.ok(existsSync(new URL("../ios/App/App/Info.plist", import.meta.url)));
});

test("the guest app asks for the camera, and only for that", () => {
  const manifest = readFileSync(new URL("../android/app/src/main/AndroidManifest.xml", import.meta.url), "utf8");
  const perms = [...manifest.matchAll(/uses-permission android:name="([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(perms, flavor === "guest" ? ["android.permission.CAMERA", "android.permission.INTERNET"] : ["android.permission.INTERNET"]);
});

test("logins on the phone stay on the phone", () => {
  const manifest = readFileSync(new URL("../android/app/src/main/AndroidManifest.xml", import.meta.url), "utf8");
  // a backup would carry the staff login to another device
  assert.match(manifest, /android:allowBackup="false"/);
  assert.equal(cfg.android.webContentsDebuggingEnabled, false);
  assert.equal(cfg.ios.webContentsDebuggingEnabled, false);
});
