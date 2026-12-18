import { useParams } from "react-router-dom";
import { api } from "../lib/api";
import type { Invoice } from "../lib/types";
import { InvoiceView } from "../components/InvoiceView";
import { Loading, useAsync } from "../components/ui";

export function StaffInvoicePage() {
  const { id } = useParams();
  const res = useAsync(() => api<Invoice>(`/api/invoices/${id}`), [id]);
  if (!res.data) return <Loading error={res.error} />;
  return (
    <div style={{ padding: 16 }}>
      <div className="row no-print" style={{ maxWidth: 760, margin: "0 auto 12px" }}>
        <button className="btn primary" onClick={() => window.print()}>Print or save as PDF</button>
      </div>
      <InvoiceView invoice={res.data} />
    </div>
  );
}
