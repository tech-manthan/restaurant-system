import { useState, type FormEvent } from "react";
import { PRINTER_CONNECTIONS, type Printer, type Station } from "@parosa/shared";
import { api } from "../lib/api";
import { desktop, openDrawer, printTicket, serialSupported } from "../lib/printing";
import type { Category } from "../lib/types";
import { useSession } from "../session";
import { Empty, Field, Loading, Modal, useAsync } from "../components/ui";

const CONNECTION_LABEL: Record<Printer["connection"], string> = {
  browser: "Through the browser's print window",
  serial: "USB or Bluetooth, straight from Chrome",
  network: "Network printer (server inside the restaurant)",
};

const slugId = (s: string, prefix: string) => `${prefix}-${s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "x"}-${Math.random().toString(36).slice(2, 6)}`;

export function HardwarePage() {
  const { me, refresh } = useSession();
  const status = useAsync(() => api<{ lanPrinting: boolean }>("/api/hardware/status"), []);
  const menu = useAsync(() => api<{ categories: Category[] }>("/api/menu"), []);
  const hw = me!.tenant.settings.hardware;
  const [edit, setEdit] = useState<Printer | null>(null);
  const [stationEdit, setStationEdit] = useState<Station | null>(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  if (!status.data || !menu.data) return <Loading error={status.error ?? menu.error} />;

  const save = async (next: { printers?: Printer[]; stations?: Station[] }) => {
    await api("/api/tenant", { method: "PATCH", body: { settings: { hardware: { printers: hw.printers, stations: hw.stations, ...next } } } });
    await refresh();
  };
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setErr("");
    setMsg("");
    try {
      await fn();
      setMsg(ok);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="stack">
      <div className="page-head"><h1>Printers &amp; hardware</h1><button className="btn primary" onClick={() => setEdit({ id: slugId("printer", "p"), name: "", role: "receipt", connection: "browser", host: "", port: 9100, widthMm: 80, stationId: "", autoPrint: false, openDrawer: false, copies: 1 })}>Add printer</button></div>
      {msg && <div className="notice small" role="status">{msg}</div>}
      {err && <div className="error" role="alert">{err}</div>}
      <div className="card pad stack">
        <h2>Printers</h2>
        {hw.printers.length === 0 ? <Empty>No printers yet. Bills and kitchen tickets can still print from any order through the browser.</Empty> : (
          <table className="data">
            <tbody>
              {hw.printers.map((p) => (
                <tr key={p.id}>
                  <td><b>{p.name}</b><div className="small muted">{p.role === "kitchen" ? "Kitchen tickets" : "Bills"} · {p.widthMm} mm · {CONNECTION_LABEL[p.connection]}{p.connection === "network" ? ` at ${p.host}:${p.port}` : ""}</div>
                    <div className="small muted">{[p.autoPrint && "prints by itself", p.openDrawer && "opens the cash drawer", p.copies > 1 && `${p.copies} copies`, p.stationId && `station: ${hw.stations.find((s) => s.id === p.stationId)?.name ?? "?"}`].filter(Boolean).join(" · ")}</div>
                  </td>
                  <td className="right">
                    <button className="btn sm" onClick={() => void run(() => printTicket(p, "test", undefined, { ask: true }), `Test sent to ${p.name}.`)}>Test print</button>{" "}
                    {p.openDrawer && <><button className="btn sm" onClick={() => void run(() => openDrawer(p), "Drawer opened.")}>Open drawer</button>{" "}</>}
                    <button className="btn sm" onClick={() => setEdit(p)}>Edit</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!status.data.lanPrinting && !desktop() && <div className="small muted">Network printers need Parosa running on a server inside your restaurant, or the Parosa desktop app on a computer there. Otherwise use USB or Bluetooth from Chrome, or the browser's print window.</div>}
      </div>

      <div className="card pad stack">
        <div className="row between"><h2>Kitchen stations</h2><button className="btn sm" onClick={() => setStationEdit({ id: slugId("station", "s"), name: "", categoryIds: [] })}>Add station</button></div>
        <div className="small muted">Split the kitchen screen and tickets by section, for example a bar that sees only drinks. Open the kitchen screen on each tablet and pick its station.</div>
        {hw.stations.length === 0 ? <span className="small muted">One kitchen for everything.</span> : (
          <table className="data">
            <tbody>
              {hw.stations.map((s) => (
                <tr key={s.id}>
                  <td><b>{s.name}</b><div className="small muted">{s.categoryIds.map((id) => menu.data!.categories.find((c) => c.id === id)?.name).filter(Boolean).join(", ") || "No categories yet"}</div></td>
                  <td className="right"><button className="btn sm" onClick={() => setStationEdit(s)}>Edit</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {edit && (
        <PrinterForm
          p={edit}
          stations={hw.stations}
          lan={status.data.lanPrinting || Boolean(desktop())}
          onClose={() => setEdit(null)}
          onSave={async (p) => { await save({ printers: hw.printers.some((x) => x.id === p.id) ? hw.printers.map((x) => (x.id === p.id ? p : x)) : [...hw.printers, p] }); setEdit(null); }}
          onRemove={async () => { await save({ printers: hw.printers.filter((x) => x.id !== edit.id) }); setEdit(null); }}
        />
      )}
      {stationEdit && (
        <StationForm
          s={stationEdit}
          categories={menu.data.categories}
          onClose={() => setStationEdit(null)}
          onSave={async (s) => { await save({ stations: hw.stations.some((x) => x.id === s.id) ? hw.stations.map((x) => (x.id === s.id ? s : x)) : [...hw.stations, s] }); setStationEdit(null); }}
          onRemove={async () => { await save({ stations: hw.stations.filter((x) => x.id !== stationEdit.id), printers: hw.printers.map((p) => (p.stationId === stationEdit.id ? { ...p, stationId: "" } : p)) }); setStationEdit(null); }}
        />
      )}
    </div>
  );
}

function PrinterForm({ p: init, stations, lan, onClose, onSave, onRemove }: { p: Printer; stations: Station[]; lan: boolean; onClose: () => void; onSave: (p: Printer) => Promise<void>; onRemove: () => Promise<void> }) {
  const [p, setP] = useState(init);
  const [err, setErr] = useState("");
  const set = <K extends keyof Printer>(k: K, v: Printer[K]) => setP({ ...p, [k]: v });
  const connections = PRINTER_CONNECTIONS.filter((c) => c !== "network" || lan || init.connection === "network").filter((c) => c !== "serial" || serialSupported() || init.connection === "serial");
  return (
    <Modal title={init.name ? `Edit ${init.name}` : "Add printer"} onClose={onClose}>
      <form className="stack" onSubmit={async (e: FormEvent) => {
        e.preventDefault();
        setErr("");
        try {
          await onSave(p);
        } catch (e2) {
          setErr((e2 as Error).message);
        }
      }}>
        {err && <div className="error" role="alert">{err}</div>}
        <Field label="Name"><input className="input" value={p.name} onChange={(e) => set("name", e.target.value)} required maxLength={60} placeholder="Counter printer" /></Field>
        <div className="grid g2">
          <Field label="Prints">
            <select className="input" value={p.role} onChange={(e) => set("role", e.target.value as Printer["role"])}>
              <option value="receipt">Bills</option>
              <option value="kitchen">Kitchen tickets</option>
            </select>
          </Field>
          <Field label="Paper width">
            <select className="input" value={p.widthMm} onChange={(e) => set("widthMm", Number(e.target.value) as 58 | 80)}>
              <option value={80}>80 mm</option>
              <option value={58}>58 mm</option>
            </select>
          </Field>
        </div>
        <Field label="Connected">
          <select className="input" value={p.connection} onChange={(e) => set("connection", e.target.value as Printer["connection"])}>
            {connections.map((c) => <option key={c} value={c}>{CONNECTION_LABEL[c]}</option>)}
          </select>
        </Field>
        {p.connection === "network" && (
          <div className="grid g2">
            <Field label="Printer's address" hint="A local address, for example 192.168.1.50"><input className="input" value={p.host} onChange={(e) => set("host", e.target.value.trim())} required inputMode="decimal" /></Field>
            <Field label="Port"><input className="input" type="number" min={9100} max={9109} value={p.port} onChange={(e) => set("port", Number(e.target.value) || 9100)} /></Field>
          </div>
        )}
        {p.role === "kitchen" && stations.length > 0 && (
          <Field label="Station">
            <select className="input" value={p.stationId} onChange={(e) => set("stationId", e.target.value)}>
              <option value="">Every dish</option>
              {stations.map((s) => <option key={s.id} value={s.id}>{s.name} only</option>)}
            </select>
          </Field>
        )}
        <label className="check"><input type="checkbox" checked={p.autoPrint} onChange={(e) => set("autoPrint", e.target.checked)} /> {p.role === "kitchen" ? "Print a ticket for each new POS order" : "Print the bill when payment is taken"}</label>
        {p.role === "receipt" && <label className="check"><input type="checkbox" checked={p.openDrawer} onChange={(e) => set("openDrawer", e.target.checked)} /> A cash drawer is plugged into this printer; open it for cash</label>}
        <Field label="Copies"><input className="input" type="number" min={1} max={3} value={p.copies} onChange={(e) => set("copies", Math.min(3, Math.max(1, Number(e.target.value) || 1)))} /></Field>
        <div className="row between">
          {init.name ? <button type="button" className="btn danger" onClick={() => void onRemove()}>Remove</button> : <span />}
          <button className="btn primary">Save</button>
        </div>
      </form>
    </Modal>
  );
}

function StationForm({ s: init, categories, onClose, onSave, onRemove }: { s: Station; categories: Category[]; onClose: () => void; onSave: (s: Station) => Promise<void>; onRemove: () => Promise<void> }) {
  const [s, setS] = useState(init);
  const [err, setErr] = useState("");
  return (
    <Modal title={init.name ? `Edit ${init.name}` : "Add station"} onClose={onClose}>
      <form className="stack" onSubmit={async (e: FormEvent) => {
        e.preventDefault();
        try {
          await onSave(s);
        } catch (e2) {
          setErr((e2 as Error).message);
        }
      }}>
        {err && <div className="error" role="alert">{err}</div>}
        <Field label="Name"><input className="input" value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} required maxLength={40} placeholder="Bar" /></Field>
        <span className="label">Menu sections it makes</span>
        {categories.map((c) => (
          <label key={c.id} className="check">
            <input type="checkbox" checked={s.categoryIds.includes(c.id)} onChange={(e) => setS({ ...s, categoryIds: e.target.checked ? [...s.categoryIds, c.id] : s.categoryIds.filter((x) => x !== c.id) })} /> {c.name}
          </label>
        ))}
        <div className="row between">
          {init.name ? <button type="button" className="btn danger" onClick={() => void onRemove()}>Remove</button> : <span />}
          <button className="btn primary">Save</button>
        </div>
      </form>
    </Modal>
  );
}
