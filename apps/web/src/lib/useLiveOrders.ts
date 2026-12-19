import { useEffect, useRef } from "react";
import { onStaffLive, type LiveEvent } from "./live";

/**
 * Calls onChange (debounced) whenever something changes for this restaurant: an order, a
 * call from a table, a booking. All screens in a tab share one live connection.
 */
export function useOrderEvents(onChange: (e?: LiveEvent) => void) {
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onStaffLive((e) => {
      clearTimeout(timer);
      timer = setTimeout(() => cb.current(e), 250);
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  }, []);
}
