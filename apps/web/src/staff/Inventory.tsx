import { useMemo, useState, type FormEvent } from "react";
import { MOVEMENT_LABEL, STOCK_UNITS, type MovementKind } from "@parosa/shared";
import { api } from "../lib/api";
import { inr } from "../lib/format";
import type { MenuItem } from "../lib/types";
import { useSession } from "../session";
import { Empty, Field, Loading, Modal, MoneyInput, useAsync } from "../components/ui";

export interface StockItem {
  id: string;
  name: string;
  unit: string;
  sku: string;
  category: string;
  quantity: number;
  low_stock_level: number;
  avg_cost_paise: number;
  is_active: boolean;
  is_low?: boolean;
}
interface Movement {
  id: string;
  stock_item_name: string;
  unit: string;
  change: number;
  balance_after: number;
  kind: MovementKind;
  reason: string;
  created_at: string;
  created_by_name: string | null;
}
interface Supplier { id: string; name: string; contact_name: string; phone: string; email: string; gstin: string; address: string; notes: string; is_active: boolean }
interface PoLine { id: string; stock_item_id: string; stock_item_name: string; unit: string; qty_ordered: number; qty_received: number; unit_cost_paise: number }
interface DraftLine { stockItemId: string; qty: string; unitCostPaise: number }
interface PoDraft { id?: string; number?: number; supplier_id?: string; expected_on?: string | null; notes?: string; lines: DraftLine[] }
interface Po { id: string; number: number; status: string; supplier_id: string; supplier_name: string; expected_on: string | null; notes: string; total_paise: number; created_at: string; lines?: PoLine[] }

const qtyFmt = (n: number, unit: string) => `${Number(n.toFixed(3))} ${unit}`;
const PO_LABEL: Record<string, string> = { draft: "Draft", ordered: "Ordered", partial: "Part received", received: "Received", cancelled: "Cancelled" };

export function InventoryPage() {
  const { has, can } = useSession();
  const tabs = [["stock", "Stock"], ["history", "History"]] as [string, string][];
  if (has("recipe_inventory")) tabs.push(["recipes", "Recipes"]);
  if (has("supplier_pos")) tabs.push(["orders", "Purchase orders"], ["suppliers", "Suppliers"]);
  const [tab, setTab] = useState("stock");
  const manager = can("manager");
  return (
    <div className="stack">
      <div className="page-head"><h1>Inventory</h1></div>
      <div className="tabs" role="tablist">
        {tabs.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {tab === "stock" && <StockTab manager={manager} />}
      {tab === "history" && <HistoryTab />}
      {tab === "recipes" && <RecipesTab manager={manager} />}
      {tab === "orders" && <OrdersTab manager={manager} />}
      {tab === "suppliers" && <SuppliersTab manager={manager} />}
    </div>
  );
}

function StockTab({ manager }: { manager: boolean }) {
  const res = useAsync(() => api<{ items: StockItem[] }>("/api/inventory/items?all=1"), []);
  const sum = useAsync(() => api<{ items: number; stockValuePaise: number; low: StockItem[] }>("/api/inventory/summary"), []);
  const [edit, setEdit] = useState<Partial<StockItem> | null>(null);
  const [move, setMove] = useState<StockItem | null>(null);
  const [q, setQ] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  if (!res.data) return <Loading error={res.error} />;
  const reload = () => { void res.reload(); void sum.reload(); };
  const items = res.data.items.filter((i) => (!lowOnly || i.is_low) && (!q || `${i.name} ${i.category} ${i.sku}`.toLowerCase().includes(q.toLowerCase())));
  return (
    <div className="stack">
      {sum.data && (
        <div className="grid g3">
          <div className="card stat"><div className="l">Stock items</div><div className="v">{sum.data.items}</div></div>
          <div className="card stat"><div className="l">Stock value</div><div className="v">{inr(sum.data.stockValuePaise)}</div></div>
          <div className="card stat"><div className="l">Low on stock</div><div className="v" style={{ color: sum.data.low.length ? "var(--err)" : undefined }}>{sum.data.low.length}</div></div>
        </div>
      )}
      <div className="row between">
        <div className="row">
          <input className="input" placeholder="Search stock" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search stock" style={{ maxWidth: 240 }} />
          <label className="check"><input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> Low stock only</label>
        </div>
        {manager && <button className="btn primary" onClick={() => setEdit({ unit: "kg", low_stock_level: 0, avg_cost_paise: 0, is_active: true })}>Add stock item</button>}
      </div>
      <div className="card table-wrap">
        {items.length === 0 ? (
          <Empty>{res.data.items.length ? "Nothing matches." : "No stock items yet. Add the ingredients and supplies you want to track."}</Empty>
        ) : (
          <table className="data">
            <thead><tr><th>Item</th><th>In stock</th><th>Low at</th><th>Unit cost</th><th>Value</th>{manager && <th />}</tr></thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id} style={{ opacity: i.is_active ? 1 : 0.5 }}>
                  <td><b>{i.name}</b><div className="small muted">{[i.category, i.sku].filter(Boolean).join(" · ")}</div></td>
                  <td>
                    <span style={{ color: i.is_low ? "var(--err)" : undefined, fontWeight: i.is_low ? 600 : 400 }}>{qtyFmt(i.quantity, i.unit)}</span>
                    {i.is_low && <span className="badge low" style={{ marginLeft: 6 }}>Low</span>}
                  </td>
                  <td>{qtyFmt(i.low_stock_level, i.unit)}</td>
                  <td>{inr(i.avg_cost_paise)}/{i.unit}</td>
                  <td>{inr(Math.round(Math.max(i.quantity, 0) * i.avg_cost_paise))}</td>
                  {manager && (
                    <td className="row" style={{ justifyContent: "flex-end" }}>
                      <button className="btn sm" onClick={() => setMove(i)}>Update stock</button>
                      <button className="btn sm" onClick={() => setEdit(i)}>Edit</button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {edit && <StockItemForm item={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      {move && <MovementForm item={move} onClose={() => setMove(null)} onSaved={() => { setMove(null); reload(); }} />}
    </div>
  );
}

function StockItemForm({ item, onClose, onSaved }: { item: Partial<StockItem>; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    name: item.name ?? "", unit: item.unit ?? "kg", sku: item.sku ?? "", category: item.category ?? "",
    lowStockLevel: item.low_stock_level ?? 0, avgCostPaise: item.avg_cost_paise ?? 0, isActive: item.is_active ?? true, openingQty: 0,
  });
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      const { openingQty, ...rest } = f;
      await api(item.id ? `/api/inventory/items/${item.id}` : "/api/inventory/items", { method: item.id ? "PATCH" : "POST", body: item.id ? rest : { ...rest, openingQty } });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <Modal title={item.id ? `Edit ${item.name}` : "Add stock item"} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="grid g2">
          <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={80} /></Field>
          <Field label="Unit">
            <select className="input" value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })}>
              {STOCK_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </Field>
          <Field label="Category" hint="Like Dairy or Vegetables"><input className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} maxLength={40} /></Field>
          <Field label="Code (optional)"><input className="input" value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} maxLength={40} /></Field>
          <Field label={`Warn when below (${f.unit})`}><input className="input" type="number" min={0} step="any" value={f.lowStockLevel} onChange={(e) => setF({ ...f, lowStockLevel: Number(e.target.value) || 0 })} /></Field>
          <Field label={`Cost per ${f.unit} (₹)`}><MoneyInput value={f.avgCostPaise} onChange={(v) => setF({ ...f, avgCostPaise: v })} /></Field>
          {!item.id && <Field label={`Opening stock (${f.unit})`}><input className="input" type="number" min={0} step="any" value={f.openingQty} onChange={(e) => setF({ ...f, openingQty: Number(e.target.value) || 0 })} /></Field>}
        </div>
        {item.id && <label className="check"><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Still tracked</label>}
        <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn primary">Save</button></div>
      </form>
    </Modal>
  );
}

function MovementForm({ item, onClose, onSaved }: { item: StockItem; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState<"purchase" | "wastage" | "adjustment" | "count">("purchase");
  const [qty, setQty] = useState("");
  const [cost, setCost] = useState(item.avg_cost_paise);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const label = { purchase: `Amount bought (${item.unit})`, wastage: `Amount wasted (${item.unit})`, adjustment: `Change (${item.unit}), use minus to reduce`, count: `Counted on the shelf (${item.unit})` }[kind];
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`/api/inventory/items/${item.id}/movements`, { body: { kind, qty: Number(qty), reason, unitCostPaise: kind === "purchase" ? cost : undefined }, ok: "Stock updated" });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <Modal title={`Update ${item.name}`} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="small muted">In stock now: {qtyFmt(item.quantity, item.unit)}</div>
        <div className="row" role="radiogroup" aria-label="What happened">
          {(["purchase", "wastage", "count", "adjustment"] as const).map((k) => (
            <button type="button" key={k} className={`btn sm ${kind === k ? "primary" : ""}`} aria-pressed={kind === k} onClick={() => setKind(k)}>{MOVEMENT_LABEL[k]}</button>
          ))}
        </div>
        <Field label={label}><input className="input" type="number" step="any" value={qty} onChange={(e) => setQty(e.target.value)} required autoFocus /></Field>
        {kind === "purchase" && <Field label={`Cost per ${item.unit} (₹)`}><MoneyInput value={cost} onChange={setCost} /></Field>}
        <Field label="Note (optional)"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} /></Field>
        <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn primary">Save</button></div>
      </form>
    </Modal>
  );
}

function HistoryTab() {
  const res = useAsync(() => api<{ movements: Movement[] }>("/api/inventory/movements?limit=200"), []);
  if (!res.data) return <Loading error={res.error} />;
  if (!res.data.movements.length) return <div className="card"><Empty>No stock changes yet.</Empty></div>;
  return (
    <div className="card table-wrap">
      <table className="data">
        <thead><tr><th>When</th><th>Item</th><th>What</th><th>Change</th><th>After</th><th>By</th></tr></thead>
        <tbody>
          {res.data.movements.map((m) => (
            <tr key={m.id}>
              <td className="small">{new Date(m.created_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</td>
              <td>{m.stock_item_name}</td>
              <td>{MOVEMENT_LABEL[m.kind]}{m.reason && <div className="small muted">{m.reason}</div>}</td>
              <td style={{ color: m.change < 0 ? "var(--err)" : "var(--ok)" }}>{m.change > 0 ? "+" : ""}{qtyFmt(m.change, m.unit)}</td>
              <td>{qtyFmt(m.balance_after, m.unit)}</td>
              <td className="small muted">{m.created_by_name ?? "System"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type RecipeMap = Record<string, { lines: { stock_item_id: string; qty: number; name: string; unit: string }[]; costPaise: number }>;

function RecipesTab({ manager }: { manager: boolean }) {
  const menu = useAsync(() => api<{ items: MenuItem[] }>("/api/menu"), []);
  const stock = useAsync(() => api<{ items: StockItem[] }>("/api/inventory/items"), []);
  const rec = useAsync(() => api<{ recipes: RecipeMap }>("/api/inventory/recipes"), []);
  const [edit, setEdit] = useState<MenuItem | null>(null);
  if (!menu.data || !stock.data || !rec.data) return <Loading error={menu.error || stock.error || rec.error} />;
  const recipes = rec.data.recipes;
  return (
    <div className="stack">
      <div className="notice">Link each dish to the stock it uses. When the kitchen accepts an order, these amounts come out of stock, and go back if the order is cancelled.</div>
      <div className="card table-wrap">
        <table className="data">
          <thead><tr><th>Dish</th><th>Uses per plate</th><th>Food cost</th><th>Price</th><th>Food cost %</th>{manager && <th />}</tr></thead>
          <tbody>
            {menu.data.items.map((m) => {
              const r = recipes[m.id];
              const pct = r && m.price_paise ? Math.round((r.costPaise / m.price_paise) * 100) : null;
              return (
                <tr key={m.id}>
                  <td><b>{m.name}</b></td>
                  <td className="small">{r ? r.lines.map((l) => `${l.name} ${qtyFmt(l.qty, l.unit)}`).join(", ") : <span className="muted">Not linked</span>}</td>
                  <td>{r ? inr(r.costPaise) : "–"}</td>
                  <td>{inr(m.price_paise)}</td>
                  <td style={{ color: pct != null && pct > 40 ? "var(--err)" : undefined }}>{pct != null ? `${pct}%` : "–"}</td>
                  {manager && <td><button className="btn sm" onClick={() => setEdit(m)}>{r ? "Edit" : "Add recipe"}</button></td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {edit && (
        <RecipeForm dish={edit} stock={stock.data.items} current={recipes[edit.id]?.lines ?? []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void rec.reload(); }} />
      )}
    </div>
  );
}

function RecipeForm({ dish, stock, current, onClose, onSaved }: { dish: MenuItem; stock: StockItem[]; current: { stock_item_id: string; qty: number }[]; onClose: () => void; onSaved: () => void }) {
  const [lines, setLines] = useState(current.map((l) => ({ stockItemId: l.stock_item_id, qty: String(l.qty) })));
  const [error, setError] = useState<string | null>(null);
  const byId = useMemo(() => new Map(stock.map((s) => [s.id, s])), [stock]);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`/api/inventory/recipes/${dish.id}`, { method: "PUT", body: { lines: lines.filter((l) => l.stockItemId).map((l) => ({ stockItemId: l.stockItemId, qty: Number(l.qty) })) } });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <Modal title={`Recipe for ${dish.name}`} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        {error && <div className="error" role="alert">{error}</div>}
        {stock.length === 0 && <div className="notice">Add stock items first, on the Stock tab.</div>}
        {lines.map((l, i) => (
          <div key={i} className="row">
            <select className="input" aria-label="Stock item" value={l.stockItemId} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, stockItemId: e.target.value } : x)))} required>
              <option value="">Choose…</option>
              {stock.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <input className="input" aria-label="Amount per plate" type="number" step="any" min={0} style={{ width: 110 }} value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} required />
            <span className="small muted" style={{ width: 36 }}>{byId.get(l.stockItemId)?.unit ?? ""}</span>
            <button type="button" className="btn sm" aria-label="Remove" onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</button>
          </div>
        ))}
        <button type="button" className="btn" onClick={() => setLines([...lines, { stockItemId: "", qty: "" }])}>Add ingredient</button>
        <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn primary">Save recipe</button></div>
      </form>
    </Modal>
  );
}

function SuppliersTab({ manager }: { manager: boolean }) {
  const res = useAsync(() => api<{ suppliers: Supplier[] }>("/api/inventory/suppliers"), []);
  const [edit, setEdit] = useState<Partial<Supplier> | null>(null);
  if (!res.data) return <Loading error={res.error} />;
  return (
    <div className="stack">
      {manager && <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn primary" onClick={() => setEdit({ is_active: true })}>Add supplier</button></div>}
      <div className="card table-wrap">
        {res.data.suppliers.length === 0 ? <Empty>No suppliers yet.</Empty> : (
          <table className="data">
            <thead><tr><th>Supplier</th><th>Contact</th><th>GSTIN</th>{manager && <th />}</tr></thead>
            <tbody>
              {res.data.suppliers.map((s) => (
                <tr key={s.id} style={{ opacity: s.is_active ? 1 : 0.5 }}>
                  <td><b>{s.name}</b>{s.address && <div className="small muted">{s.address}</div>}</td>
                  <td className="small">{[s.contact_name, s.phone, s.email].filter(Boolean).join(" · ")}</td>
                  <td className="small">{s.gstin || "–"}</td>
                  {manager && <td><button className="btn sm" onClick={() => setEdit(s)}>Edit</button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {edit && <SupplierForm s={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void res.reload(); }} />}
    </div>
  );
}

function SupplierForm({ s, onClose, onSaved }: { s: Partial<Supplier>; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: s.name ?? "", contactName: s.contact_name ?? "", phone: s.phone ?? "", email: s.email ?? "", gstin: s.gstin ?? "", address: s.address ?? "", notes: s.notes ?? "", isActive: s.is_active ?? true });
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api(s.id ? `/api/inventory/suppliers/${s.id}` : "/api/inventory/suppliers", { method: s.id ? "PATCH" : "POST", body: f });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title={s.id ? `Edit ${s.name}` : "Add supplier"} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="grid g2">
          <Field label="Name"><input className="input" value={f.name} onChange={set("name")} required maxLength={120} /></Field>
          <Field label="Contact person"><input className="input" value={f.contactName} onChange={set("contactName")} maxLength={80} /></Field>
          <Field label="Phone"><input className="input" type="tel" value={f.phone} onChange={set("phone")} maxLength={16} /></Field>
          <Field label="Email"><input className="input" type="email" value={f.email} onChange={set("email")} maxLength={200} /></Field>
          <Field label="GSTIN"><input className="input" value={f.gstin} onChange={set("gstin")} maxLength={15} /></Field>
        </div>
        <Field label="Address"><input className="input" value={f.address} onChange={set("address")} maxLength={300} /></Field>
        <Field label="Notes"><textarea className="input" value={f.notes} onChange={set("notes")} maxLength={500} rows={2} /></Field>
        {s.id && <label className="check"><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Still buying from them</label>}
        <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn primary">Save</button></div>
      </form>
    </Modal>
  );
}

interface Suggestion { item: StockItem; suggestedQty: number; supplierId: string | null; supplierName: string | null; lastUnitCostPaise: number }

function OrdersTab({ manager }: { manager: boolean }) {
  const res = useAsync(() => api<{ purchaseOrders: Po[] }>("/api/inventory/purchase-orders"), []);
  const reorder = useAsync(() => api<{ suggestions: Suggestion[] }>("/api/inventory/reorder"), []);
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState<PoDraft | null>(null);
  if (!res.data) return <Loading error={res.error} />;
  const reload = () => { void res.reload(); void reorder.reload(); };
  function fromSuggestions() {
    const s = reorder.data?.suggestions ?? [];
    const sup = s.find((x) => x.supplierId)?.supplierId ?? "";
    setDraft({ supplier_id: sup, lines: s.filter((x) => !sup || !x.supplierId || x.supplierId === sup).map((x) => ({ stockItemId: x.item.id, qty: String(x.suggestedQty), unitCostPaise: x.lastUnitCostPaise })) });
  }
  return (
    <div className="stack">
      {reorder.data && reorder.data.suggestions.length > 0 && (
        <div className="notice row between">
          <span>{reorder.data.suggestions.length} item{reorder.data.suggestions.length > 1 ? "s are" : " is"} low: {reorder.data.suggestions.map((s) => s.item.name).join(", ")}.</span>
          {manager && <button className="btn sm primary" onClick={fromSuggestions}>Draft a reorder</button>}
        </div>
      )}
      {manager && <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn primary" onClick={() => setDraft({ lines: [{ stockItemId: "", qty: "", unitCostPaise: 0 }] })}>New purchase order</button></div>}
      <div className="card table-wrap">
        {res.data.purchaseOrders.length === 0 ? <Empty>No purchase orders yet.</Empty> : (
          <table className="data">
            <thead><tr><th>PO</th><th>Supplier</th><th>Status</th><th>Expected</th><th>Total</th></tr></thead>
            <tbody>
              {res.data.purchaseOrders.map((p) => (
                <tr key={p.id} className="click" onClick={() => setOpen(p.id)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setOpen(p.id)}>
                  <td><b>#{p.number}</b></td>
                  <td>{p.supplier_name}</td>
                  <td><span className={`badge po-${p.status}`}>{PO_LABEL[p.status]}</span></td>
                  <td>{p.expected_on ?? "–"}</td>
                  <td>{inr(p.total_paise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {draft && <PoForm po={draft} onClose={() => setDraft(null)} onSaved={(id) => { setDraft(null); reload(); setOpen(id); }} />}
      {open && <PoDetail id={open} manager={manager} onClose={() => setOpen(null)} onChanged={reload} onEdit={(p) => { setOpen(null); setDraft({ id: p.id, number: p.number, supplier_id: p.supplier_id, expected_on: p.expected_on, notes: p.notes, lines: p.lines!.map((l) => ({ stockItemId: l.stock_item_id, qty: String(l.qty_ordered), unitCostPaise: l.unit_cost_paise })) }); }} />}
    </div>
  );
}

function PoForm({ po, onClose, onSaved }: { po: PoDraft; onClose: () => void; onSaved: (id: string) => void }) {
  const sup = useAsync(() => api<{ suppliers: Supplier[] }>("/api/inventory/suppliers"), []);
  const stock = useAsync(() => api<{ items: StockItem[] }>("/api/inventory/items"), []);
  const [supplierId, setSupplierId] = useState(po.supplier_id ?? "");
  const [expectedOn, setExpectedOn] = useState(po.expected_on ?? "");
  const [notes, setNotes] = useState(po.notes ?? "");
  const [lines, setLines] = useState<DraftLine[]>(po.lines);
  const [error, setError] = useState<string | null>(null);
  if (!sup.data || !stock.data) return <Modal title="Purchase order" onClose={onClose}><Loading error={sup.error || stock.error} /></Modal>;
  const byId = new Map(stock.data.items.map((s) => [s.id, s]));
  const total = lines.reduce((s, l) => s + Math.round((Number(l.qty) || 0) * l.unitCostPaise), 0);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      const body = { supplierId, expectedOn: expectedOn || null, notes, lines: lines.map((l) => ({ stockItemId: l.stockItemId, qty: Number(l.qty), unitCostPaise: l.unitCostPaise })) };
      const r = await api<Po>(po.id ? `/api/inventory/purchase-orders/${po.id}` : "/api/inventory/purchase-orders", { method: po.id ? "PUT" : "POST", body });
      onSaved(r.id);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  const setLine = (i: number, patch: Partial<DraftLine>) => setLines(lines.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <Modal title={po.id ? `Edit PO #${po.number}` : "New purchase order"} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        {error && <div className="error" role="alert">{error}</div>}
        {sup.data.suppliers.length === 0 && <div className="notice">Add a supplier first, on the Suppliers tab.</div>}
        <div className="grid g2">
          <Field label="Supplier">
            <select className="input" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} required>
              <option value="">Choose…</option>
              {sup.data.suppliers.filter((s) => s.is_active || s.id === supplierId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <Field label="Expected on"><input className="input" type="date" value={expectedOn} onChange={(e) => setExpectedOn(e.target.value)} /></Field>
        </div>
        {lines.map((l, i) => (
          <div key={i} className="row">
            <select className="input" aria-label="Stock item" value={l.stockItemId} required onChange={(e) => setLine(i, { stockItemId: e.target.value, unitCostPaise: byId.get(e.target.value)?.avg_cost_paise ?? 0 })}>
              <option value="">Choose…</option>
              {stock.data!.items.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <input className="input" aria-label="Quantity" type="number" step="any" min={0} style={{ width: 90 }} value={l.qty} required onChange={(e) => setLine(i, { qty: e.target.value })} />
            <span className="small muted" style={{ width: 36 }}>{byId.get(l.stockItemId)?.unit ?? ""}</span>
            <div style={{ width: 110 }}><MoneyInput value={l.unitCostPaise} onChange={(v) => setLine(i, { unitCostPaise: v })} /></div>
            <button type="button" className="btn sm" aria-label="Remove line" onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</button>
          </div>
        ))}
        <button type="button" className="btn" onClick={() => setLines([...lines, { stockItemId: "", qty: "", unitCostPaise: 0 }])}>Add line</button>
        <Field label="Notes for the supplier"><textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></Field>
        <div className="row between"><b>Total {inr(total)}</b><button className="btn primary" disabled={!lines.length}>Save draft</button></div>
      </form>
    </Modal>
  );
}

function PoDetail({ id, manager, onClose, onChanged, onEdit }: { id: string; manager: boolean; onClose: () => void; onChanged: () => void; onEdit: (p: Po) => void }) {
  const res = useAsync(() => api<Po>(`/api/inventory/purchase-orders/${id}`), [id]);
  const [recv, setRecv] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  if (!res.data) return <Modal title="Purchase order" onClose={onClose}><Loading error={res.error} /></Modal>;
  const p = res.data;
  async function act(path: string, body: unknown = {}) {
    try {
      setError(null);
      res.setData(await api<Po>(`/api/inventory/purchase-orders/${id}/${path}`, { body }));
      setRecv({});
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  const receiving = p.status === "ordered" || p.status === "partial";
  return (
    <Modal title={`PO #${p.number} · ${p.supplier_name}`} onClose={onClose}>
      <div className="stack">
        {error && <div className="error" role="alert">{error}</div>}
        <div className="row between"><span className="badge">{PO_LABEL[p.status]}</span><span className="small muted">{p.expected_on ? `Expected ${p.expected_on}` : ""}</span></div>
        <table className="data">
          <thead><tr><th>Item</th><th>Ordered</th><th>Received</th><th>Cost</th>{receiving && manager && <th>Arrived now</th>}</tr></thead>
          <tbody>
            {p.lines!.map((l) => (
              <tr key={l.id}>
                <td>{l.stock_item_name}</td>
                <td>{qtyFmt(l.qty_ordered, l.unit)}</td>
                <td>{qtyFmt(l.qty_received, l.unit)}</td>
                <td>{inr(l.unit_cost_paise)}/{l.unit}</td>
                {receiving && manager && (
                  <td><input className="input" type="number" step="any" min={0} aria-label={`Arrived now, ${l.stock_item_name}`} style={{ width: 90 }} placeholder={String(Math.max(l.qty_ordered - l.qty_received, 0))} value={recv[l.id] ?? ""} onChange={(e) => setRecv({ ...recv, [l.id]: e.target.value })} /></td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {p.notes && <div className="small muted">{p.notes}</div>}
        <div className="row between"><b>Total {inr(p.total_paise)}</b>
          {manager && (
            <div className="row">
              {p.status === "draft" && <button className="btn" onClick={() => onEdit(p)}>Edit</button>}
              {(p.status === "draft" || p.status === "ordered") && <button className="btn danger" onClick={() => confirm("Cancel this purchase order?") && act("cancel")}>Cancel PO</button>}
              {p.status === "draft" && <button className="btn primary" onClick={() => act("place")}>Mark as ordered</button>}
              {receiving && (
                <>
                  <button className="btn" onClick={() => act("receive", { lines: p.lines!.map((l) => ({ lineId: l.id, qty: Math.max(l.qty_ordered - l.qty_received, 0) })) })}>Received everything</button>
                  <button className="btn primary" disabled={!Object.values(recv).some((v) => Number(v) > 0)} onClick={() => act("receive", { lines: Object.entries(recv).map(([lineId, v]) => ({ lineId, qty: Number(v) || 0 })) })}>Save delivery</button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
