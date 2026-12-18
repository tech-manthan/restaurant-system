import { useMemo, useState } from "react";
import { api } from "../lib/api";
import { addLine, estimate, itemCount, setQty, toOrderItems, unitPrice, type CartLine } from "../lib/cart";
import { inr } from "../lib/format";
import type { Category, DiningTable, MenuItem, Order } from "../lib/types";
import { useSession } from "../session";
import { AddonPicker } from "../components/AddonPicker";
import { Empty, Loading, Veg, useAsync } from "../components/ui";
import { OrderDetail } from "./OrderCard";

export function PosPage() {
  const { me } = useSession();
  const menu = useAsync(() => api<{ categories: Category[]; items: MenuItem[] }>("/api/menu"), []);
  const tables = useAsync(() => api<{ tables: DiningTable[] }>("/api/tables"), []);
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
  const bill = useMemo(() => estimate(cart, tax), [cart, tax]);

  if (!menu.data) return <Loading error={menu.error} />;
  const q = search.trim().toLowerCase();
  const items = menu.data.items.filter((i) => (cat === "all" || i.category_id === cat) && (!q || i.name.toLowerCase().includes(q)));

  function tap(i: MenuItem) {
    if (i.addons.length) setPicking(i);
    else setCart((c) => addLine(c, i));
  }

  async function place() {
    setBusy(true);
    setError(null);
    try {
      const o = await api<Order>("/api/orders", {
        body: {
          items: toOrderItems(cart),
          orderType,
          tableId: orderType === "dine_in" && tableId ? tableId : undefined,
          customerName: customerName.trim() || undefined,
          notes: notes.trim() || undefined,
        },
      });
      setCart([]);
      setNotes("");
      setCustomerName("");
      setPlaced(o);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pos">
      <div className="stack">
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
      {placed && <OrderDetail order={placed} onClose={() => setPlaced(null)} onChanged={setPlaced} />}
    </div>
  );
}
