import { useState, type FormEvent } from "react";
import { api } from "../lib/api";
import { clock } from "../lib/format";
import { Empty, Field, Loading, Modal, useAsync } from "../components/ui";

type Platform = "swiggy" | "zomato";

export interface Channel {
  platform: Platform;
  label: string;
  connected: boolean;
  externalStoreId: string | null;
  isActive: boolean;
  autoAccept: boolean;
  hasApiToken: boolean;
  webhookUrl: string;
}

interface PlatformItem {
  externalItemId: string;
  platformName: string | null;
  menuItemId: string | null;
  menuName: string | null;
}

interface DeliveryEvent {
  id: number;
  platform: Platform;
  direction: "in" | "out";
  kind: string;
  ok: boolean;
  detail: string | null;
  createdAt: string;
  orderNumber: number | null;
}

const KIND: Record<string, string> = {
  "order.placed": "New order",
  "order.cancelled": "Cancelled",
  "rider.assigned": "Rider assigned",
  "rider.arrived": "Rider arrived",
  "order.picked_up": "Picked up",
  "order.delivered": "Delivered",
  accept: "Told: accepted",
  food_ready: "Told: food ready",
  reject: "Told: rejected",
  menu_sync: "Menu sync",
  ignored: "Ignored",
};

export function DeliveryPage() {
  const res = useAsync(() => api<{ mode: "mock" | "live"; channels: Channel[] }>("/api/delivery/channels"), []);
  const events = useAsync(() => api<{ events: DeliveryEvent[] }>("/api/delivery/events"), []);
  const [edit, setEdit] = useState<Channel | null>(null);
  const [secret, setSecret] = useState<{ label: string; value: string } | null>(null);
  const [items, setItems] = useState<Channel | null>(null);
  const [busy, setBusy] = useState("");
  if (!res.data) return <Loading error={res.error} />;
  const refresh = () => { res.reload(); events.reload(); };

  const run = async (key: string, fn: () => Promise<string>) => {
    setBusy(key);
    try {
      alert(await fn());
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBusy("");
      refresh();
    }
  };

  return (
    <div className="stack">
      <div className="page-head"><h1>Delivery</h1></div>
      {res.data.mode === "mock" && (
        <div className="notice small">
          Practice mode: orders and test orders come in for real, but nothing is sent back to Swiggy or Zomato.
          Their partner APIs need the platform's approval; once you have it, your server admin switches delivery sync to live.
        </div>
      )}
      <div className="platform-grid">
        {res.data.channels.map((ch) => (
          <div key={ch.platform} className="card pad stack">
            <div className="row between">
              <h2>{ch.label}</h2>
              <span className={`badge ${ch.connected && ch.isActive ? "paid" : ""}`}>{!ch.connected ? "Not connected" : ch.isActive ? "Taking orders" : "Paused"}</span>
            </div>
            {ch.connected ? (
              <>
                <div className="small">Store id <b>{ch.externalStoreId}</b>{ch.autoAccept ? " · accepts orders by itself" : " · staff accept each order"}</div>
                <div className="small muted">Partner API token {ch.hasApiToken ? "saved" : "not saved"}</div>
                <Field label="Webhook address" hint="Give this to the platform, with the secret you saw when you connected.">
                  <input className="input" readOnly value={ch.webhookUrl} onFocus={(e) => e.currentTarget.select()} />
                </Field>
                <div className="row wrap">
                  <button className="btn sm" onClick={() => setEdit(ch)}>Edit</button>
                  <button className="btn sm" onClick={() => setItems(ch)}>Match dishes</button>
                  <button className="btn sm" disabled={busy === `sync-${ch.platform}`} onClick={() => run(`sync-${ch.platform}`, async () => {
                    const r = await api<{ items: number }>(`/api/delivery/${ch.platform}/menu-sync`, { method: "POST" });
                    return `Sent availability for ${r.items} matched dishes to ${ch.label}.`;
                  })}>Sync availability</button>
                  {res.data!.mode === "mock" && (
                    <button className="btn sm" disabled={busy === `test-${ch.platform}`} onClick={() => run(`test-${ch.platform}`, async () => {
                      await api(`/api/delivery/${ch.platform}/test-order`, { method: "POST" });
                      return `A test ${ch.label} order is on the kitchen screen.`;
                    })}>Send a test order</button>
                  )}
                  <button className="btn sm" onClick={async () => {
                    if (!confirm(`Make a new webhook secret for ${ch.label}? The old one stops working at once.`)) return;
                    const r = await api<{ webhookSecret: string }>(`/api/delivery/channels/${ch.platform}/rotate-secret`, { method: "POST" });
                    setSecret({ label: ch.label, value: r.webhookSecret });
                  }}>New secret</button>
                  <button className="btn sm danger" onClick={async () => {
                    if (!confirm(`Disconnect ${ch.label}? New orders from it will be refused.`)) return;
                    await api(`/api/delivery/channels/${ch.platform}`, { method: "DELETE" });
                    refresh();
                  }}>Disconnect</button>
                </div>
              </>
            ) : (
              <>
                <p className="small muted">Bring {ch.label} orders straight to your kitchen screen, and tell {ch.label} when food is accepted and ready.</p>
                <div><button className="btn primary" onClick={() => setEdit(ch)}>Connect {ch.label}</button></div>
              </>
            )}
          </div>
        ))}
      </div>

      <div className="card pad">
        <h2>Recent activity</h2>
        {!events.data ? <Loading error={events.error} /> : events.data.events.length === 0 ? <Empty>Nothing yet.</Empty> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Time</th><th>Platform</th><th>What</th><th>Order</th><th>Result</th></tr></thead>
              <tbody>
                {events.data.events.map((e) => (
                  <tr key={e.id}>
                    <td className="small muted">{clock(e.createdAt)}</td>
                    <td className="small">{e.platform === "swiggy" ? "Swiggy" : "Zomato"}</td>
                    <td>{KIND[e.kind] ?? e.kind}</td>
                    <td className="small">{e.orderNumber ? `#${e.orderNumber}` : ""}</td>
                    <td className={`small ${e.ok ? "" : "danger-text"}`}>{e.ok ? "OK" : "Failed"}{e.detail ? ` · ${e.detail}` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {edit && <ChannelForm ch={edit} onClose={() => setEdit(null)} onSaved={(s) => { setEdit(null); if (s) setSecret({ label: edit.label, value: s }); refresh(); }} />}
      {items && <ItemMap ch={items} onClose={() => setItems(null)} />}
      {secret && (
        <Modal title={`${secret.label} webhook secret`} onClose={() => setSecret(null)}>
          <div className="stack">
            <p>Copy this now and give it to {secret.label} with the webhook address. It won't be shown again.</p>
            <div className="secret-box">{secret.value}</div>
            <div className="row">
              <button className="btn" onClick={() => navigator.clipboard?.writeText(secret.value)}>Copy</button>
              <button className="btn primary" onClick={() => setSecret(null)}>Done</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ChannelForm({ ch, onClose, onSaved }: { ch: Channel; onClose: () => void; onSaved: (secret: string | null) => void }) {
  const [storeId, setStoreId] = useState(ch.externalStoreId ?? "");
  const [isActive, setActive] = useState(ch.connected ? ch.isActive : true);
  const [autoAccept, setAuto] = useState(ch.autoAccept);
  const [token, setToken] = useState("");
  const [err, setErr] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr("");
    try {
      const r = await api<{ webhookSecret: string | null }>(`/api/delivery/channels/${ch.platform}`, {
        method: "PUT",
        body: { externalStoreId: storeId.trim(), isActive, autoAccept, ...(token ? { apiToken: token } : {}) },
      });
      onSaved(r.webhookSecret);
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  };
  return (
    <Modal title={ch.connected ? `${ch.label} settings` : `Connect ${ch.label}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label={`${ch.label} store id`} hint="Your outlet or restaurant id on the platform.">
          <input className="input" value={storeId} onChange={(e) => setStoreId(e.target.value)} required maxLength={80} />
        </Field>
        <label className="check"><input type="checkbox" checked={isActive} onChange={(e) => setActive(e.target.checked)} /> Take orders from {ch.label}</label>
        <label className="check"><input type="checkbox" checked={autoAccept} onChange={(e) => setAuto(e.target.checked)} /> Accept new orders by themselves</label>
        <Field label="Partner API token" hint={ch.hasApiToken ? "Saved. Leave empty to keep it." : "From the platform, once they approve you as a partner. You can add it later."}>
          <input className="input" type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" maxLength={500} />
        </Field>
        {err && <div className="error">{err}</div>}
        <div className="row"><button className="btn primary" type="submit">Save</button><button className="btn" type="button" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

function ItemMap({ ch, onClose }: { ch: Channel; onClose: () => void }) {
  const items = useAsync(() => api<{ items: PlatformItem[] }>(`/api/delivery/${ch.platform}/items`), [ch.platform]);
  const menu = useAsync(() => api<{ items: { id: string; name: string }[] }>("/api/menu"), []);
  const set = async (externalItemId: string, menuItemId: string) => {
    await api(`/api/delivery/${ch.platform}/items`, { method: "PUT", body: { externalItemId, menuItemId: menuItemId || null } });
    items.reload();
  };
  return (
    <Modal title={`Match ${ch.label} dishes`} onClose={onClose}>
      {!items.data || !menu.data ? <Loading error={items.error ?? menu.error} /> : items.data.items.length === 0 ? (
        <Empty>Dishes show up here after the first {ch.label} order. Dishes with the same name as yours match by themselves.</Empty>
      ) : (
        <table className="data">
          <thead><tr><th>On {ch.label}</th><th>Your dish</th></tr></thead>
          <tbody>
            {items.data.items.map((i) => (
              <tr key={i.externalItemId}>
                <td>{i.platformName ?? i.externalItemId}<div className="small muted">{i.externalItemId}</div></td>
                <td>
                  <select className="input" aria-label={`Dish for ${i.platformName ?? i.externalItemId}`} value={i.menuItemId ?? ""} onChange={(e) => set(i.externalItemId, e.target.value)}>
                    <option value="">Not matched</option>
                    {menu.data!.items.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}
