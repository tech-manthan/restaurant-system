// Pieces of the desktop app that don't need Electron, so they can be tested on their own.
import { Socket } from "node:net";
import path from "node:path";

const PRIVATE_V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Private network address (10/8, 172.16/12, 192.168/16), the same rule the server uses. */
export function isPrivateIPv4(host) {
  const m = PRIVATE_V4.exec(String(host));
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((x) => x > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export const MAX_PRINT_BYTES = 256 * 1024;

/** Check a print request from the web app before any connection is opened. */
export function checkPrint(host, port, base64) {
  if (!isPrivateIPv4(host)) throw new Error("Only printers on your local network");
  if (!Number.isInteger(port) || port < 9100 || port > 9109) throw new Error("Printers listen on ports 9100 to 9109");
  if (typeof base64 !== "string" || base64.length > (MAX_PRINT_BYTES * 4) / 3 + 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new Error("That isn't a print job");
  return Buffer.from(base64, "base64");
}

/** Send raw ESC/POS bytes to a network printer. */
export function sendRaw(host, port, data, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const s = new Socket();
    const fail = (e) => {
      s.destroy();
      reject(e);
    };
    s.setTimeout(timeoutMs, () => fail(new Error("The printer didn't answer")));
    s.once("error", () => fail(new Error("Couldn't reach the printer")));
    s.connect(port, host, () => s.end(data, () => resolve()));
  });
}

/**
 * Which bundled file answers app://parosa/<path>. Paths can't climb out of the web folder,
 * and any page path falls back to index.html so the app's own routes work.
 */
export function resolveAsset(root, urlPath, exists) {
  let p;
  try {
    p = decodeURIComponent(urlPath.split("?")[0].split("#")[0]);
  } catch {
    return path.join(root, "index.html");
  }
  const file = path.normalize(path.join(root, p));
  if (!file.startsWith(path.normalize(root + path.sep))) return path.join(root, "index.html");
  if (p !== "/" && exists(file)) return file;
  return path.join(root, "index.html");
}

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png",
  ".ico": "image/x-icon", ".json": "application/json", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2",
};
export const contentType = (file) => TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";

/** Links that leave the app open in the system browser, https only. */
export function isExternalAllowed(url) {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * The content security policy for the app's own pages: only its own scripts, and network
 * calls and live-order sockets to the Parosa server (https and wss, or plain http and ws for a server on the restaurant's network).
 */
export function csp() {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: data: blob:",
    "connect-src 'self' https: http: wss: ws:",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}
