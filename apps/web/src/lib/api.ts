import { apiUrl } from "./server";
import { flash, toast } from "./toast";

const TOKEN_KEY = "rs.token";

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}
export function setToken(t: string | null) {
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

export interface ApiOptions {
  method?: string;
  body?: unknown;
  auth?: boolean;
  /** A toast to show when it works. Changes (PATCH, PUT, DELETE) say "Saved" or "Removed" unless this is false. */
  ok?: string | false;
  /** No toast on failure: the screen shows the problem itself, or handles it (like the offline till). */
  quiet?: boolean;
}

export async function api<T = unknown>(path: string, opts: ApiOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const token = getToken();
  if (opts.auth !== false && token) headers.authorization = `Bearer ${token}`;
  const method = opts.method ?? (opts.body !== undefined ? "POST" : "GET");
  const changes = method !== "GET";
  let res: Response;
  try {
    res = await fetch(apiUrl(path), { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  } catch (e) {
    if (changes && !opts.quiet) toast.error("Can't reach Parosa right now", { detail: "Check the internet connection and try again." });
    throw e;
  }
  const text = await res.text();
  let data: { message?: string; error?: string } | null = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const message = data?.message ?? `Request failed (${res.status})`;
    if (res.status === 401 && opts.auth !== false && token) {
      setToken(null);
      if (!location.pathname.startsWith("/login")) {
        flash("warning", "Your session has ended. Please sign in again.");
        location.assign("/login");
      } else toast.warning("Your session has ended. Please sign in again.");
    } else if (changes && !opts.quiet) {
      toast[res.status >= 500 ? "error" : "warning"](message);
    }
    throw new ApiError(res.status, message, data?.error);
  }
  if (opts.ok) toast.success(opts.ok);
  else if (opts.ok !== false && (method === "PATCH" || method === "PUT")) toast.success("Saved");
  else if (opts.ok !== false && method === "DELETE") toast.success("Removed");
  return data as T;
}

/** Subscribe to Server-Sent Events; returns an unsubscribe function. Reconnects automatically. */
export function subscribe(url: string, onEvent: (data: unknown) => void, onReady?: () => void): () => void {
  const es = new EventSource(apiUrl(url));
  es.addEventListener("order", (e) => {
    try {
      onEvent(JSON.parse((e as MessageEvent).data));
    } catch {
      /* ignore */
    }
  });
  if (onReady) es.addEventListener("ready", onReady);
  return () => es.close();
}
