import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
const main = readFileSync(new URL("../src/main.mjs", import.meta.url), "utf8");

test("the packaged app can't be turned into a Node runner or debugged from outside", () => {
  assert.deepEqual(
    { ...pkg.build.electronFuses },
    {
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableCookieEncryption: true,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
      grantFileProtocolExtraPrivileges: false,
    },
  );
});

test("every window, new ones included, is sandboxed with no Node and no dev tools when packaged", () => {
  assert.match(main, /contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false/);
  assert.match(main, /devTools: !app\.isPackaged/);
  assert.match(main, /overrideBrowserWindowOptions: \{ webPreferences: WEB_PREFS \}/);
  assert.doesNotMatch(main, /webPreferences: \{/);
});

test("the app can't be steered away from its own pages", () => {
  for (const ev of ["will-navigate", "will-redirect", "will-frame-navigate", "will-attach-webview"]) assert.ok(main.includes(`"${ev}"`), ev);
  assert.match(main, /setPermissionCheckHandler\(\(\) => false\)/);
});

test("the build check can't run code in a packaged app", () => {
  assert.match(main, /!app\.isPackaged && process\.env\.PAROSA_SMOKE/);
});
