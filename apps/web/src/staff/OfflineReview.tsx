import { useState } from "react";
import { api } from "../lib/api";
import { inr } from "../lib/format";
import { Empty, Loading, useAsync } from "../components/ui";

interface HeldBill {
  orderId: string;
  number: number;
  device: string | null;
  localNumber: number | null;
  madeAt: string;
  syncedAt: string | null;
  syncedBy: string | null;
  totalPaise: number;
  deviceTotalPaise: number | null;
  paymentStatus: string;
  reasons: { key: string; text: string }[];
}

/**
 * Offline bills that didn't fit the device's offline time, arrived late, or left a gap in the
 * device's numbering. A manager keeps each one or rejects it, which cancels it.
 */
export function OfflineReviewPage() {
  const list = useAsync(() => api<{ bills: HeldBill[] }>("/api/offline/review"), []);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function decide(b: HeldBill, decision: "approve" | "reject") {
    if (decision === "reject" && !confirm(`Reject bill #${b.number}? It will be cancelled${b.paymentStatus === "paid" ? " and its payment marked as owed back" : ""}.`)) return;
    setBusy(b.orderId);
    setError(null);
    try {
      await api(`/api/offline/review/${b.orderId}`, { body: { decision }, ok: decision === "approve" ? `Bill #${b.number} kept` : `Bill #${b.number} rejected` });
      list.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <div>
        <h1>Offline bills to check</h1>
        <p className="muted">
          These bills were made with no internet and don't fit when the device was last online, came in late, or left a gap in the device's
          bill numbers. Keep the real ones. Rejecting a bill cancels it.
        </p>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {list.loading ? (
        <Loading />
      ) : !list.data?.bills.length ? (
        <Empty>Nothing to check.</Empty>
      ) : (
        <table className="data">
          <thead>
            <tr><th>Bill</th><th>Made</th><th>Why it's here</th><th className="num">Total</th><th /></tr>
          </thead>
          <tbody>
            {list.data.bills.map((b) => (
              <tr key={b.orderId}>
                <td>
                  #{b.number}
                  <div className="small muted">{b.device ?? "device"}{b.localNumber ? `, offline ${b.localNumber}` : ""}</div>
                </td>
                <td className="small">
                  {new Date(b.madeAt).toLocaleString()}
                  {b.syncedAt && <div className="muted">Synced {new Date(b.syncedAt).toLocaleString()}{b.syncedBy ? ` by ${b.syncedBy}` : ""}</div>}
                </td>
                <td className="small">{b.reasons.map((r) => <div key={r.key}>{r.text}</div>)}</td>
                <td className="num">
                  {inr(b.totalPaise)}
                  {b.deviceTotalPaise != null && b.deviceTotalPaise !== b.totalPaise && <div className="small muted">Device said {inr(b.deviceTotalPaise)}</div>}
                </td>
                <td>
                  <div className="row">
                    <button className="btn sm" disabled={busy === b.orderId} onClick={() => void decide(b, "approve")}>Keep</button>
                    <button className="btn sm danger" disabled={busy === b.orderId} onClick={() => void decide(b, "reject")}>Reject</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
