import { useEffect, useRef } from "react";
import { getToken, subscribe } from "./api";

/** Calls onChange (debounced) whenever an order event arrives for this restaurant. */
export function useOrderEvents(onChange: () => void) {
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => {
    const token = getToken();
    if (!token) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = subscribe(`/api/stream?access_token=${encodeURIComponent(token)}`, () => {
      clearTimeout(timer);
      timer = setTimeout(() => cb.current(), 250);
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  }, []);
}
