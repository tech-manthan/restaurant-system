import { useEffect } from "react";
import { CALL_LABEL, type CallKind } from "@parosa/shared";
import { onStaffLive, type LiveEvent } from "../lib/live";
import { toast } from "../lib/toast";
import { useSession } from "../session";

const PLATFORM: Record<string, string> = { swiggy: "Swiggy", zomato: "Zomato" };

function where(e: LiveEvent): string | undefined {
  if (e.source === "delivery") return `${PLATFORM[e.detail ?? ""] ?? "Delivery"} order`;
  if (e.tableLabel) return `Table ${e.tableLabel}`;
  return e.source === "qr" ? "QR order" : undefined;
}

/** The pop-up for one live event on a staff screen, or nothing. Kept apart so it can be tested. */
export function liveToast(e: LiveEvent, screen: "staff" | "kitchen", can: { manager: boolean; reservations: boolean; inventory: boolean }) {
  const n = e.number != null ? `#${e.number}` : "";
  if (screen === "kitchen") {
    // the kitchen hears about every order it has to cook, the till's own included
    if ((e.type === "order.created" || e.type === "order.paid") && e.kitchenVisible && e.status === "placed") {
      toast.info(`New order ${n}`, { detail: where(e), sound: true });
    } else if (e.type === "order.updated" && e.status === "cancelled") {
      toast.warning(`Order ${n} was cancelled`, { detail: where(e), sound: true });
    }
    return;
  }
  switch (e.type) {
    case "order.created":
      // orders typed in at the till need no alert; guests' and delivery orders do
      if (e.source !== "pos") toast.info(`New order ${n}`, { detail: where(e), sound: true });
      break;
    case "order.updated":
      if (e.status === "ready") toast.success(`Order ${n} is ready to serve`, { detail: where(e), sound: true });
      else if (e.status === "cancelled") toast.warning(`Order ${n} was cancelled`, { detail: where(e) });
      break;
    case "order.paid":
      toast.success(`Order ${n} is paid`, { detail: where(e) });
      break;
    case "waiter.called":
      toast.warning(`Table ${e.tableLabel ?? ""} is calling`, { detail: CALL_LABEL[e.callKind as CallKind] ?? "Needs a waiter", sound: true });
      break;
    case "reservation.requested":
      if (can.reservations) toast.info("New table booking request", { detail: e.detail });
      break;
    case "reservation.cancelled":
      if (can.reservations) toast.warning("A guest cancelled their booking", { detail: e.detail });
      break;
    case "stock.low":
      if (can.inventory && can.manager) toast.warning(`Running low: ${e.detail ?? "a stock item"}`, { detail: "Order more from the Inventory page." });
      break;
  }
}

/** Pops up live alerts on staff screens. Mounted once per screen. */
export function LiveToasts({ screen = "staff" }: { screen?: "staff" | "kitchen" }) {
  const { has, can } = useSession();
  const reservations = has("reservations");
  const inventory = has("inventory");
  const manager = can("manager");
  useEffect(() => onStaffLive((e) => liveToast(e, screen, { manager, reservations, inventory })), [screen, manager, reservations, inventory]);
  return null;
}
