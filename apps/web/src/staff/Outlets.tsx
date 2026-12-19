import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { inr, today } from "../lib/format";
import type { Category, MenuItem } from "../lib/types";
import { useSession } from "../session";
import { Empty, Field, Loading, Modal, Veg, useAsync } from "../components/ui";
import { CategoryForm, ItemForm, toDraft, type Draft } from "./Menu";

interface Outlet { id: string; slug: string; name: string; status: string; isCurrent: boolean }
interface OrgView { org: { id: string; name: string; isAdmin: boolean } | null; outlets: Outlet[] }
interface Summary {
  totals: { outlets: number; orders: number; salesPaise: number; avgBillPaise: number };
  outlets: { id: string; name: string; slug: string; orders: number; cancelled: number; salesPaise: number; avgBillPaise: number; openOrders: number; lowStock: number; isCurrent: boolean }[];
  topDishes: { name: string; qty: number; amountPaise: number; outlets: number }[];
}

type Tab = "overview" | "outlets" | "menu";

export function OutletsPage() {
  const res = useAsync(() => api<OrgView>("/api/org"), []);
  const [tab, setTab] = useState<Tab>("overview");
  if (!res.data) return <Loading error={res.error} />;
  if (!res.data.org) return <StartGroup onDone={res.reload} />;
  if (!res.data.org.isAdmin)
    return (
      <div className="stack">
        <Empty>This restaurant is part of {res.data.org.name}. Only the group's owner can see all outlets.</Empty>
        <div>
          <button className="btn danger" onClick={() => {
            if (!confirm(`Take this restaurant out of ${res.data!.org!.name}? The group's owners will no longer be able to sign in here.`)) return;
            void api("/api/org/leave", { body: {}, ok: "This restaurant has left the group" }).then(() => res.reload(), (e: Error) => alert(e.message));
          }}>Leave the group</button>
        </div>
      </div>
    );
  const org = res.data.org;
  return (
    <div className="stack">
      <div className="page-head"><h1>{org.name}</h1></div>
      <div className="tabs">
        <button className={tab === "overview" ? "on" : ""} onClick={() => setTab("overview")}>Overview</button>
        <button className={tab === "outlets" ? "on" : ""} onClick={() => setTab("outlets")}>Outlets</button>
        <button className={tab === "menu" ? "on" : ""} onClick={() => setTab("menu")}>Central menu</button>
      </div>
      {tab === "overview" && <Overview />}
      {tab === "outlets" && <OutletList outlets={res.data.outlets} onChanged={res.reload} />}
      {tab === "menu" && <CentralMenu outlets={res.data.outlets} />}
    </div>
  );
}

function StartGroup({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const run = async (fn: () => Promise<unknown>) => {
    setErr("");
    try {
      await fn();
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div className="stack" style={{ maxWidth: 560 }}>
      <h1>Outlets</h1>
      <p>Run several restaurants from one login: see sales across them, and keep one menu for all.</p>
      {err && <div className="error" role="alert">{err}</div>}
      <form className="card pad stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void run(() => api("/api/org", { body: { name }, ok: "Group created" })); }}>
        <Field label="Name of your group" hint="This restaurant becomes its first outlet."><input className="input" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} /></Field>
        <div><button className="btn primary">Start a group</button></div>
      </form>
      <form className="card pad stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void run(() => api("/api/org/join", { body: { code: code.trim() }, ok: "Joined the group" })); }}>
        <Field label="Or join a group with a code" hint="The group's owner can make one for you. Joining gives them owner access to this restaurant.">
          <input className="input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="PJ-..." required />
        </Field>
        <div><button className="btn">Join group</button></div>
      </form>
    </div>
  );
}

function Overview() {
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const s = useAsync(() => api<Summary>(`/api/org/summary?from=${from}&to=${to}`), [from, to]);
  return (
    <div className="stack">
      <div className="row wrap">
        <Field label="From"><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      {!s.data ? <Loading error={s.error} /> : (
        <>
          <div className="grid g4">
            <div className="card stat"><span className="muted small">Sales</span><div className="v">{inr(s.data.totals.salesPaise)}</div></div>
            <div className="card stat"><span className="muted small">Orders</span><div className="v">{s.data.totals.orders}</div></div>
            <div className="card stat"><span className="muted small">Average bill</span><div className="v">{inr(s.data.totals.avgBillPaise)}</div></div>
            <div className="card stat"><span className="muted small">Outlets</span><div className="v">{s.data.totals.outlets}</div></div>
          </div>
          <div className="card table-wrap">
            <table className="data">
              <thead><tr><th>Outlet</th><th className="right">Sales</th><th className="right">Orders</th><th className="right">Avg bill</th><th className="right">Open now</th><th className="right">Low stock</th></tr></thead>
              <tbody>
                {s.data.outlets.map((o) => (
                  <tr key={o.id}>
                    <td><b>{o.name}</b>{o.isCurrent && <span className="small muted"> (you're here)</span>}</td>
                    <td className="right num">{inr(o.salesPaise)}</td>
                    <td className="right num">{o.orders}{o.cancelled ? <span className="small muted"> ({o.cancelled} cancelled)</span> : null}</td>
                    <td className="right num">{inr(o.avgBillPaise)}</td>
                    <td className="right num">{o.openOrders}</td>
                    <td className={`right num ${o.lowStock ? "danger-text" : ""}`}>{o.lowStock}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card pad">
            <h2>Top dishes across outlets</h2>
            {s.data.topDishes.length === 0 ? <Empty>No paid orders in these dates.</Empty> : (
              <table className="data">
                <tbody>
                  {s.data.topDishes.map((d) => (
                    <tr key={d.name}><td>{d.name}</td><td className="right num">{d.qty} sold</td><td className="right num">{inr(d.amountPaise)}</td><td className="small muted right">{d.outlets} outlet{d.outlets === 1 ? "" : "s"}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function OutletList({ outlets, onChanged }: { outlets: Outlet[]; onChanged: () => void }) {
  const { signIn } = useSession();
  const nav = useNavigate();
  const [adding, setAdding] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const switchTo = async (o: Outlet) => {
    const r = await api<{ token: string }>(`/api/org/switch/${o.id}`, { method: "POST" });
    await signIn(r.token);
    nav("/app");
  };
  const remove = async (o: Outlet) => {
    if (!confirm(`Take ${o.name} out of the group? It keeps running on its own, and you lose access to it from here.`)) return;
    try {
      await api(`/api/org/outlets/${o.id}`, { method: "DELETE" });
      onChanged();
    } catch (e) {
      alert((e as Error).message);
    }
  };
  return (
    <div className="stack">
      <div className="row wrap">
        <button className="btn primary" onClick={() => setAdding(true)}>Open a new outlet</button>
        <button className="btn" onClick={async () => setCode((await api<{ code: string }>("/api/org/join-codes", { method: "POST" })).code)}>Bring in an existing restaurant</button>
      </div>
      <div className="card table-wrap">
        <table className="data">
          <tbody>
            {outlets.map((o) => (
              <tr key={o.id}>
                <td><b>{o.name}</b><div className="small muted">/{o.slug}</div></td>
                <td className="right">
                  {o.isCurrent ? <span className="small muted">You're here</span> : (
                    <>
                      <button className="btn sm" onClick={() => void switchTo(o)}>Switch to it</button>{" "}
                      <button className="btn sm danger" onClick={() => void remove(o)}>Remove</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {adding && <NewOutlet onClose={() => setAdding(false)} onDone={() => { setAdding(false); onChanged(); }} />}
      {code && (
        <Modal title="Join code" onClose={() => setCode(null)}>
          <div className="stack">
            <p>Give this code to the other restaurant's owner. They enter it under Outlets in their Parosa. It works once, for 7 days.</p>
            <div className="secret-box">{code}</div>
            <p className="small muted">Joining gives you owner access to their restaurant, so share it only with them.</p>
            <button className="btn primary" onClick={() => setCode(null)}>Done</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function NewOutlet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [restaurantName, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [copySettings, setCopy] = useState(true);
  const [err, setErr] = useState("");
  return (
    <Modal title="Open a new outlet" onClose={onClose}>
      <form className="stack" onSubmit={async (e: FormEvent) => {
        e.preventDefault();
        setErr("");
        try {
          await api("/api/org/outlets", { body: { restaurantName, slug, copySettings }, ok: "Outlet added" });
          onDone();
        } catch (e2) {
          setErr((e2 as Error).message);
        }
      }}>
        {err && <div className="error" role="alert">{err}</div>}
        <Field label="Outlet name"><input className="input" value={restaurantName} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} /></Field>
        <Field label="Web address" hint="Guests reach its menu at /r/ and this."><input className="input" value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} required pattern="[a-z0-9][a-z0-9-]{1,38}[a-z0-9]" /></Field>
        <label className="check"><input type="checkbox" checked={copySettings} onChange={(e) => setCopy(e.target.checked)} /> Copy tax, invoice and branding settings from this outlet</label>
        <p className="small muted">You sign in there with the same email and password. Push the central menu to fill its menu.</p>
        <div><button className="btn primary">Open outlet</button></div>
      </form>
    </Modal>
  );
}

function CentralMenu({ outlets }: { outlets: Outlet[] }) {
  const { me } = useSession();
  const menu = useAsync(() => api<{ categories: Category[]; items: MenuItem[] }>("/api/org/menu"), []);
  const [edit, setEdit] = useState<Draft | null>(null);
  const [catEdit, setCatEdit] = useState<Partial<Category> | null>(null);
  const [push, setPush] = useState(false);
  if (!menu.data) return <Loading error={menu.error} />;
  const { categories, items } = menu.data;
  const defRate = me!.tenant.settings.tax.defaultRateBp;
  const reload = () => void menu.reload();
  return (
    <div className="stack">
      <div className="row wrap">
        <button className="btn primary" onClick={() => setEdit({ categoryId: categories[0]?.id ?? null, name: "", description: "", pricePaise: 0, taxRateBp: null, isVeg: true, isAvailable: true, imageUrl: "", sort: 0, addons: [] })}>Add dish</button>
        <button className="btn" onClick={() => setCatEdit({})}>Add category</button>
        <button className="btn" disabled={!items.length} onClick={() => setPush(true)}>Send to outlets</button>
        {items.length === 0 && (
          <button className="btn" onClick={async () => {
            try {
              const r = await api<{ items: number }>("/api/org/menu/import", { method: "POST" });
              alert(`Copied ${r.items} dishes from this outlet.`);
              reload();
            } catch (e) {
              alert((e as Error).message);
            }
          }}>Start from this outlet's menu</button>
        )}
      </div>
      <p className="small muted">Outlets keep their own sold-out switches. A price an outlet changes for itself stays unless you choose to reset prices when sending.</p>
      {items.length === 0 ? <Empty>The central menu is empty.</Empty> : (
        <div className="card table-wrap">
          <table className="data">
            <tbody>
              {[...categories, { id: "", name: "No category", sort: 9999, is_active: true }].map((c) => {
                const list = items.filter((i) => (i.category_id ?? "") === c.id);
                if (!list.length && !c.id) return null;
                return [
                  <tr key={`c-${c.id}`}><th colSpan={2}>{c.name}{c.id && <button className="btn sm ghost" onClick={() => setCatEdit(c)}>Edit</button>}</th><th /></tr>,
                  ...list.map((i) => (
                    <tr key={i.id}>
                      <td><span className="row" style={{ gap: 6 }}><Veg veg={i.is_veg} />{i.name}</span></td>
                      <td className="right num">{inr(i.price_paise)}</td>
                      <td className="right"><button className="btn sm" onClick={() => setEdit(toDraft(i))}>Edit</button></td>
                    </tr>
                  )),
                ];
              })}
            </tbody>
          </table>
        </div>
      )}
      {edit && <ItemForm base="/api/org/menu" draft={edit} categories={categories} defRate={defRate} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      {catEdit && <CategoryForm base="/api/org/menu" cat={catEdit} onClose={() => setCatEdit(null)} onSaved={() => { setCatEdit(null); reload(); }} />}
      {push && <PushMenu outlets={outlets} onClose={() => setPush(false)} />}
    </div>
  );
}

function PushMenu({ outlets, onClose }: { outlets: Outlet[]; onClose: () => void }) {
  const [ids, setIds] = useState<string[]>(outlets.map((o) => o.id));
  const [resetPrices, setReset] = useState(false);
  const [result, setResult] = useState<{ name: string; added: number; updated: number; removed: number; keptPrices: number }[] | null>(null);
  const [err, setErr] = useState("");
  return (
    <Modal title="Send the central menu" onClose={onClose}>
      {result ? (
        <div className="stack">
          {result.map((r) => <div key={r.name}><b>{r.name}</b>: {r.added} added, {r.updated} updated, {r.removed} removed{r.keptPrices ? `, kept ${r.keptPrices} of its own prices` : ""}</div>)}
          <button className="btn primary" onClick={onClose}>Done</button>
        </div>
      ) : (
        <form className="stack" onSubmit={async (e: FormEvent) => {
          e.preventDefault();
          setErr("");
          try {
            setResult((await api<{ results: typeof result }>("/api/org/menu/push", { body: { outletIds: ids, resetPrices }, ok: "Menu sent to the outlets" })).results);
          } catch (e2) {
            setErr((e2 as Error).message);
          }
        }}>
          {err && <div className="error" role="alert">{err}</div>}
          {outlets.map((o) => (
            <label key={o.id} className="check">
              <input type="checkbox" checked={ids.includes(o.id)} onChange={(e) => setIds(e.target.checked ? [...ids, o.id] : ids.filter((x) => x !== o.id))} /> {o.name}
            </label>
          ))}
          <label className="check"><input type="checkbox" checked={resetPrices} onChange={(e) => setReset(e.target.checked)} /> Also reset prices outlets set for themselves</label>
          <div><button className="btn primary" disabled={!ids.length}>Send</button></div>
        </form>
      )}
    </Modal>
  );
}
