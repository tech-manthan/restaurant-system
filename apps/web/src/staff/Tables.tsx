import { useEffect, useState, type FormEvent } from "react";
import QRCode from "qrcode";
import { api } from "../lib/api";
import type { DiningTable } from "../lib/types";
import { useSession } from "../session";
import { Empty, Field, Loading, Modal, useAsync } from "../components/ui";

function QrImage({ url, label }: { url: string; label: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(url, { margin: 1, width: 400, errorCorrectionLevel: "M" }).then((d) => live && setSrc(d));
    return () => {
      live = false;
    };
  }, [url]);
  return src ? <img src={src} alt={`QR code for table ${label}`} /> : <div className="spinner" />;
}

export function TablesPage() {
  const { me } = useSession();
  const res = useAsync(() => api<{ tables: DiningTable[] }>("/api/tables"), []);
  const [edit, setEdit] = useState<Partial<DiningTable> | null>(null);
  const [printing, setPrinting] = useState(false);
  const name = me?.tenant.branding.displayName || me?.tenant.name || "";

  if (!res.data) return <Loading error={res.error} />;
  const tables = res.data.tables;
  const active = tables.filter((t) => t.is_active);

  async function rotate(t: DiningTable) {
    if (!confirm(`Make a new QR code for ${t.label}? The printed code stops working.`)) return;
    await api(`/api/tables/${t.id}/rotate-qr`, { method: "POST", body: {}, ok: "New QR code made. Print it for this table." });
    void res.reload();
  }

  if (printing) {
    return (
      <div className="stack">
        <div className="row no-print">
          <button className="btn" onClick={() => setPrinting(false)}>Back</button>
          <button className="btn primary" onClick={() => window.print()}>Print</button>
        </div>
        <div className="qr-sheet">
          {active.map((t) => (
            <div key={t.id} className="card pad" style={{ textAlign: "center", breakInside: "avoid" }}>
              <div style={{ fontWeight: 700 }}>{name}</div>
              <QrImage url={t.qr_url} label={t.label} />
              <div style={{ fontSize: 20, fontWeight: 700 }}>Table {t.label}</div>
              <div className="small muted">Scan to see the menu and order</div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Tables &amp; QR codes</h1>
        <div className="row">
          {active.length > 0 && <button className="btn" onClick={() => setPrinting(true)}>Print all QR codes</button>}
          <button className="btn primary" onClick={() => setEdit({ label: `T${tables.length + 1}`, seats: 4, sort: tables.length + 1, is_active: true })}>Add table</button>
        </div>
      </div>
      <div className="notice">
        Each table gets its own QR code. Guests who scan it order straight to that table. Takeaway guests can use your restaurant link: <a href={`/r/${me?.tenant.slug}`} target="_blank" rel="noreferrer">{location.origin}/r/{me?.tenant.slug}</a>
      </div>
      {tables.length === 0 ? (
        <div className="card"><Empty>No tables yet. Add one to get its QR code.</Empty></div>
      ) : (
        <div className="qr-sheet">
          {tables.map((t) => (
            <div key={t.id} className="card pad stack" style={{ textAlign: "center", opacity: t.is_active ? 1 : 0.55 }}>
              <div className="row between"><b style={{ fontSize: 18 }}>{t.label}</b><span className="small muted">{t.seats} seats</span></div>
              <QrImage url={t.qr_url} label={t.label} />
              <div className="row" style={{ justifyContent: "center" }}>
                <a className="btn sm" href={t.qr_url} target="_blank" rel="noreferrer">Open</a>
                <button className="btn sm" onClick={() => setEdit(t)}>Edit</button>
                <button className="btn sm" onClick={() => rotate(t)}>New code</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {edit && <TableForm table={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void res.reload(); }} />}
    </div>
  );
}

function TableForm({ table, onClose, onSaved }: { table: Partial<DiningTable>; onClose: () => void; onSaved: () => void }) {
  const [label, setLabel] = useState(table.label ?? "");
  const [seats, setSeats] = useState(table.seats ?? 4);
  const [sort, setSort] = useState(table.sort ?? 0);
  const [isActive, setActive] = useState(table.is_active ?? true);
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api(table.id ? `/api/tables/${table.id}` : "/api/tables", { method: table.id ? "PATCH" : "POST", body: { label, seats, sort, isActive } });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  async function remove() {
    if (!table.id || !confirm(`Delete table ${table.label}?`)) return;
    try {
      await api(`/api/tables/${table.id}`, { method: "DELETE" });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <Modal title={table.id ? `Edit ${table.label}` : "Add table"} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="grid g2">
          <Field label="Name"><input className="input" value={label} onChange={(e) => setLabel(e.target.value)} required maxLength={40} /></Field>
          <Field label="Seats"><input className="input" type="number" min={1} max={50} value={seats} onChange={(e) => setSeats(Number(e.target.value) || 1)} /></Field>
          <Field label="Sort order"><input className="input" type="number" value={sort} onChange={(e) => setSort(Number(e.target.value) || 0)} /></Field>
        </div>
        <label className="check"><input type="checkbox" checked={isActive} onChange={(e) => setActive(e.target.checked)} /> In use (its QR code takes orders)</label>
        <div className="row between">
          {table.id ? <button type="button" className="btn danger" onClick={remove}>Delete</button> : <span />}
          <button className="btn primary">Save</button>
        </div>
      </form>
    </Modal>
  );
}
