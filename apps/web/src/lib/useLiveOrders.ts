import { useEffect, useRef } from "react";
import { api, getToken } from "./api";
import { apiUrl } from "./server";

/**
 * Calls onChange (debounced) whenever an order event arrives for this restaurant. The login
 * never goes in the stream's address: the app swaps it for a two-minute ticket first, and
 * gets a fresh ticket whenever the stream has to reconnect.
 */
export function useOrderEvents(onChange: () => void) {
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => {
    if (!getToken()) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let es: EventSource | null = null;
    let stopped = false;
    const open = async () => {
      try {
        const { ticket } = await api<{ ticket: string }>("/api/stream/ticket", { method: "POST", body: {} });
        if (stopped) return;
        es = new EventSource(apiUrl(`/api/stream?ticket=${encodeURIComponent(ticket)}`));
        es.addEventListener("order", () => {
          clearTimeout(timer);
          timer = setTimeout(() => cb.current(), 250);
        });
        es.onerror = () => {
          es?.close();
          if (!stopped) retry = setTimeout(() => void open(), 3000);
        };
      } catch {
        if (!stopped) retry = setTimeout(() => void open(), 10_000);
      }
    };
    void open();
    return () => {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(retry);
      es?.close();
    };
  }, []);
}
