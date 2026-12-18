import { useState } from "react";
import { inr } from "../lib/format";
import type { MenuItem } from "../lib/types";
import { Modal, Veg } from "./ui";

export function AddonPicker({ item, onAdd, onClose }: { item: MenuItem; onAdd: (addonIds: string[], qty: number, notes: string) => void; onClose: () => void }) {
  const [sel, setSel] = useState<string[]>([]);
  const [qty, setQty] = useState(1);
  const [notes, setNotes] = useState("");
  const unit = item.price_paise + item.addons.filter((a) => sel.includes(a.id)).reduce((s, a) => s + a.pricePaise, 0);
  return (
    <Modal title={item.name} onClose={onClose}>
      <div className="stack">
        <div className="row"><Veg veg={item.is_veg} /><span>{inr(item.price_paise)}</span></div>
        {item.description && <p className="muted small" style={{ margin: 0 }}>{item.description}</p>}
        {item.addons.length > 0 && (
          <div className="stack" style={{ gap: 4 }}>
            <span className="label">Add-ons</span>
            {item.addons.map((a) => (
              <label key={a.id} className="check row between">
                <span className="row" style={{ gap: 8 }}>
                  <input type="checkbox" checked={sel.includes(a.id)} onChange={(e) => setSel(e.target.checked ? [...sel, a.id] : sel.filter((x) => x !== a.id))} />
                  {a.name}
                </span>
                <span className="muted">+{inr(a.pricePaise)}</span>
              </label>
            ))}
          </div>
        )}
        <label className="field">
          <span className="label">Note for the kitchen</span>
          <input className="input" value={notes} maxLength={200} placeholder="Less spicy, no onion…" onChange={(e) => setNotes(e.target.value)} />
        </label>
        <div className="row between">
          <div className="qty">
            <button type="button" aria-label="One less" onClick={() => setQty(Math.max(1, qty - 1))}>−</button>
            <span>{qty}</span>
            <button type="button" aria-label="One more" onClick={() => setQty(Math.min(99, qty + 1))}>+</button>
          </div>
          <button className="btn primary lg" onClick={() => onAdd(sel, qty, notes.trim())}>Add · {inr(unit * qty)}</button>
        </div>
      </div>
    </Modal>
  );
}
