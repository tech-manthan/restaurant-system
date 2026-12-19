import { useEffect, useState, type FormEvent } from "react";
import type { Role, TenantSettings } from "@parosa/shared";
import { api } from "../lib/api";
import { inr, pct, ROLE_LABEL } from "../lib/format";
import type { ModuleInfo } from "../lib/types";
import { useSession } from "../session";
import { Empty, Field, Loading, Modal, useAsync } from "../components/ui";

interface TenantAdmin {
  id: string;
  slug: string;
  name: string;
  plan: string;
  settings: TenantSettings;
  modules: ModuleInfo[];
  payments: { mode: "mock" | "razorpay"; razorpayKeyId: string | null; webhookConfigured: boolean; usingPlatformKeys: boolean; webhookUrl: string };
}

type Tab = "general" | "tax" | "ordering" | "reservations" | "modules" | "payments" | "staff" | "guests";

export function SettingsPage() {
  const { can, has, refresh } = useSession();
  const res = useAsync(() => api<TenantAdmin>("/api/tenant"), []);
  const [tab, setTab] = useState<Tab>("general");
  if (!res.data) return <Loading error={res.error} />;
  const t = res.data;
  const reload = async () => {
    await res.reload();
    await refresh();
  };
  const tabs: [Tab, string, boolean][] = [
    ["general", "Restaurant & branding", true],
    ["tax", "GST & invoices", true],
    ["ordering", "Ordering", true],
    ["reservations", "Bookings", has("reservations")],
    ["guests", "Guests & staff", has("loyalty") || has("feedback") || has("whatsapp_bills") || has("staff_shifts")],
    ["modules", "Modules", true],
    ["payments", "Payments", can()],
    ["staff", "Staff", has("staff")],
  ];
  return (
    <div className="stack">
      <div className="page-head"><h1>Settings</h1><span className="small muted">Plan: {t.plan}</span></div>
      <div className="tabs" role="tablist">
        {tabs.filter(([, , show]) => show).map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>
      {tab === "general" && <GeneralTab t={t} onSaved={reload} />}
      {tab === "tax" && <TaxTab t={t} onSaved={reload} />}
      {tab === "ordering" && <OrderingTab t={t} onSaved={reload} />}
      {tab === "reservations" && <ReservationsTab t={t} onSaved={reload} />}
      {tab === "guests" && <GuestsTab t={t} onSaved={reload} />}
      {tab === "modules" && <ModulesTab t={t} onSaved={reload} />}
      {tab === "payments" && <PaymentsTab t={t} onSaved={reload} />}
      {tab === "staff" && <StaffTab />}
    </div>
  );
}

function useSaver(onSaved: () => Promise<void>) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(fn: () => Promise<unknown>, okText = "Saved") {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      await onSaved();
      setMsg({ ok: true, text: okText });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  const banner = msg && <div className={msg.ok ? "success" : "error"} role="status">{msg.text}</div>;
  return { save, busy, banner };
}

const patchSettings = (settings: Record<string, unknown>, name?: string) => api("/api/tenant", { method: "PATCH", body: { settings, name } });

function GeneralTab({ t, onSaved }: { t: TenantAdmin; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(t.name);
  const [b, setB] = useState(t.settings.branding);
  const { save, busy, banner } = useSaver(onSaved);
  return (
    <form className="card pad stack" style={{ maxWidth: 640 }} onSubmit={(e: FormEvent) => { e.preventDefault(); void save(() => patchSettings({ branding: b }, name)); }}>
      {banner}
      <Field label="Restaurant name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} /></Field>
      <Field label="Name shown to guests" hint="Leave empty to use the restaurant name"><input className="input" value={b.displayName ?? ""} onChange={(e) => setB({ ...b, displayName: e.target.value })} /></Field>
      <Field label="Tagline"><input className="input" value={b.tagline ?? ""} onChange={(e) => setB({ ...b, tagline: e.target.value })} placeholder="Home-style South Indian since 1998" /></Field>
      <Field label="Brand colour">
        <div className="row">
          <input type="color" value={b.primaryColor} onChange={(e) => setB({ ...b, primaryColor: e.target.value })} aria-label="Brand colour" style={{ width: 48, height: 40, border: "none", background: "none" }} />
          <input className="input" style={{ maxWidth: 140 }} value={b.primaryColor} onChange={(e) => setB({ ...b, primaryColor: e.target.value })} pattern="#[0-9a-fA-F]{6}" />
        </div>
      </Field>
      <Field label="Logo link" hint="Optional link to a square logo image"><input className="input" type="url" value={b.logoUrl ?? ""} onChange={(e) => setB({ ...b, logoUrl: e.target.value })} placeholder="https://" /></Field>
      <Field label="Cover photo link" hint="Optional banner shown on the guest menu"><input className="input" type="url" value={b.coverUrl ?? ""} onChange={(e) => setB({ ...b, coverUrl: e.target.value })} placeholder="https://" /></Field>
      <div className="small muted">Guest menu address: <a href={`/r/${t.slug}`} target="_blank" rel="noreferrer">{location.origin}/r/{t.slug}</a></div>
      <div><button className="btn primary" disabled={busy}>Save</button></div>
    </form>
  );
}

function TaxTab({ t, onSaved }: { t: TenantAdmin; onSaved: () => Promise<void> }) {
  const [tax, setTax] = useState(t.settings.tax);
  const [inv, setInv] = useState(t.settings.invoice);
  const { save, busy, banner } = useSaver(onSaved);
  return (
    <form className="card pad stack" style={{ maxWidth: 640 }} onSubmit={(e: FormEvent) => { e.preventDefault(); void save(() => patchSettings({ tax, invoice: inv })); }}>
      {banner}
      <label className="check"><input type="checkbox" checked={tax.gstRegistered} onChange={(e) => setTax({ ...tax, gstRegistered: e.target.checked })} /> We're registered for GST</label>
      {tax.gstRegistered && (
        <div className="grid g2">
          <Field label="GSTIN"><input className="input" value={tax.gstin ?? ""} onChange={(e) => setTax({ ...tax, gstin: e.target.value.toUpperCase() })} maxLength={15} placeholder="29ABCDE1234F1Z5" /></Field>
          <Field label="State code" hint="First two digits of your GSTIN"><input className="input" value={tax.stateCode ?? ""} onChange={(e) => setTax({ ...tax, stateCode: e.target.value })} maxLength={2} /></Field>
        </div>
      )}
      <Field label="Legal business name"><input className="input" value={tax.legalName ?? ""} onChange={(e) => setTax({ ...tax, legalName: e.target.value })} /></Field>
      <Field label="Address on invoices"><textarea className="input" value={tax.address ?? ""} onChange={(e) => setTax({ ...tax, address: e.target.value })} /></Field>
      <Field label="Default GST rate" hint="Most restaurants charge 5%. Dishes can override this.">
        <select className="input" value={tax.defaultRateBp} onChange={(e) => setTax({ ...tax, defaultRateBp: Number(e.target.value) })}>
          {[0, 500, 1200, 1800].map((r) => <option key={r} value={r}>{pct(r)}</option>)}
        </select>
      </Field>
      <label className="check"><input type="checkbox" checked={tax.pricesIncludeTax} onChange={(e) => setTax({ ...tax, pricesIncludeTax: e.target.checked })} /> Menu prices already include GST</label>
      <label className="check"><input type="checkbox" checked={tax.roundToRupee} onChange={(e) => setTax({ ...tax, roundToRupee: e.target.checked })} /> Round bills to the nearest rupee</label>
      <div className="grid g2">
        <Field label="Invoice number prefix" hint="Numbers look like INV/2026-27/0001"><input className="input" value={inv.prefix} onChange={(e) => setInv({ ...inv, prefix: e.target.value.toUpperCase() })} maxLength={6} /></Field>
      </div>
      <Field label="Invoice footer"><input className="input" value={inv.footer ?? ""} onChange={(e) => setInv({ ...inv, footer: e.target.value })} placeholder="Thank you, visit again!" /></Field>
      <div><button className="btn primary" disabled={busy}>Save</button></div>
    </form>
  );
}

function ReservationsTab({ t, onSaved }: { t: TenantAdmin; onSaved: () => Promise<void> }) {
  const [r, setR] = useState(t.settings.reservations);
  const { save, busy, banner } = useSaver(onSaved);
  const num = (v: string, min: number) => Math.max(min, Math.round(Number(v) || min));
  return (
    <form className="card pad stack" style={{ maxWidth: 640 }} onSubmit={(e: FormEvent) => { e.preventDefault(); void save(() => patchSettings({ reservations: r })); }}>
      {banner}
      <label className="check"><input type="checkbox" checked={r.allowOnline} onChange={(e) => setR({ ...r, allowOnline: e.target.checked })} /> Let guests request a table online</label>
      {r.allowOnline && <div className="small muted">Guests book at <a href={`/r/${t.slug}/book`} target="_blank" rel="noreferrer">{location.origin}/r/{t.slug}/book</a>. Each request waits for you to confirm it.</div>}
      <div className="grid g2">
        <Field label="Largest group online"><input className="input" type="number" min={1} max={100} value={r.maxPartySize} onChange={(e) => setR({ ...r, maxPartySize: num(e.target.value, 1) })} /></Field>
        <Field label="Usual table time (minutes)"><input className="input" type="number" min={15} max={600} step={15} value={r.durationMin} onChange={(e) => setR({ ...r, durationMin: num(e.target.value, 15) })} /></Field>
        <Field label="How many days ahead"><input className="input" type="number" min={1} max={365} value={r.maxDaysAhead} onChange={(e) => setR({ ...r, maxDaysAhead: num(e.target.value, 1) })} /></Field>
      </div>
      <div><button className="btn primary" disabled={busy}>Save</button></div>
    </form>
  );
}

function GuestsTab({ t, onSaved }: { t: TenantAdmin; onSaved: () => Promise<void> }) {
  const { has } = useSession();
  const [loyalty, setLoyalty] = useState(t.settings.loyalty);
  const [feedback, setFeedback] = useState(t.settings.feedback);
  const [whatsapp, setWhatsapp] = useState(t.settings.whatsapp);
  const [tips, setTips] = useState(t.settings.tips);
  const { save, busy, banner } = useSaver(onSaved);
  const num = (v: string, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number(v) || 0)));
  const body: Record<string, unknown> = {};
  if (has("loyalty")) body.loyalty = loyalty;
  if (has("feedback")) body.feedback = feedback;
  if (has("whatsapp_bills")) body.whatsapp = whatsapp;
  if (has("staff_shifts")) body.tips = tips;
  const ROLES_IN_POOL = ["manager", "cashier", "kitchen", "waiter"] as const;
  return (
    <form className="card pad stack" style={{ maxWidth: 680 }} onSubmit={(e: FormEvent) => { e.preventDefault(); void save(() => patchSettings(body)); }}>
      {banner}
      {has("loyalty") && (
        <fieldset className="stack">
          <legend><b>Loyalty points</b></legend>
          <div className="grid g2">
            <Field label="Points for every ₹100 paid"><input className="input" type="number" min={0} max={1000} value={loyalty.pointsPer100} onChange={(e) => setLoyalty({ ...loyalty, pointsPer100: num(e.target.value, 0, 1000) })} /></Field>
            <Field label="One point is worth (paise)" hint={`${loyalty.pointValuePaise} paise = ${inr(loyalty.pointValuePaise)}`}><input className="input" type="number" min={1} max={10000} value={loyalty.pointValuePaise} onChange={(e) => setLoyalty({ ...loyalty, pointValuePaise: num(e.target.value, 1, 10000) })} /></Field>
            <Field label="Fewest points used at once"><input className="input" type="number" min={0} max={100000} value={loyalty.minRedeemPoints} onChange={(e) => setLoyalty({ ...loyalty, minRedeemPoints: num(e.target.value, 0, 100000) })} /></Field>
            <Field label="Most of a bill points can pay (%)"><input className="input" type="number" min={0} max={100} value={loyalty.maxRedeemBp / 100} onChange={(e) => setLoyalty({ ...loyalty, maxRedeemBp: num(e.target.value, 0, 100) * 100 })} /></Field>
          </div>
          <div className="small muted">Guests earn points when a bill with their phone number is paid. Only staff can use points on a bill, so check it's really the guest.</div>
        </fieldset>
      )}
      {has("feedback") && (
        <Field label="Review page for happy guests" hint="Shown to guests who give 4 or 5 stars, for example your Google review link. Must start with https://">
          <input className="input" type="url" placeholder="https://" value={feedback.reviewUrl} onChange={(e) => setFeedback({ reviewUrl: e.target.value.trim() })} />
        </Field>
      )}
      {has("whatsapp_bills") && (
        <Field label="Sending WhatsApp bills">
          <select className="input" value={whatsapp.mode} onChange={(e) => setWhatsapp({ mode: e.target.value as "link" | "cloud" })}>
            <option value="link">Open WhatsApp on this device with the message ready</option>
            <option value="cloud">Send from the server (needs WhatsApp Business Cloud set up on the server)</option>
          </select>
        </Field>
      )}
      {has("staff_shifts") && (
        <fieldset className="stack">
          <legend><b>Tip pool</b></legend>
          <Field label="Share tips">
            <select className="input" value={tips.pool} onChange={(e) => setTips({ ...tips, pool: e.target.value as "hours" | "equal" })}>
              <option value="hours">By hours worked</option>
              <option value="equal">Equally between everyone who worked</option>
            </select>
          </Field>
          <div className="row" style={{ flexWrap: "wrap" }}>
            {ROLES_IN_POOL.map((role) => (
              <label key={role} className="check">
                <input type="checkbox" checked={tips.roles.includes(role)} onChange={(e) => setTips({ ...tips, roles: e.target.checked ? [...tips.roles, role] : tips.roles.filter((x) => x !== role) })} /> {ROLE_LABEL[role]}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div><button className="btn primary" disabled={busy}>Save</button></div>
    </form>
  );
}

function OrderingTab({ t, onSaved }: { t: TenantAdmin; onSaved: () => Promise<void> }) {
  const [o, setO] = useState(t.settings.ordering);
  const [d, setD] = useState(t.settings.delivery);
  const [off, setOff] = useState(t.settings.offline);
  const { save, busy, banner } = useSaver(onSaved);
  const online = t.modules.find((m) => m.key === "online_payments")?.enabled;
  const delivery = t.modules.find((m) => m.key === "delivery_sync")?.enabled;
  const offline = t.modules.find((m) => m.key === "offline_billing")?.enabled;
  const hours = (v: string, def: number) => Math.min(72, Math.max(1, Math.round(Number(v) || def)));
  return (
    <form className="card pad stack" style={{ maxWidth: 640 }} onSubmit={(e: FormEvent) => { e.preventDefault(); void save(() => patchSettings({ ordering: o, ...(delivery ? { delivery: d } : {}), ...(offline ? { offline: off } : {}) })); }}>
      {banner}
      <label className="check"><input type="checkbox" checked={o.acceptingOrders} onChange={(e) => setO({ ...o, acceptingOrders: e.target.checked })} /> Take QR orders now</label>
      <label className="check"><input type="checkbox" checked={o.allowPayLater} onChange={(e) => setO({ ...o, allowPayLater: e.target.checked })} /> Guests can pay at the counter after eating</label>
      <label className="check">
        <input type="checkbox" checked={o.requirePrepay} disabled={!online} onChange={(e) => setO({ ...o, requirePrepay: e.target.checked })} /> Guests must pay online before the kitchen sees the order
      </label>
      {!online && <div className="small muted">Turn on the Online payments module to take UPI and card payments on the QR menu.</div>}
      {delivery && (
        <fieldset className="stack">
          <legend><b>Delivery orders</b></legend>
          <label className="check"><input type="checkbox" checked={d.platformPaysGst} onChange={(e) => setD({ ...d, platformPaysGst: e.target.checked })} /> Swiggy and Zomato pay the GST on delivery orders</label>
          <div className="small muted">Under GST section 9(5) the delivery platform collects and pays the 5% on restaurant orders it delivers, so these bills carry no tax. Untick only if your accountant says otherwise.</div>
          <Field label="Usual cooking time (minutes)">
            <input className="input" type="number" min={5} max={120} value={d.defaultPrepMinutes} onChange={(e) => setD({ ...d, defaultPrepMinutes: Math.min(120, Math.max(5, Math.round(Number(e.target.value) || 20))) })} />
          </Field>
        </fieldset>
      )}
      {offline && (
        <fieldset className="stack">
          <legend><b>Offline bills</b></legend>
          <Field label="A till can bill offline for (hours)" hint="Counted from when it was last online. Bills outside this wait for a manager.">
            <input className="input" type="number" min={1} max={72} value={off.passHours} onChange={(e) => setOff({ ...off, passHours: hours(e.target.value, 24) })} />
          </Field>
          <Field label="Bills synced later than this wait for a manager (hours)">
            <input className="input" type="number" min={1} max={72} value={off.reviewAfterHours} onChange={(e) => setOff({ ...off, reviewAfterHours: hours(e.target.value, 4) })} />
          </Field>
        </fieldset>
      )}
      <div><button className="btn primary" disabled={busy}>Save</button></div>
    </form>
  );
}

function ModulesTab({ t, onSaved }: { t: TenantAdmin; onSaved: () => Promise<void> }) {
  const { can } = useSession();
  const owner = can();
  const { save, busy, banner } = useSaver(onSaved);
  const available = t.modules.filter((m) => m.status === "available");
  const planned = t.modules.filter((m) => m.status === "planned");
  return (
    <div className="stack">
      {banner}
      {!owner && <div className="notice">Only the owner can turn modules on or off.</div>}
      <div className="card">
        <table className="data">
          <tbody>
            {available.map((m) => (
              <tr key={m.key}>
                <td><b>{m.name}</b><div className="small muted">{m.description}</div></td>
                <td className="right" style={{ width: 160 }}>
                  {m.allowed ? (
                    <label className="check" style={{ justifyContent: "flex-end" }}>
                      <input type="checkbox" checked={m.on} disabled={!owner || busy} onChange={(e) => save(() => api("/api/tenant/modules", { method: "PATCH", body: { [m.key]: e.target.checked } }), `${m.name} turned ${e.target.checked ? "on" : "off"}`)} />
                      {m.on ? "On" : "Off"}
                    </label>
                  ) : (
                    <span className="badge">Not in your plan</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h2>Coming soon</h2>
      <div className="grid g2">
        {planned.map((m) => (
          <div key={m.key} className="card pad"><b>{m.name}</b><div className="small muted">{m.description}</div></div>
        ))}
      </div>
    </div>
  );
}

function PaymentsTab({ t, onSaved }: { t: TenantAdmin; onSaved: () => Promise<void> }) {
  const p = t.payments;
  const [keyId, setKeyId] = useState("");
  const [keySecret, setKeySecret] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const { save, busy, banner } = useSaver(onSaved);
  useEffect(() => {
    setKeySecret("");
    setWebhookSecret("");
  }, [p.razorpayKeyId]);
  return (
    <div className="stack" style={{ maxWidth: 640 }}>
      {banner}
      {p.mode === "mock" && (
        <div className="notice">This server runs payments in test mode. Guests see a simulated checkout and no money moves. Set PAYMENTS_MODE=razorpay on the server to use Razorpay.</div>
      )}
      <div className="card pad stack">
        <h2>Razorpay account</h2>
        {p.razorpayKeyId ? (
          <div className="row between">
            <span>Connected key: <b>{p.razorpayKeyId}</b>{p.webhookConfigured ? " · webhook secret saved" : ""}</span>
            <button className="btn danger sm" disabled={busy} onClick={() => confirm("Remove these Razorpay keys?") && save(() => api("/api/tenant/payment-keys", { method: "DELETE" }), "Keys removed")}>Remove</button>
          </div>
        ) : (
          <div className="small muted">{p.usingPlatformKeys ? "Payments go through the platform's Razorpay account. Add your own keys to receive money directly." : "No Razorpay keys yet."}</div>
        )}
        <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void save(() => api("/api/tenant/payment-keys", { method: "PUT", body: { keyId: keyId.trim(), keySecret, webhookSecret: webhookSecret || undefined } }), "Keys saved"); }}>
          <Field label="Key id" hint="From Razorpay Dashboard › Account & Settings › API keys. Test keys start with rzp_test_."><input className="input" value={keyId} onChange={(e) => setKeyId(e.target.value)} placeholder="rzp_test_…" required autoComplete="off" /></Field>
          <Field label="Key secret" hint="Stored encrypted. It's never shown again."><input className="input" type="password" value={keySecret} onChange={(e) => setKeySecret(e.target.value)} required autoComplete="new-password" /></Field>
          <Field label="Webhook secret (optional)"><input className="input" type="password" value={webhookSecret} onChange={(e) => setWebhookSecret(e.target.value)} autoComplete="new-password" /></Field>
          <div className="small muted">Webhook address for Razorpay: <code>{location.origin}{p.webhookUrl}</code> with events payment.captured, order.paid and payment.failed.</div>
          <div><button className="btn primary" disabled={busy}>Save keys</button></div>
        </form>
      </div>
    </div>
  );
}

interface StaffRow { id: string; email: string; name: string; role: Role; is_active: boolean }

function StaffTab() {
  const { me, can } = useSession();
  const res = useAsync(() => api<{ staff: StaffRow[] }>("/api/staff"), []);
  const [edit, setEdit] = useState<Partial<StaffRow> | null>(null);
  if (!res.data) return <Loading error={res.error} />;
  return (
    <div className="stack">
      <div className="row between">
        <span className="muted small">Each person signs in with their own email. Roles decide what they can see.</span>
        <button className="btn primary" onClick={() => setEdit({ role: "cashier" })}>Add staff</button>
      </div>
      <div className="card">
        {res.data.staff.length === 0 ? <Empty>No staff yet.</Empty> : (
          <table className="data">
            <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th /></tr></thead>
            <tbody>
              {res.data.staff.map((s) => (
                <tr key={s.id}>
                  <td>{s.name}{s.id === me?.user.id && <span className="muted small"> (you)</span>}</td>
                  <td className="small">{s.email}</td>
                  <td>{ROLE_LABEL[s.role]}</td>
                  <td>{s.is_active ? "Active" : <span className="muted">Turned off</span>}</td>
                  <td className="right">{s.id !== me?.user.id && (s.role !== "owner" || can()) && <button className="btn sm" onClick={() => setEdit(s)}>Edit</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {edit && <StaffForm s={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void res.reload(); }} />}
    </div>
  );
}

function StaffForm({ s, onClose, onSaved }: { s: Partial<StaffRow>; onClose: () => void; onSaved: () => void }) {
  const { can } = useSession();
  const [name, setName] = useState(s.name ?? "");
  const [email, setEmail] = useState(s.email ?? "");
  const [role, setRole] = useState<Role>(s.role ?? "cashier");
  const [password, setPassword] = useState("");
  const [isActive, setActive] = useState(s.is_active ?? true);
  const [error, setError] = useState<string | null>(null);
  const roles: Role[] = can() ? ["owner", "manager", "cashier", "kitchen", "waiter"] : ["manager", "cashier", "kitchen", "waiter"];
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      if (s.id) await api(`/api/staff/${s.id}`, { method: "PATCH", body: { name, role, isActive, ...(password ? { password } : {}) } });
      else await api("/api/staff", { body: { name, email, role, password }, ok: `${name} added` });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <Modal title={s.id ? `Edit ${s.name}` : "Add staff"} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        {error && <div className="error" role="alert">{error}</div>}
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required /></Field>
        {!s.id && <Field label="Email"><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="off" /></Field>}
        <Field label="Role">
          <select className="input" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {roles.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
        </Field>
        <Field label={s.id ? "New password (optional)" : "Password"} hint="At least 8 characters. Share it with them in person.">
          <input className="input" type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required={!s.id} autoComplete="new-password" />
        </Field>
        {s.id && <label className="check"><input type="checkbox" checked={isActive} onChange={(e) => setActive(e.target.checked)} /> Can sign in</label>}
        <div><button className="btn primary">Save</button></div>
      </form>
    </Modal>
  );
}
