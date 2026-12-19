import { useState } from "react";
import { Link } from "react-router-dom";
import { nextStatuses, type OrderStatus } from "@parosa/shared";
import { api } from "../lib/api";
import { clock, inr, orderWhere, STATUS_LABEL } from "../lib/format";
import type { Order } from "../lib/types";
import { useSession } from "../session";
import { Modal, PayBadge, StatusBadge, Veg } from "../components/ui";
import { MoveTable, SplitBill } from "./SplitBill";
import { Discounts, PrintButtons, WhatsAppBill } from "./OrderExtras";
import { autoPrint } from "../lib/printing";

const NEXT_LABEL: Partial<Record<OrderStatus, string>> = {
  accepted: "Accept",
  preparing: "Start preparing",
  ready: "Mark ready",
  served: "Mark served",
  completed: "Complete",
  cancelled: "Cancel order",
};

export function OrderDetail({ order, onClose, onChanged }: { order: Order; onClose: () => void; onChanged: (o: Order) => void }) {
  const { has, can, me } = useSession();
  const taxIncluded = me?.tenant.settings.tax.pricesIncludeTax ?? false;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run<T>(fn: () => Promise<T>) {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const move = (status: OrderStatus) =>
    run(async () => {
      if (status === "cancelled" && !confirm(`Cancel order #${order.number}?`)) return;
      onChanged(await api<Order>(`/api/orders/${order.id}/status`, { body: { status }, ok: `Order #${order.number} updated` }));
    });

  const pay = (method: "cash" | "card" | "upi") =>
    run(async () => {
      const r = await api<{ order: Order }>(`/api/orders/${order.id}/payments`, { body: { method }, ok: "Payment recorded" });
      onChanged(r.order);
      if (has("hardware") && r.order.payment_status === "paid") {
        const problems = await autoPrint(me?.tenant.settings.hardware.printers ?? [], "receipt", order.id);
        if (problems.length) setError(`Paid. The bill didn't print: ${problems.join("; ")}`);
      }
    });

  const invoice = () =>
    run(async () => {
      const inv = await api<{ id: string }>(`/api/orders/${order.id}/invoice`, { method: "POST", body: {}, ok: "Invoice made" });
      window.open(`/app/invoices/${inv.id}`, "_blank");
    });

  const steps = nextStatuses(order.status).filter((s) => s !== "completed" || order.payment_status === "paid");

  return (
    <Modal title={`Order #${order.number}`} onClose={onClose}>
      <div className="stack">
        <div className="row">
          <StatusBadge status={order.status} />
          <PayBadge status={order.payment_status} />
          <span className="muted small">
            {orderWhere(order)} · {order.source === "qr" ? "QR order" : order.source === "delivery" ? "Delivery" : "POS"} · {clock(order.created_at)}
          </span>
        </div>
        {order.offline_meta && (
          <div className={`notice small ${order.offline_meta.mismatch ? "warn" : ""}`}>
            Billed offline as bill {order.offline_meta.localNumber}
            {order.offline_meta.mismatch && `. The till charged ${inr(order.offline_meta.clientTotalPaise)}, but today's menu makes it ${inr(order.total_paise)}. Check the difference with the cashier.`}
          </div>
        )}
        {order.source === "delivery" && (order.delivery_meta?.unmapped?.length ?? 0) > 0 && (
          <div className="notice warn small">Not matched to your menu: {order.delivery_meta!.unmapped!.join(", ")}. Map them in Delivery.</div>
        )}
        {order.source === "delivery" && order.delivery_meta?.cancelReason && <div className="notice small">Cancelled by the platform: {order.delivery_meta.cancelReason}</div>}
        {(order.customer_name || order.customer_phone) && (
          <div className="small">
            {order.customer_name} {order.customer_phone && <span className="muted">{order.customer_phone}</span>}
          </div>
        )}
        <table className="data">
          <tbody>
            {order.items.map((i) => (
              <tr key={i.id}>
                <td>
                  <Veg veg={i.is_veg} /> {i.qty} × {i.name}
                  {i.addons.length > 0 && <div className="small muted">+ {i.addons.map((a) => a.name).join(", ")}</div>}
                  {i.notes && <div className="small muted">“{i.notes}”</div>}
                </td>
                <td className="right num">{inr(i.unit_price_paise * i.qty)}</td>
              </tr>
            ))}
            {(order.discount_paise ?? 0) > 0 && (
              <tr>
                <td className="muted">Discount</td>
                <td className="right num">−{inr(order.discount_paise ?? 0)}</td>
              </tr>
            )}
            <tr>
              <td className="muted">{taxIncluded ? "Tax (included)" : "Tax"}</td>
              <td className="right num">{inr(order.tax_paise)}</td>
            </tr>
            {order.round_off_paise !== 0 && (
              <tr>
                <td className="muted">Round off</td>
                <td className="right num">{inr(order.round_off_paise)}</td>
              </tr>
            )}
            <tr>
              <td><b>Total</b></td>
              <td className="right num"><b>{inr(order.total_paise)}</b></td>
            </tr>
          </tbody>
        </table>
        {order.notes && <div className="notice">Note: {order.notes}</div>}
        {error && <div className="error" role="alert">{error}</div>}

        {has("tables_waiter") && order.order_type === "dine_in" && !["completed", "cancelled"].includes(order.status) && can("manager", "cashier", "waiter") && (
          <MoveTable order={order} onMoved={async () => onChanged(await api<Order>(`/api/orders/${order.id}`))} />
        )}

        {can("manager", "cashier", "waiter") && <Discounts order={order} onChanged={onChanged} />}

        {has("split_bills") && order.payment_status !== "paid" && order.status !== "cancelled" && can("manager", "cashier", "waiter") && (
          <SplitBill order={order} onPaid={async () => onChanged(await api<Order>(`/api/orders/${order.id}`))} />
        )}

        {order.payment_status !== "paid" && order.status !== "cancelled" && can("manager", "cashier") && (
          <div className="stack" style={{ gap: 6 }}>
            <span className="label">Take payment of the whole bill, {inr(order.total_paise)}</span>
            <div className="row">
              <button className="btn" disabled={busy} onClick={() => pay("cash")}>Cash</button>
              <button className="btn" disabled={busy} onClick={() => pay("upi")}>UPI</button>
              <button className="btn" disabled={busy} onClick={() => pay("card")}>Card</button>
            </div>
          </div>
        )}

        {has("hardware") && order.status !== "cancelled" && <PrintButtons order={order} />}
        {has("whatsapp_bills") && order.status !== "cancelled" && can("manager", "cashier", "waiter") && <WhatsAppBill order={order} />}

        <div className="row">
          {steps.map((s) => (
            <button key={s} className={`btn ${s === "cancelled" ? "danger" : "primary"}`} disabled={busy} onClick={() => move(s)}>
              {NEXT_LABEL[s] ?? STATUS_LABEL[s]}
            </button>
          ))}
          {has("invoices") && order.payment_status === "paid" && can("manager", "cashier") &&
            (order.invoice_id ? (
              <Link className="btn" to={`/app/invoices/${order.invoice_id}`} target="_blank">View invoice</Link>
            ) : (
              <button className="btn" disabled={busy} onClick={invoice}>Make invoice</button>
            ))}
        </div>
      </div>
    </Modal>
  );
}
