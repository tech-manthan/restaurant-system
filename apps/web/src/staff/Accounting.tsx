import { useState, type FormEvent } from "react";
import type { AccountingSettings } from "@parosa/shared";
import { api, getToken } from "../lib/api";
import { apiUrl } from "../lib/server";
import { today } from "../lib/format";
import { useSession } from "../session";
import { Field } from "../components/ui";

const LEDGERS: [keyof AccountingSettings, string][] = [
  ["salesLedger", "Sales"],
  ["cgstLedger", "Output CGST"],
  ["sgstLedger", "Output SGST"],
  ["roundOffLedger", "Round off"],
  ["discountLedger", "Discounts"],
  ["cashLedger", "Cash"],
  ["cardLedger", "Card payments"],
  ["upiLedger", "UPI payments"],
  ["onlineLedger", "Online payments (Razorpay)"],
  ["deliveryLedger", "Swiggy and Zomato"],
  ["unpaidLedger", "Bills not paid yet"],
];

const FORMATS = [
  { id: "tally", label: "Tally Prime vouchers (XML)", hint: "In Tally: Import > Vouchers, and pick this file." },
  { id: "zoho", label: "Zoho Books invoices (CSV)", hint: "In Zoho Books: Sales > Invoices > Import." },
  { id: "gst", label: "GST summary by rate (CSV)", hint: "Taxable value and tax for each day and rate, for your GST return." },
] as const;

function firstOfMonth() {
  const d = today();
  return `${d.slice(0, 8)}01`;
}

export function AccountingPage() {
  const { me, refresh } = useSession();
  const [from, setFrom] = useState(firstOfMonth());
  const [to, setTo] = useState(today());
  const [ledgers, setLedgers] = useState<AccountingSettings>(me!.tenant.settings.accounting);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function download(format: string) {
    setErr("");
    setMsg("");
    const r = await fetch(apiUrl(`/api/accounting/export?format=${format}&from=${from}&to=${to}`), { headers: { authorization: `Bearer ${getToken()}` } });
    if (!r.ok) {
      setErr((await r.json().catch(() => ({}))).message ?? "The export didn't work");
      return;
    }
    const name = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? `parosa-${format}`;
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMsg(`${r.headers.get("x-invoice-count") ?? "0"} invoices exported.`);
  }

  return (
    <div className="stack">
      <div className="page-head"><h1>Accounting export</h1></div>
      <div className="card pad stack">
        <div className="row wrap">
          <Field label="From"><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
        {FORMATS.map((f) => (
          <div key={f.id} className="row between">
            <div><b>{f.label}</b><div className="small muted">{f.hint}</div></div>
            <button className="btn" onClick={() => void download(f.id)}>Download</button>
          </div>
        ))}
        {msg && <div className="notice small" role="status">{msg}</div>}
        {err && <div className="error" role="alert">{err}</div>}
        <div className="small muted">Exports GST invoices issued in these dates. Cancelled orders are left out.</div>
      </div>
      <form className="card pad stack" onSubmit={async (e: FormEvent) => {
        e.preventDefault();
        setErr("");
        try {
          await api("/api/tenant", { method: "PATCH", body: { settings: { accounting: ledgers } } });
          await refresh();
          setMsg("Ledger names saved.");
        } catch (e2) {
          setErr((e2 as Error).message);
        }
      }}>
        <h2>Ledger names</h2>
        <div className="small muted">Use the names your accountant uses in Tally or Zoho, so entries land in the right place.</div>
        <div className="grid g2">
          {LEDGERS.map(([k, label]) => (
            <Field key={k} label={label}><input className="input" value={ledgers[k]} onChange={(e) => setLedgers({ ...ledgers, [k]: e.target.value })} required maxLength={80} /></Field>
          ))}
        </div>
        <div><button className="btn primary">Save ledger names</button></div>
      </form>
    </div>
  );
}
