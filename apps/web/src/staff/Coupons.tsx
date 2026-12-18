import { useState, type FormEvent } from "react";
import { describeCoupon, type CouponKind } from "@parosa/shared";
import { api } from "../lib/api";
import { inr } from "../lib/format";
import { Empty, Field, Loading, Modal, MoneyInput, useAsync } from "../components/ui";

export interface Coupon {
  id: string;
  code: string;
  description: string;
  kind: CouponKind;
  value: number;
  minOrderPaise: number;
  maxDiscountPaise: number | null;
  startsAt: string | null;
  endsAt: string | null;
  maxUses: number | null;
  perGuestLimit: number | null;
  guestCanApply: boolean;
  isActive: boolean;
  used: number;
}

const toDate = (iso: string | null) => (iso ? iso.slice(0, 10) : "");
const fromDate = (d: string, end = false) => (d ? new Date(`${d}T${end ? "23:59:59" : "00:00:00"}`).toISOString() : null);

export function CouponsPage() {
  const res = useAsync(() => api<{ coupons: Coupon[] }>("/api/coupons"), []);
  const [edit, setEdit] = useState<Coupon | "new" | null>(null);
  if (!res.data) return <Loading error={res.error} />;
  const remove = async (c: Coupon) => {
    if (!confirm(`Delete coupon ${c.code}?`)) return;
    const r = await api<{ archived: boolean }>(`/api/coupons/${c.id}`, { method: "DELETE" });
    if (r.archived) alert(`${c.code} was used before, so it's switched off instead of deleted.`);
    res.reload();
  };
  return (
    <div className="stack">
      <div className="page-head">
        <h1>Coupons</h1>
        <button className="btn primary" onClick={() => setEdit("new")}>New coupon</button>
      </div>
      {res.data.coupons.length === 0 ? (
        <Empty>No coupons yet. Make one to offer a discount on the bill.</Empty>
      ) : (
        <div className="table-wrap card">
          <table className="data">
            <thead><tr><th>Code</th><th>Offer</th><th>Valid</th><th className="right">Used</th><th /></tr></thead>
            <tbody>
              {res.data.coupons.map((c) => (
                <tr key={c.id} className={c.isActive ? "" : "muted"}>
                  <td><b>{c.code}</b>{!c.isActive && <span className="badge"> Off</span>}{!c.guestCanApply && <div className="small muted">Staff only</div>}</td>
                  <td>{describeCoupon(c, inr)}{c.description && <div className="small muted">{c.description}</div>}</td>
                  <td className="small">{c.startsAt || c.endsAt ? `${toDate(c.startsAt) || "now"} to ${toDate(c.endsAt) || "no end"}` : "Always"}</td>
                  <td className="right num">{c.used}{c.maxUses ? ` / ${c.maxUses}` : ""}</td>
                  <td className="right">
                    <button className="btn sm" onClick={() => setEdit(c)}>Edit</button>{" "}
                    <button className="btn sm danger" onClick={() => remove(c)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <CouponForm coupon={edit === "new" ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); res.reload(); }} />}
    </div>
  );
}

function CouponForm({ coupon, onClose, onSaved }: { coupon: Coupon | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    code: coupon?.code ?? "",
    description: coupon?.description ?? "",
    kind: coupon?.kind ?? ("percent" as CouponKind),
    percent: coupon?.kind === "percent" ? String(coupon.value / 100) : "10",
    flat: coupon?.kind === "flat" ? coupon.value : 5000,
    minOrderPaise: coupon?.minOrderPaise ?? 0,
    maxDiscountPaise: coupon?.maxDiscountPaise ?? 0,
    starts: toDate(coupon?.startsAt ?? null),
    ends: toDate(coupon?.endsAt ?? null),
    maxUses: coupon?.maxUses ? String(coupon.maxUses) : "",
    perGuestLimit: coupon?.perGuestLimit ? String(coupon.perGuestLimit) : "",
    guestCanApply: coupon?.guestCanApply ?? true,
    isActive: coupon?.isActive ?? true,
  });
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF({ ...f, [k]: v });

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const body = {
      code: f.code.trim(),
      description: f.description,
      kind: f.kind,
      value: f.kind === "percent" ? Math.round(Number(f.percent) * 100) : f.flat,
      minOrderPaise: f.minOrderPaise,
      maxDiscountPaise: f.kind === "percent" && f.maxDiscountPaise > 0 ? f.maxDiscountPaise : null,
      startsAt: fromDate(f.starts),
      endsAt: fromDate(f.ends, true),
      maxUses: f.maxUses ? Number(f.maxUses) : null,
      perGuestLimit: f.perGuestLimit ? Number(f.perGuestLimit) : null,
      guestCanApply: f.guestCanApply,
      isActive: f.isActive,
    };
    try {
      if (coupon) await api(`/api/coupons/${coupon.id}`, { method: "PATCH", body });
      else await api("/api/coupons", { body });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Modal title={coupon ? `Edit ${coupon.code}` : "New coupon"} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <div className="grid g2">
          <Field label="Code"><input className="input" required value={f.code} onChange={(e) => set("code", e.target.value.toUpperCase())} maxLength={24} /></Field>
          <Field label="Type">
            <select className="input" value={f.kind} onChange={(e) => set("kind", e.target.value as CouponKind)}>
              <option value="percent">Percent off</option>
              <option value="flat">Amount off</option>
            </select>
          </Field>
          {f.kind === "percent" ? (
            <>
              <Field label="Percent off"><input className="input" inputMode="decimal" value={f.percent} onChange={(e) => set("percent", e.target.value)} /></Field>
              <Field label="Most it can take off" hint="Leave at 0 for no limit"><MoneyInput value={f.maxDiscountPaise} onChange={(v) => set("maxDiscountPaise", v)} /></Field>
            </>
          ) : (
            <Field label="Amount off"><MoneyInput value={f.flat} onChange={(v) => set("flat", v)} /></Field>
          )}
          <Field label="Smallest bill it works on"><MoneyInput value={f.minOrderPaise} onChange={(v) => set("minOrderPaise", v)} /></Field>
          <Field label="Starts"><input className="input" type="date" value={f.starts} onChange={(e) => set("starts", e.target.value)} /></Field>
          <Field label="Ends"><input className="input" type="date" value={f.ends} onChange={(e) => set("ends", e.target.value)} /></Field>
          <Field label="Total uses" hint="Blank for no limit"><input className="input" inputMode="numeric" value={f.maxUses} onChange={(e) => set("maxUses", e.target.value.replace(/\D/g, ""))} /></Field>
          <Field label="Uses per guest phone" hint="Blank for no limit"><input className="input" inputMode="numeric" value={f.perGuestLimit} onChange={(e) => set("perGuestLimit", e.target.value.replace(/\D/g, ""))} /></Field>
        </div>
        <Field label="Note for staff or guests"><input className="input" value={f.description} maxLength={120} onChange={(e) => set("description", e.target.value)} /></Field>
        <label className="check"><input type="checkbox" checked={f.guestCanApply} onChange={(e) => set("guestCanApply", e.target.checked)} /> Guests can enter it on the QR menu</label>
        <label className="check"><input type="checkbox" checked={f.isActive} onChange={(e) => set("isActive", e.target.checked)} /> Switched on</label>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="row"><button className="btn primary">Save coupon</button></div>
      </form>
    </Modal>
  );
}
