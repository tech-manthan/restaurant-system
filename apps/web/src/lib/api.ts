import { apiUrl } from "./server";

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

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const token = getToken();
  if (opts.auth !== false && token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(apiUrl(path), { method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"), headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    if (res.status === 401 && opts.auth !== false && token) {
      setToken(null);
      if (!location.pathname.startsWith("/login")) location.assign("/login");
    }
    throw new ApiError(res.status, data?.message ?? `Request failed (${res.status})`, data?.error);
  }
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
