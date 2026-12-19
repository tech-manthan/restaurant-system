import { useState, type FormEvent } from "react";
import { api } from "../lib/api";
import { inr, pct } from "../lib/format";
import type { Addon, Category, MenuItem } from "../lib/types";
import { useSession } from "../session";
import { Empty, Field, Loading, Modal, MoneyInput, Veg, useAsync } from "../components/ui";

interface MenuData { categories: Category[]; items: MenuItem[] }

export type Draft = {
  id?: string;
  categoryId: string | null;
  name: string;
  description: string;
  pricePaise: number;
  taxRateBp: number | null;
  isVeg: boolean;
  isAvailable: boolean;
  imageUrl: string;
  sort: number;
  addons: Addon[];
};

const GST_RATES = [0, 500, 1200, 1800, 2800];

export function toDraft(i: MenuItem): Draft {
  return {
    id: i.id, categoryId: i.category_id, name: i.name, description: i.description, pricePaise: i.price_paise,
    taxRateBp: i.tax_rate_bp, isVeg: i.is_veg, isAvailable: i.is_available ?? true, imageUrl: i.image_url, sort: i.sort, addons: i.addons,
  };
}

export function MenuPage() {
  const { me } = useSession();
  const menu = useAsync(() => api<MenuData>("/api/menu"), []);
  const [edit, setEdit] = useState<Draft | null>(null);
  const [catEdit, setCatEdit] = useState<Partial<Category> | null>(null);
  const [filter, setFilter] = useState<string>("all");
  const defRate = me?.tenant.settings.tax.defaultRateBp ?? 500;

  if (!menu.data) return <Loading error={menu.error} />;
  const { categories, items } = menu.data;
  const shown = items.filter((i) => filter === "all" || (filter === "none" ? !i.category_id : i.category_id === filter));
  const catName = (id: string | null) => categories.find((c) => c.id === id)?.name ?? "No category";

  async function toggleAvail(i: MenuItem) {
    await api(`/api/menu/items/${i.id}/availability`, { body: { isAvailable: !i.is_available }, ok: i.is_available ? `${i.name} marked sold out` : `${i.name} is back on the menu` });
    void menu.reload();
  }

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Menu</h1>
        <div className="row">
          <button className="btn" onClick={() => setCatEdit({ name: "", sort: categories.length, is_active: true })}>Add category</button>
          <button
            className="btn primary"
            onClick={() => setEdit({ categoryId: filter !== "all" && filter !== "none" ? filter : categories[0]?.id ?? null, name: "", description: "", pricePaise: 0, taxRateBp: null, isVeg: true, isAvailable: true, imageUrl: "", sort: 0, addons: [] })}
          >
            Add dish
          </button>
        </div>
      </div>

      <div className="chips">
        <button className={`chip ${filter === "all" ? "on" : ""}`} onClick={() => setFilter("all")}>All ({items.length})</button>
        {categories.map((c) => (
          <button key={c.id} className={`chip ${filter === c.id ? "on" : ""}`} onClick={() => setFilter(c.id)} onDoubleClick={() => setCatEdit(c)}>
            {c.name}{!c.is_active && " (hidden)"}
          </button>
        ))}
        {items.some((i) => !i.category_id) && <button className={`chip ${filter === "none" ? "on" : ""}`} onClick={() => setFilter("none")}>No category</button>}
      </div>
      {filter !== "all" && filter !== "none" && (
        <div><button className="btn sm" onClick={() => setCatEdit(categories.find((c) => c.id === filter)!)}>Edit this category</button></div>
      )}

      <div className="card">
        {shown.length === 0 ? (
          <Empty>No dishes yet. Add your first dish and it appears on your QR menu straight away.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Dish</th><th>Category</th><th className="right">Price</th><th>GST</th><th>Available</th><th /></tr></thead>
              <tbody>
                {shown.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <div className="row" style={{ gap: 8 }}><Veg veg={i.is_veg} /><b>{i.name}</b></div>
                      {i.addons.length > 0 && <div className="small muted">Add-ons: {i.addons.map((a) => a.name).join(", ")}</div>}
                    </td>
                    <td className="small">{catName(i.category_id)}</td>
                    <td className="right num">{inr(i.price_paise)}</td>
                    <td className="small">{pct(i.tax_rate_bp ?? defRate)}{i.tax_rate_bp === null && <span className="muted"> (default)</span>}</td>
                    <td>
                      <label className="check"><input type="checkbox" checked={i.is_available} onChange={() => toggleAvail(i)} /> {i.is_available ? "In stock" : "Sold out"}</label>
                    </td>
                    <td className="right"><button className="btn sm" onClick={() => setEdit(toDraft(i))}>Edit</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {edit && <ItemForm draft={edit} categories={categories} defRate={defRate} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void menu.reload(); }} />}
      {catEdit && <CategoryForm cat={catEdit} onClose={() => setCatEdit(null)} onSaved={() => { setCatEdit(null); void menu.reload(); }} />}
    </div>
  );
}

export function ItemForm({ draft, categories, defRate, onClose, onSaved, base = "/api/menu" }: { draft: Draft; categories: Category[]; defRate: number; onClose: () => void; onSaved: () => void; base?: string }) {
  const central = base !== "/api/menu";
  const [d, setD] = useState<Draft>(draft);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD({ ...d, [k]: v });

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { id, ...body } = d;
    try {
      await api(id ? `${base}/items/${id}` : `${base}/items`, { method: id ? "PATCH" : "POST", body });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!d.id || !confirm(`Remove ${d.name} from the menu?`)) return;
    await api(`${base}/items/${d.id}`, { method: "DELETE" });
    onSaved();
  }

  return (
    <Modal title={d.id ? `Edit ${draft.name}` : "Add dish"} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        {error && <div className="error" role="alert">{error}</div>}
        <Field label="Name"><input className="input" value={d.name} onChange={(e) => set("name", e.target.value)} required maxLength={120} /></Field>
        <Field label="Description"><textarea className="input" value={d.description} onChange={(e) => set("description", e.target.value)} maxLength={500} /></Field>
        <div className="grid g2">
          <Field label="Price (₹)"><MoneyInput value={d.pricePaise} onChange={(v) => set("pricePaise", v)} /></Field>
          <Field label="Category">
            <select className="input" value={d.categoryId ?? ""} onChange={(e) => set("categoryId", e.target.value || null)}>
              <option value="">No category</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="GST rate">
            <select className="input" value={d.taxRateBp ?? ""} onChange={(e) => set("taxRateBp", e.target.value === "" ? null : Number(e.target.value))}>
              <option value="">Restaurant default ({pct(defRate)})</option>
              {GST_RATES.map((r) => <option key={r} value={r}>{pct(r)}</option>)}
            </select>
          </Field>
          <Field label="Sort order"><input className="input" type="number" value={d.sort} onChange={(e) => set("sort", Number(e.target.value) || 0)} /></Field>
        </div>
        <Field label="Photo link" hint="Optional. A link to a photo of the dish.">
          <input className="input" type="url" value={d.imageUrl} onChange={(e) => set("imageUrl", e.target.value)} placeholder="https://" />
        </Field>
        <div className="row">
          <label className="check"><input type="checkbox" checked={d.isVeg} onChange={(e) => set("isVeg", e.target.checked)} /> Vegetarian</label>
          {!central && <label className="check"><input type="checkbox" checked={d.isAvailable} onChange={(e) => set("isAvailable", e.target.checked)} /> Available now</label>}
        </div>
        <div className="stack" style={{ gap: 6 }}>
          <span className="label">Add-ons</span>
          {d.addons.map((a, idx) => (
            <div className="row" key={a.id}>
              <input className="input grow" value={a.name} placeholder="Extra cheese" onChange={(e) => set("addons", d.addons.map((x, j) => (j === idx ? { ...x, name: e.target.value } : x)))} required />
              <div style={{ width: 110 }}><MoneyInput value={a.pricePaise} onChange={(v) => set("addons", d.addons.map((x, j) => (j === idx ? { ...x, pricePaise: v } : x)))} /></div>
              <button type="button" className="btn ghost sm" aria-label={`Remove ${a.name || "add-on"}`} onClick={() => set("addons", d.addons.filter((_, j) => j !== idx))}>✕</button>
            </div>
          ))}
          <div><button type="button" className="btn sm" onClick={() => set("addons", [...d.addons, { id: Math.random().toString(36).slice(2, 10), name: "", pricePaise: 0 }])}>Add an add-on</button></div>
        </div>
        <div className="row between">
          {d.id ? <button type="button" className="btn danger" onClick={remove}>Remove dish</button> : <span />}
          <button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function CategoryForm({ cat, onClose, onSaved, base = "/api/menu" }: { cat: Partial<Category>; onClose: () => void; onSaved: () => void; base?: string }) {
  const [name, setName] = useState(cat.name ?? "");
  const [sort, setSort] = useState(cat.sort ?? 0);
  const [isActive, setActive] = useState(cat.is_active ?? true);
  const [error, setError] = useState<string | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api(cat.id ? `${base}/categories/${cat.id}` : `${base}/categories`, { method: cat.id ? "PATCH" : "POST", body: { name, sort, isActive } });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  async function remove() {
    if (!cat.id || !confirm(`Delete the ${cat.name} category? Its dishes stay on the menu without a category.`)) return;
    try {
      await api(`${base}/categories/${cat.id}`, { method: "DELETE" });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <Modal title={cat.id ? "Edit category" : "Add category"} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        {error && <div className="error" role="alert">{error}</div>}
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} /></Field>
        <Field label="Sort order"><input className="input" type="number" value={sort} onChange={(e) => setSort(Number(e.target.value) || 0)} /></Field>
        <label className="check"><input type="checkbox" checked={isActive} onChange={(e) => setActive(e.target.checked)} /> Show on the guest menu</label>
        <div className="row between">
          {cat.id ? <button type="button" className="btn danger" onClick={remove}>Delete</button> : <span />}
          <button className="btn primary">Save</button>
        </div>
      </form>
    </Modal>
  );
}
