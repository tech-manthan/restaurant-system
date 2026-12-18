import { inr, pct } from "../lib/format";
import type { Invoice } from "../lib/types";

export function InvoiceView({ invoice }: { invoice: Invoice }) {
  const d = invoice.data;
  const issued = new Date(invoice.issued_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
  return (
    <article className="invoice">
      <div className="row between" style={{ alignItems: "flex-start", marginBottom: 18 }}>
        <div>
          <h1>{d.seller.name}</h1>
          {d.seller.legalName && <div>{d.seller.legalName}</div>}
          {d.seller.address && <div className="muted small" style={{ maxWidth: 340 }}>{d.seller.address}</div>}
          {d.seller.gstin && <div className="small">GSTIN: <b>{d.seller.gstin}</b></div>}
        </div>
        <div className="right">
          <h2>{d.seller.gstRegistered ? "Tax Invoice" : "Bill of Supply"}</h2>
          <div>No. <b>{invoice.invoice_no}</b></div>
          <div className="small muted">{issued}</div>
          <div className="small">Order #{d.order.number}{d.order.table ? ` · Table ${d.order.table}` : ""}</div>
        </div>
      </div>
      {(d.buyer.name || d.buyer.phone) && (
        <div className="small" style={{ marginBottom: 12 }}>
          Billed to: {d.buyer.name} {d.buyer.phone}
        </div>
      )}
      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th className="right">Qty</th>
            <th className="right">Rate</th>
            {d.seller.gstRegistered && <th className="right">GST</th>}
            <th className="right">Amount</th>
          </tr>
        </thead>
        <tbody>
          {d.lines.map((l, i) => (
            <tr key={i}>
              <td>
                {l.name}
                {l.addons.length > 0 && <div className="small muted">+ {l.addons.join(", ")}</div>}
              </td>
              <td className="right num">{l.qty}</td>
              <td className="right num">{inr(l.unitPaise)}</td>
              {d.seller.gstRegistered && <td className="right num">{pct(l.rateBp)}</td>}
              <td className="right num">
                {inr(l.taxablePaise)}
                {(l.discountPaise ?? 0) > 0 && <div className="small muted">after {inr(l.discountPaise ?? 0)} off</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="tot" style={{ marginTop: 10, maxWidth: 340, marginLeft: "auto" }}>
        <tbody>
          {(d.discounts ?? []).map((x) => (
            <tr key={x.label}><td>Less: {x.label}</td><td className="right num">−{inr(x.amountPaise)}</td></tr>
          ))}
          <tr><td>Taxable value</td><td className="right num">{inr(d.totals.subtotalPaise)}</td></tr>
          {d.seller.gstRegistered &&
            d.summary.filter((s) => s.rateBp > 0).map((s) => (
              <tr key={s.rateBp}>
                <td>CGST {pct(s.rateBp / 2)} + SGST {pct(s.rateBp / 2)}</td>
                <td className="right num">{inr(s.cgstPaise + s.sgstPaise)}</td>
              </tr>
            ))}
          {d.totals.roundOffPaise !== 0 && <tr><td>Round off</td><td className="right num">{inr(d.totals.roundOffPaise)}</td></tr>}
          <tr><td><b>Total</b></td><td className="right num"><b>{inr(d.totals.totalPaise)}</b></td></tr>
        </tbody>
      </table>
      {d.seller.gstRegistered && (
        <div className="small muted" style={{ marginTop: 8 }}>
          CGST {inr(d.totals.cgstPaise)} · SGST {inr(d.totals.sgstPaise)}
          {d.pricesIncludeTax ? " · Prices include GST" : ""}
        </div>
      )}
      <div className="small" style={{ marginTop: 10 }}>
        Payment: {d.payment.status === "paid" ? `Paid${d.payment.method ? ` (${d.payment.method.toUpperCase()})` : ""}` : "Unpaid"}
      </div>
      {d.footer && <p className="muted" style={{ marginTop: 18, textAlign: "center" }}>{d.footer}</p>}
    </article>
  );
}
