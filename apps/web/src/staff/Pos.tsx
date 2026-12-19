import { useEffect, useMemo, useState } from "react";
import { toast } from "../lib/toast";
import { api } from "../lib/api";
import { addLine, estimate, itemCount, setQty, toOrderItems, unitPrice, type CartLine } from "../lib/cart";
import { inr } from "../lib/format";
import type { Category, DiningTable, MenuItem, Order } from "../lib/types";
import { useSession } from "../session";
import { autoPrint } from "../lib/printing";
import { isNetworkError, isOffline, loadBundle, queueBill, refreshBundle, type QueuedBill } from "../lib/offline";
import { AddonPicker } from "../components/AddonPicker";
import { Empty, Loading, Modal, Veg, useAsync } from "../components/ui";
import { OrderDetail } from "./OrderCard";

export function PosPage() {
  const { me, has, can } = useSession();
  const tenantId = me!.tenant.id;
  const offlineOn = has("offline_billing");
  const [fromCache, setFromCache] = useState(false);
  // with offline billing on, fall back to the menu kept on this device when there's no internet
  const cached = <T,>(fn: () => Promise<T>, pick: (b: NonNullable<ReturnType<typeof loadBundle>>) => T) => async () => {
    try {
      return await fn();
    } catch (e) {
      const b = offlineOn && isNetworkError(e) ? loadBundle(tenantId) : null;
      if (!b) throw e;
      setFromCache(true);
      return pick(b);
    }
  };
  const menu = useAsync(cached(() => api<{ categories: Category[]; items: MenuItem[] }>("/api/menu"), (b) => ({ categories: b.categories, items: b.items })), []);
  const tables = useAsync(cached(() => api<{ tables: DiningTable[] }>("/api/tables"), (b) => ({ tables: b.tables as DiningTable[] })), []);
  const [offlineAsk, setOfflineAsk] = useState(false);
  const [savedOffline, setSavedOffline] = useState<QueuedBill | null>(null);
  useEffect(() => {
    if (offlineOn) void refreshBundle(tenantId);
  }, [offlineOn, tenantId]);
  const [cat, setCat] = useState("all");
  const [search, setSearch] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [tableId, setTableId] = useState("");
  const [orderType, setOrderType] = useState<"dine_in" | "takeaway">("dine_in");
  const [customerName, setCustomerName] = useState("");
  const [notes, setNotes] = useState("");
  const [picking, setPicking] = useState<MenuItem | null>(null);
  const [placed, setPlaced] = useState<Order | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const tax = me!.tenant.settings.tax;
  const draft = () => ({
    items: toOrderItems(cart),
    orderType,
    tableId: orderType === "dine_in" && tableId ? tableId : undefined,
    customerName: customerName.trim() || undefined,
    notes: notes.trim() || undefined,
  });
  const clear = () => {
    setCart([]);
    setNotes("");
    setCustomerName("");
  };
  const bill = useMemo(() => estimate(cart, tax), [cart, tax]);

  if (!menu.data) return <Loading error={menu.error} />;
  const q = search.trim().toLowerCase();
  const items = menu.data.items.filter((i) => (cat === "all" || i.category_id === cat) && (!q || i.name.toLowerCase().includes(q)));

  function tap(i: MenuItem) {
    if (i.addons.length) setPicking(i);
    else setCart((c) => addLine(c, i));
  }

  async function place() {
    if (offlineOn && isOffline()) return setOfflineAsk(true);
    setBusy(true);
    setError(null);
    try {
      const o = await api<Order>("/api/orders", { body: draft(), quiet: true });
      clear();
      setPlaced(o);
      toast.success(`Order #${o.number} sent to the kitchen`);
      if (has("hardware")) {
        const problems = await autoPrint(me!.tenant.settings.hardware.printers, "kot", o.id);
        if (problems.length) setError(`Sent to the kitchen, but the ticket didn't print: ${problems.join("; ")}`);
      }
    } catch (e) {
      if (offlineOn && isNetworkError(e)) setOfflineAsk(true);
      else setError(isNetworkError(e) ? "No internet connection. The order wasn't sent." : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function saveOffline(paidBy: "cash" | "card" | "upi" | null, served: boolean) {
    const q = queueBill(tenantId, { ...draft(), paidBy, served, clientTotalPaise: bill.total });
    clear();
    setOfflineAsk(false);
    setSavedOffline(q);
    toast.info(`Saved offline as bill ${q.localNumber}`, { detail: "It will sync when the internet is back." });
  }

  return (
    <div className="pos">
      <div className="stack">
        {fromCache && <div className="notice warn small">No internet. You're billing from the menu saved on this device; bills sync when you're back online.</div>}
        <div className="row">
          <h1 className="grow">POS</h1>
          <input className="input" style={{ maxWidth: 260 }} placeholder="Search dishes" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search dishes" />
        </div>
        <div className="chips">
          <button className={`chip ${cat === "all" ? "on" : ""}`} onClick={() => setCat("all")}>All</button>
          {menu.data.categories.map((c) => (
            <button key={c.id} className={`chip ${cat === c.id ? "on" : ""}`} onClick={() => setCat(c.id)}>{c.name}</button>
          ))}
        </div>
        {items.length === 0 ? (
          <Empty>No dishes match.</Empty>
        ) : (
          <div className="pos-items">
            {items.map((i) => (
              <button key={i.id} className="pos-item" disabled={!i.is_available} onClick={() => tap(i)}>
                <span className="row" style={{ gap: 6 }}><Veg veg={i.is_veg} /><b>{i.name}</b></span>
                <span className="muted small">{i.is_available ? inr(i.price_paise) : "Sold out"}{i.addons.length > 0 && " · add-ons"}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="card pad stack ticket">
        <h2>New order</h2>
        <div className="tabs" style={{ marginBottom: 0 }}>
          <button className={orderType === "dine_in" ? "on" : ""} onClick={() => setOrderType("dine_in")}>Dine-in</button>
          <button className={orderType === "takeaway" ? "on" : ""} onClick={() => setOrderType("takeaway")}>Takeaway</button>
        </div>
        {orderType === "dine_in" && (
          <select className="input" value={tableId} onChange={(e) => setTableId(e.target.value)} aria-label="Table">
            <option value="">No table (counter)</option>
            {(tables.data?.tables ?? []).filter((t) => t.is_active).map((t) => <option key={t.id} value={t.id}>Table {t.label}</option>)}
          </select>
        )}
        <input className="input" placeholder="Customer name (optional)" value={customerName} onChange={(e) => setCustomerName(e.target.value)} maxLength={80} />
        {cart.length === 0 ? (
          <div className="muted small">Tap dishes to add them.</div>
        ) : (
          <div className="stack" style={{ gap: 8 }}>
            {cart.map((l) => (
              <div key={l.key} className="row between" style={{ alignItems: "flex-start" }}>
                <div className="grow">
                  <div>{l.item.name}</div>
                  {l.addonIds.length > 0 && <div className="small muted">+ {l.item.addons.filter((a) => l.addonIds.includes(a.id)).map((a) => a.name).join(", ")}</div>}
                  {l.notes && <div className="small muted">“{l.notes}”</div>}
                  <div className="small muted">{inr(unitPrice(l) * l.qty)}</div>
                </div>
                <div className="qty">
                  <button aria-label={`One less ${l.item.name}`} onClick={() => setCart((c) => setQty(c, l.key, l.qty - 1))}>−</button>
                  <span>{l.qty}</span>
                  <button aria-label={`One more ${l.item.name}`} onClick={() => setCart((c) => setQty(c, l.key, l.qty + 1))}>+</button>
                </div>
              </div>
            ))}
          </div>
        )}
        <textarea className="input" placeholder="Order note for the kitchen" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} />
        <div className="stack small" style={{ gap: 2 }}>
          <div className="row between"><span className="muted">Items</span><span>{itemCount(cart)}</span></div>
          <div className="row between"><span className="muted">Tax</span><span className="num">{inr(bill.tax)}</span></div>
          <div className="row between" style={{ fontSize: 18 }}><b>Total</b><b className="num">{inr(bill.total)}</b></div>
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="btn primary lg" disabled={!cart.length || busy} onClick={place}>{busy ? "Sending…" : "Send to kitchen"}</button>
        {cart.length > 0 && <button className="btn ghost sm" onClick={() => setCart([])}>Clear</button>}
      </div>

      {picking && (
        <AddonPicker
          item={picking}
          onClose={() => setPicking(null)}
          onAdd={(ids, qty, n) => {
            setCart((c) => addLine(c, picking, ids, qty, n));
            setPicking(null);
          }}
        />
      )}
      {offlineAsk && <OfflineSave total={bill.total} canTakePayment={can("manager", "cashier")} onSave={saveOffline} onClose={() => setOfflineAsk(false)} />}
      {savedOffline && (
        <Modal title={`Offline bill ${savedOffline.localNumber}`} onClose={() => setSavedOffline(null)}>
          <div className="stack">
            <p>Saved on this device for {inr(savedOffline.clientTotalPaise)}{savedOffline.paidBy ? `, paid by ${savedOffline.paidBy.toUpperCase()}` : ", not paid yet"}.</p>
            <p className="small muted">It goes to the kitchen screen and your reports as soon as the internet is back. Tell the kitchen about it now if they need to start cooking.</p>
            <button className="btn primary" onClick={() => setSavedOffline(null)}>Done</button>
          </div>
        </Modal>
      )}
      {placed && <OrderDetail order={placed} onClose={() => setPlaced(null)} onChanged={setPlaced} />}
    </div>
  );
}

function OfflineSave({ total, canTakePayment, onSave, onClose }: {
  total: number;
  canTakePayment: boolean;
  onSave: (paidBy: "cash" | "card" | "upi" | null, served: boolean) => void;
  onClose: () => void;
}) {
  const [served, setServed] = useState(false);
  return (
    <Modal title="No internet" onClose={onClose}>
      <div className="stack">
        <p>Save this {inr(total)} bill on this device? It syncs when the connection is back.</p>
        <label className="check"><input type="checkbox" checked={served} onChange={(e) => setServed(e.target.checked)} /> The food is already served</label>
        {canTakePayment && (
          <div className="row wrap">
            <button className="btn primary" onClick={() => onSave("cash", served)}>Paid by cash</button>
            <button className="btn" onClick={() => onSave("upi", served)}>Paid by UPI</button>
            <button className="btn" onClick={() => onSave("card", served)}>Paid by card</button>
          </div>
        )}
        <button className="btn" onClick={() => onSave(null, served)}>Save, not paid yet</button>
      </div>
    </Modal>
  );
}
