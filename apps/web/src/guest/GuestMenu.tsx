import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../lib/api";
import { addLine, estimate, itemCount, setQty, toOrderItems, unitPrice, type CartLine } from "../lib/cart";
import { inr } from "../lib/format";
import type { Category, MenuItem } from "../lib/types";
import { AddonPicker } from "../components/AddonPicker";
import { Field, Loading, Modal, Veg, useAsync } from "../components/ui";
import { recentOrders, rememberOrder, useBrand, type GuestOrderView, type PublicRestaurant } from "./types";
import { ParosaMark } from "../components/Logo";
import { CALL_KINDS, couponDiscount, describeCoupon, type CallKind } from "@parosa/shared";

const GUEST_CALL: Record<CallKind, string> = { waiter: "Call a waiter", bill: "Ask for the bill", water: "Ask for water" };

interface PublicMenu { restaurant: PublicRestaurant; categories: Category[]; items: MenuItem[]; defaultTaxRateBp: number }

export function GuestMenu() {
  const { slug = "", tableToken } = useParams();
  const nav = useNavigate();
  const menu = useAsync(() => api<PublicMenu>(`/api/public/r/${slug}/menu`, { auth: false }), [slug]);
  const table = useAsync(
    () => (tableToken ? api<{ label: string }>(`/api/public/r/${slug}/tables/${tableToken}`, { auth: false }) : Promise.resolve(null)),
    [slug, tableToken],
  );
  const cartKey = `rs.cart.${slug}.${tableToken ?? "takeaway"}`;
  const [cart, setCart] = useState<CartLine[]>([]);
  const loaded = useRef(false);
  const [vegOnly, setVegOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [picking, setPicking] = useState<MenuItem | null>(null);
  const [checkout, setCheckout] = useState(false);

  const r = menu.data?.restaurant;
  useBrand(r?.branding.primaryColor);
  useEffect(() => {
    if (r) document.title = `${r.branding.displayName || r.name} · Menu`;
  }, [r]);

  // restore the cart, dropping dishes that are gone or sold out
  useEffect(() => {
    if (!menu.data || loaded.current) return;
    loaded.current = true;
    try {
      const saved = JSON.parse(localStorage.getItem(cartKey) ?? "[]") as CartLine[];
      const byId = new Map(menu.data.items.map((i) => [i.id, i]));
      setCart(saved.flatMap((l) => { const it = byId.get(l.item.id); return it && it.is_available ? [{ ...l, item: it }] : []; }));
    } catch {
      /* ignore */
    }
  }, [menu.data, cartKey]);
  useEffect(() => {
    if (loaded.current) localStorage.setItem(cartKey, JSON.stringify(cart));
  }, [cart, cartKey]);

  const bill = useMemo(
    () => estimate(cart, { pricesIncludeTax: r?.tax.pricesIncludeTax ?? false, gstRegistered: r?.tax.gstRegistered ?? false, defaultRateBp: menu.data?.defaultTaxRateBp ?? 500 }),
    [cart, r, menu.data],
  );

  if (menu.error) return <div className="guest"><div className="pad"><div className="error">{menu.error}</div></div></div>;
  if (!menu.data || !r) return <div className="guest"><Loading /></div>;
  if (tableToken && table.error) return <div className="guest"><div className="pad"><div className="error">{table.error}</div></div></div>;

  const name = r.branding.displayName || r.name;
  const canOrder = r.modules.includes("qr_ordering") && r.ordering.acceptingOrders;
  const q = search.trim().toLowerCase();
  const visible = menu.data.items.filter((i) => (!vegOnly || i.is_veg) && (!q || i.name.toLowerCase().includes(q) || i.description.toLowerCase().includes(q)));
  const sections = [
    ...menu.data.categories.map((c) => ({ id: c.id, name: c.name, items: visible.filter((i) => i.category_id === c.id) })),
    { id: "other", name: "More", items: visible.filter((i) => !i.category_id) },
  ].filter((s) => s.items.length);
  const qtyOf = (id: string) => cart.filter((l) => l.item.id === id).reduce((s, l) => s + l.qty, 0);
  const recent = recentOrders().filter((o) => o.slug === slug && Date.now() - o.at < 12 * 3600_000);

  function add(i: MenuItem) {
    if (i.addons.length) setPicking(i);
    else setCart((c) => addLine(c, i));
  }
  function less(i: MenuItem) {
    const line = [...cart].reverse().find((l) => l.item.id === i.id);
    if (line) setCart((c) => setQty(c, line.key, line.qty - 1));
  }

  return (
    <div className="guest">
      <header className="g-hero" style={r.branding.coverUrl ? { backgroundImage: `linear-gradient(rgba(255,255,255,.88),rgba(255,255,255,.92)), url("${r.branding.coverUrl.replace(/["\\()]/g, "")}")`, backgroundSize: "cover" } : undefined}>
        <div className="row">
          {/^https:\/\//.test(r.branding.logoUrl ?? "") && <img src={r.branding.logoUrl} alt="" width={48} height={48} style={{ borderRadius: 12, objectFit: "cover" }} />}
          <div className="grow">
            <div className="name">{name}</div>
            {r.branding.tagline && <div className="muted small">{r.branding.tagline}</div>}
          </div>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <span className="badge" style={{ background: "#fff" }}>{table.data ? `Table ${table.data.label}` : "Takeaway"}</span>
          {recent[0] && <Link className="small" to={`/o/${recent[0].token}`}>Your order #{recent[0].number}</Link>}
        </div>
        {!canOrder && <div className="notice" style={{ marginTop: 10 }}>Online ordering is paused right now. You can still browse the menu.</div>}
        {tableToken && table.data && r.modules.includes("tables_waiter") && <CallWaiter slug={slug} tableToken={tableToken} />}
        {!tableToken && r.reservations?.allowOnline && <Link className="small" to={`/r/${slug}/book`} style={{ display: "inline-block", marginTop: 8 }}>Book a table</Link>}
      </header>

      <div className="g-cat stack" style={{ gap: 8 }}>
        <div className="row" style={{ flexWrap: "nowrap" }}>
          <input className="input" placeholder="Search the menu" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search the menu" />
          <label className="check" style={{ whiteSpace: "nowrap" }}><input type="checkbox" checked={vegOnly} onChange={(e) => setVegOnly(e.target.checked)} /> Veg only</label>
        </div>
        <nav className="chips" aria-label="Categories">
          {sections.map((s) => (
            <a key={s.id} className="chip" href={`#cat-${s.id}`} style={{ textDecoration: "none", color: "inherit" }}>{s.name}</a>
          ))}
        </nav>
      </div>

      {sections.length === 0 && <div className="empty">Nothing matches.</div>}
      {sections.map((s) => (
        <section key={s.id} id={`cat-${s.id}`} className="g-section" style={{ scrollMarginTop: 110 }}>
          <h2>{s.name}</h2>
          {s.items.map((i) => {
            const n = qtyOf(i.id);
            return (
              <div key={i.id} className="g-item" style={{ opacity: i.is_available ? 1 : 0.5 }}>
                <div className="grow stack" style={{ gap: 4 }}>
                  <div className="row" style={{ gap: 8 }}><Veg veg={i.is_veg} /><b>{i.name}</b></div>
                  <div>{inr(i.price_paise)}</div>
                  {i.description && <div className="small muted">{i.description}</div>}
                  {i.addons.length > 0 && <div className="small muted">Add-ons available</div>}
                </div>
                <div className="stack" style={{ alignItems: "center", gap: 6 }}>
                  {/^https:\/\//.test(i.image_url) && <img src={i.image_url} alt="" loading="lazy" />}
                  {!i.is_available ? (
                    <span className="small muted">Sold out</span>
                  ) : !canOrder ? null : n === 0 ? (
                    <button className="btn sm primary" onClick={() => add(i)} aria-label={`Add ${i.name}`}>Add</button>
                  ) : (
                    <div className="qty">
                      <button onClick={() => less(i)} aria-label={`One less ${i.name}`}>−</button>
                      <span>{n}</span>
                      <button onClick={() => add(i)} aria-label={`One more ${i.name}`}>+</button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      ))}

      <div className="small muted" style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, padding: "24px 0 8px" }}>Powered by <ParosaMark size={16} title="" /> <b>Parosa</b></div>

      {cart.length > 0 && canOrder && (
        <div className="g-bar">
          <div className="inner">
            <button className="btn primary lg" style={{ width: "100%", justifyContent: "space-between" }} onClick={() => setCheckout(true)}>
              <span>{itemCount(cart)} item{itemCount(cart) > 1 ? "s" : ""} · {inr(bill.total)}</span>
              <span>View order</span>
            </button>
          </div>
        </div>
      )}

      {picking && (
        <AddonPicker item={picking} onClose={() => setPicking(null)} onAdd={(ids, qty, n) => { setCart((c) => addLine(c, picking, ids, qty, n)); setPicking(null); }} />
      )}
      {checkout && (
        <Checkout
          r={r}
          slug={slug}
          tableToken={tableToken}
          tableLabel={table.data?.label}
          cart={cart}
          setCart={setCart}
          bill={bill}
          onClose={() => setCheckout(false)}
          onPlaced={(o) => {
            rememberOrder(slug, o.token, o.number);
            setCart([]);
            localStorage.removeItem(cartKey);
            nav(`/o/${o.token}${o.mustPayNow ? "?pay=1" : ""}`);
          }}
        />
      )}
    </div>
  );
}

export function CallWaiter({ slug, tableToken }: { slug: string; tableToken: string }) {
  const [sent, setSent] = useState<Partial<Record<CallKind, string>>>({});
  const [error, setError] = useState<string | null>(null);
  async function call(kind: CallKind) {
    setError(null);
    try {
      const r = await api<{ status: string }>(`/api/public/r/${slug}/tables/${tableToken}/call`, { body: { kind }, auth: false, ok: "The staff have been told" });
      setSent((s) => ({ ...s, [kind]: r.status }));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <div className="stack" style={{ gap: 6, marginTop: 10 }}>
      <div className="row" role="group" aria-label="Ask the staff">
        {CALL_KINDS.map((k) => (
          <button key={k} className="btn sm" onClick={() => call(k)} disabled={Boolean(sent[k])}>
            {sent[k] ? (sent[k] === "acknowledged" ? "Someone is coming" : "Asked") : GUEST_CALL[k]}
          </button>
        ))}
      </div>
      <div aria-live="polite" className="small">
        {error ? <span style={{ color: "var(--err)" }}>{error}</span> : Object.keys(sent).length > 0 ? "The staff have been told." : null}
      </div>
    </div>
  );
}

function Checkout(props: {
  r: PublicRestaurant;
  slug: string;
  tableToken?: string;
  tableLabel?: string;
  cart: CartLine[];
  setCart: (fn: (c: CartLine[]) => CartLine[]) => void;
  bill: ReturnType<typeof estimate>;
  onClose: () => void;
  onPlaced: (o: GuestOrderView) => void;
}) {
  const { r, cart, bill } = props;
  const [name, setName] = useState(localStorage.getItem("rs.guestName") ?? "");
  const [phone, setPhone] = useState(localStorage.getItem("rs.guestPhone") ?? "");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [coupon, setCoupon] = useState<{ code: string; description: string; kind: "percent" | "flat"; value: number; minOrderPaise: number; maxDiscountPaise: number | null } | null>(null);
  const [codeMsg, setCodeMsg] = useState<string | null>(null);
  const online = r.modules.includes("online_payments");
  const gross = cart.reduce((s, l) => s + unitPrice(l) * l.qty, 0);
  const saving = coupon ? couponDiscount(coupon, gross) : 0;

  async function checkCode() {
    setCodeMsg(null);
    setCoupon(null);
    try {
      setCoupon(await api(`/api/public/r/${props.slug}/coupons/check`, { auth: false, body: { code: code.trim() } }));
    } catch (err) {
      setCodeMsg((err as Error).message);
    }
  }
  const prepay = online && r.ordering.requirePrepay;

  async function place(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    localStorage.setItem("rs.guestName", name);
    localStorage.setItem("rs.guestPhone", phone);
    try {
      const o = await api<GuestOrderView>(`/api/public/r/${props.slug}/orders`, {
        auth: false,
        body: {
          tableToken: props.tableToken,
          orderType: props.tableToken ? "dine_in" : "takeaway",
          customerName: name.trim() || undefined,
          customerPhone: phone.trim() || undefined,
          notes: notes.trim() || undefined,
          couponCode: saving > 0 ? coupon?.code : undefined,
          items: toOrderItems(cart),
        },
      });
      props.onPlaced(o);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={props.tableLabel ? `Your order · Table ${props.tableLabel}` : "Your takeaway order"} onClose={props.onClose}>
      <form className="stack" onSubmit={place}>
        {cart.map((l) => (
          <div key={l.key} className="row between" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}>
            <div className="grow">
              <div className="row" style={{ gap: 6 }}><Veg veg={l.item.is_veg} />{l.item.name}</div>
              {l.addonIds.length > 0 && <div className="small muted">+ {l.item.addons.filter((a) => l.addonIds.includes(a.id)).map((a) => a.name).join(", ")}</div>}
              {l.notes && <div className="small muted">“{l.notes}”</div>}
              <div className="small">{inr(unitPrice(l) * l.qty)}</div>
            </div>
            <div className="qty">
              <button type="button" aria-label={`One less ${l.item.name}`} onClick={() => props.setCart((c) => setQty(c, l.key, l.qty - 1))}>−</button>
              <span>{l.qty}</span>
              <button type="button" aria-label={`One more ${l.item.name}`} onClick={() => props.setCart((c) => setQty(c, l.key, l.qty + 1))}>+</button>
            </div>
          </div>
        ))}
        <div className="stack small" style={{ gap: 2, borderTop: "1px solid var(--border)", paddingTop: 8 }}>
          <div className="row between"><span className="muted">Item total</span><span className="num">{inr(bill.subtotal)}</span></div>
          {bill.tax > 0 && <div className="row between"><span className="muted">GST</span><span className="num">{inr(bill.tax)}</span></div>}
          {bill.roundOff !== 0 && <div className="row between"><span className="muted">Round off</span><span className="num">{inr(bill.roundOff)}</span></div>}
          {saving > 0 && <div className="row between"><span className="muted">Coupon {coupon!.code}</span><span className="num">about −{inr(saving)}</span></div>}
          <div className="row between" style={{ fontSize: 17 }}><b>To pay</b><b className="num">{inr(bill.total)}{saving > 0 && "*"}</b></div>
          {saving > 0 && <div className="muted">*Your bill will show the exact amount after the discount.</div>}
        </div>
        {r.modules.includes("coupons") && (
          <div className="stack" style={{ gap: 4 }}>
            <div className="row">
              <input className="input" aria-label="Coupon code" placeholder="Coupon code" value={code} maxLength={24} onChange={(e) => { setCode(e.target.value.toUpperCase()); setCoupon(null); setCodeMsg(null); }} style={{ maxWidth: 180 }} />
              <button type="button" className="btn sm" disabled={!code.trim()} onClick={checkCode}>Apply</button>
            </div>
            {coupon && (saving > 0 ? <div className="small success">{coupon.description || describeCoupon(coupon, inr)} applied.</div> : <div className="small muted">This code needs a bill of at least {inr(coupon.minOrderPaise)}.</div>)}
            {codeMsg && <div className="small error" role="alert">{codeMsg}</div>}
          </div>
        )}
        <div className="grid g2">
          <Field label="Your name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="name" required={!props.tableToken} /></Field>
          <Field label="Phone" hint={r.modules.includes("loyalty") ? "Earn points on every visit" : "For updates on your order"}><input className="input" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} pattern="[0-9+ \-]{6,16}" autoComplete="tel" required={!props.tableToken} /></Field>
        </div>
        <Field label="Anything the kitchen should know?"><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} placeholder="Allergies, spice level…" /></Field>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="small muted">{prepay ? "You'll pay online by UPI or card on the next screen. The kitchen starts once it's paid." : online ? "You can pay online after ordering, or at the counter." : "Pay at the counter when you're done."}</div>
        <button className="btn primary lg" disabled={busy || cart.length === 0}>{busy ? "Placing order…" : prepay ? `Continue to pay ${inr(bill.total)}` : "Place order"}</button>
      </form>
    </Modal>
  );
}
