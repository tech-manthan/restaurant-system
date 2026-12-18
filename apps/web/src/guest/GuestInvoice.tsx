import { Link, useParams } from "react-router-dom";
import { api } from "../lib/api";
import type { Invoice } from "../lib/types";
import { InvoiceView } from "../components/InvoiceView";
import { Loading, useAsync } from "../components/ui";

export function GuestInvoice() {
  const { token = "" } = useParams();
  const res = useAsync(() => api<Invoice>(`/api/public/orders/${token}/invoice`, { auth: false }), [token]);
  if (!res.data) return <div style={{ padding: 16 }}><Loading error={res.error} /></div>;
  return (
    <div style={{ padding: 16 }}>
      <div className="row no-print" style={{ maxWidth: 760, margin: "0 auto 12px" }}>
        <Link className="btn" to={`/o/${token}`}>Back to order</Link>
        <button className="btn primary" onClick={() => window.print()}>Save as PDF</button>
      </div>
      <InvoiceView invoice={res.data} />
    </div>
  );
}
