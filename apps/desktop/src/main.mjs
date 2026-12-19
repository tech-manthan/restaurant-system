// Parosa desktop: the staff app (POS, kitchen screen, back office) in its own window,
// with direct printing to thermal printers on the restaurant's network.
import { app, BrowserWindow, ipcMain, Menu, net, protocol, session, shell } from "electron";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkPrint, contentType, csp, isExternalAllowed, resolveAsset, sendRaw } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(here, "..", "web");
const ORIGIN = "app://parosa";

protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

// only one copy at a time, so two windows never fight over the printer
if (!app.requestSingleInstanceLock()) app.quit();

const WEB_PREFS = { preload: path.join(here, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false, devTools: !app.isPackaged };

function createWindow(kiosk = false) {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: "Parosa",
    kiosk,
    backgroundColor: "#0F766E",
    icon: path.join(here, "..", "build", "icon.png"),
    webPreferences: WEB_PREFS,
  });
  win.loadURL(`${ORIGIN}/${kiosk ? "kitchen" : "app"}`);
  // the app stays on its own pages; https links open in the browser, anything else is dropped
  const guard = (e, url) => {
    if (url.startsWith(`${ORIGIN}/`)) return;
    e.preventDefault();
    if (isExternalAllowed(url)) void shell.openExternal(url);
  };
  win.webContents.on("will-navigate", guard);
  win.webContents.on("will-redirect", guard);
  win.webContents.on("will-frame-navigate", (e) => {
    if (!e.isMainFrame && !e.url.startsWith(`${ORIGIN}/`)) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    // a new window of the app gets exactly the same locked-down settings
    if (url.startsWith(`${ORIGIN}/`)) return { action: "allow", overrideBrowserWindowOptions: { webPreferences: WEB_PREFS } };
    if (isExternalAllowed(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  return win;
}

app.whenReady().then(() => {
  protocol.handle("app", async (req) => {
    const u = new URL(req.url);
    if (u.host !== "parosa") return new Response("Not found", { status: 404 });
    const file = resolveAsset(WEB, u.pathname, existsSync);
    const res = await net.fetch(pathToFileURL(file).toString());
    const headers = { "content-type": contentType(file), "x-content-type-options": "nosniff" };
    if (file.endsWith(".html")) headers["content-security-policy"] = csp();
    return new Response(res.body, { status: res.status, headers });
  });
  // no camera, microphone, location or notifications for the staff app
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  // and no attaching webviews, whatever a page tries
  app.on("web-contents-created", (_e, wc) => wc.on("will-attach-webview", (ev) => ev.preventDefault()));

  ipcMain.handle("parosa:print", async (e, { host, port, base64 }) => {
    if (!e.senderFrame?.url.startsWith(`${ORIGIN}/`)) throw new Error("Not allowed");
    await sendRaw(host, port, checkPrint(host, port, base64));
  });
  ipcMain.handle("parosa:version", () => app.getVersion());

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: "appMenu", visible: process.platform === "darwin" },
    {
      label: "Parosa",
      submenu: [
        { label: "Kitchen screen, full screen", accelerator: "CmdOrCtrl+K", click: () => createWindow(true) },
        { label: "New window", accelerator: "CmdOrCtrl+N", click: () => createWindow(false) },
        { type: "separator" },
        { role: "reload" },
        { role: "togglefullscreen" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { role: "editMenu" },
  ]));
  const first = createWindow(process.argv.includes("--kitchen"));
  // PAROSA_SMOKE=<file.png>: load, save a picture of the window and quit (used to check a build)
  // never in a packaged app: that would let anyone who can set an environment variable run code in it
  if (!app.isPackaged && process.env.PAROSA_SMOKE) {
    first.webContents.once("did-finish-load", () => setTimeout(async () => {
      const { writeFileSync } = await import("node:fs");
      if (process.env.PAROSA_SMOKE_EVAL) {
        console.log(`smoke eval: ${JSON.stringify(await first.webContents.executeJavaScript(process.env.PAROSA_SMOKE_EVAL))}`);
        await new Promise((r) => setTimeout(r, 2500));
      }
      writeFileSync(process.env.PAROSA_SMOKE, (await first.webContents.capturePage()).toPNG());
      console.log(`smoke: ${first.webContents.getURL()} ${await first.webContents.executeJavaScript("document.querySelector('h1')?.textContent ?? ''")} desktop=${await first.webContents.executeJavaScript("typeof window.parosaDesktop?.printRaw")}`);
      app.quit();
    }, 2500));
  }
  app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on("second-instance", () => {
  const w = BrowserWindow.getAllWindows()[0];
  if (w) {
    if (w.isMinimized()) w.restore();
    w.focus();
  }
});
app.on("window-all-closed", () => process.platform !== "darwin" && app.quit());
