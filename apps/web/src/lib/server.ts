/**
 * Which build this is, and which Parosa server it talks to. The website talks to the server
 * it came from. The phone and desktop apps carry the web app inside them, so they call a
 * server by its full address: the Parosa cloud by default, or a restaurant's own server.
 */
export type Flavor = "web" | "guest" | "staff" | "desktop";

export const FLAVOR = ((import.meta.env.VITE_APP_FLAVOR as string | undefined) ?? "web") as Flavor;
export const isApp = FLAVOR !== "web";

/** The server the app ships pointed at, for example https://app.parosa.in. */
export const DEFAULT_SERVER = ((import.meta.env.VITE_API_BASE as string | undefined) ?? "").replace(/\/$/, "");

const KEY = "parosa.server";

const PRIVATE_HOST = /^(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/;

/**
 * A server address someone typed or scanned, cleaned to its origin. https only, except a
 * server on the restaurant's own network, which staff apps may reach over plain http.
 */
export function normaliseServer(input: string, opts: { allowLocalHttp?: boolean } = {}): string | null {
  let u: URL;
  try {
    u = new URL(/^[a-z]+:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`);
  } catch {
    return null;
  }
  if (u.username || u.password) return null;
  if (u.protocol === "https:") return u.origin;
  if (u.protocol === "http:" && opts.allowLocalHttp && PRIVATE_HOST.test(u.hostname)) return u.origin;
  return null;
}

export function serverBase(): string {
  if (!isApp) return "";
  return localStorage.getItem(KEY) || DEFAULT_SERVER;
}

export function setServerBase(origin: string | null) {
  if (!origin || origin === DEFAULT_SERVER) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, origin);
}

export function apiUrl(path: string): string {
  return serverBase() + path;
}

/** A guest link or QR code, read into a server and a page in the app. */
export function readGuestLink(raw: string): { server: string; path: string } | null {
  const server = normaliseServer(raw);
  if (!server) return null;
  const u = new URL(/^[a-z]+:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  const m = /^\/(r\/[a-z0-9-]{3,40}(?:\/t\/[A-Za-z0-9_-]{8,64}|\/book)?|s\/[a-z0-9-]{3,40}|o\/[A-Za-z0-9_-]{8,64})\/?$/.exec(u.pathname);
  if (!m) return null;
  return { server, path: `/${m[1]}` };
}
