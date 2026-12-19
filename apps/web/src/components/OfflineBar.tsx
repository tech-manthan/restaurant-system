import { useCallback, useEffect, useState } from "react";
import { useSession } from "../session";
import { dropBill, queued, syncNow, type QueuedBill } from "../lib/offline";
import { inr } from "../lib/format";
import { toast } from "../lib/toast";
import { Modal } from "./ui";

/** Shows when the till is offline or has bills waiting, and sends them when it can. */
export function OfflineBar() {
  const { me, has, can } = useSession();
  const tenantId = me?.tenant.id ?? "";
  const on = Boolean(me) && has("offline_billing");
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  const [list, setList] = useState<QueuedBill[]>(() => (on ? queued(tenantId) : []));
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState("");

  const sync = useCallback(async () => {
    if (!on || !queued(tenantId).length) return;
    setBusy(true);
    try {
      const r = await syncNow(tenantId);
      const ok = r.filter((x) => x.ok).length;
      const held = r.filter((x) => x.ok && !x.duplicate && x.review).length;
      const refused = r.filter((x) => !x.ok).length;
      if (ok) toast.success(`${ok} offline bill${ok === 1 ? "" : "s"} synced`, held ? { detail: `${held} wait${held === 1 ? "s" : ""} for a manager under Offline bills.` } : undefined);
      if (refused) toast.warning(`${refused} offline bill${refused === 1 ? " was" : "s were"} refused`, { detail: "Open See bills on the offline bar for the reason." });
      setMsg(ok ? `${ok} offline bill${ok === 1 ? "" : "s"} synced${held ? `. ${held} wait${held === 1 ? "s" : ""} for a manager to check under Offline bills` : ""}.` : "");
    } catch {
      /* still offline */
    } finally {
      setBusy(false);
      setList(queued(tenantId));
    }
  }, [on, tenantId]);

  useEffect(() => {
    if (!on) return;
    const up = () => { setOnline(true); void sync(); };
    const down = () => setOnline(false);
    const changed = () => setList(queued(tenantId));
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    window.addEventListener("parosa-offline", changed);
    const timer = window.setInterval(() => void sync(), 30_000);
    void sync();
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
      window.removeEventListener("parosa-offline", changed);
      window.clearInterval(timer);
    };
  }, [on, tenantId, sync]);

  if (!on || (online && !list.length && !msg)) return null;
  const failed = list.filter((b) => b.error);
  return (
    <div className={`offline-bar ${online ? "" : "down"}`} role="status">
      <span>
        {!online && "Offline. "}
        {list.length ? `${list.length} bill${list.length === 1 ? "" : "s"} waiting to sync` : msg}
        {failed.length > 0 && `, ${failed.length} refused`}
      </span>
      {list.length > 0 && (
        <>
          <button className="btn sm" disabled={busy || !online} onClick={() => void sync()}>{busy ? "Syncing…" : "Sync now"}</button>
          <button className="btn sm ghost" onClick={() => setOpen(true)}>See bills</button>
        </>
      )}
      {!list.length && msg && <button className="btn sm ghost" onClick={() => setMsg("")}>OK</button>}
      {open && (
        <Modal title="Bills on this device" onClose={() => setOpen(false)}>
          <table className="data">
            <tbody>
              {list.map((b) => (
                <tr key={b.key}>
                  <td>Offline {b.localNumber}<div className="small muted">{new Date(b.createdAt).toLocaleString()}</div></td>
                  <td className="num">{inr(b.clientTotalPaise)}</td>
                  <td className="small">{b.error ? <span className="danger-text">{b.error}</span> : "Waiting"}</td>
                  <td>
                    {b.error && can("manager") && (
                      <button className="btn sm danger" onClick={() => {
                        if (confirm(`Remove offline bill ${b.localNumber} from this device? Enter it again by hand if it was real. A manager will see that its number is missing.`)) dropBill(tenantId, b.key);
                      }}>Remove</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Modal>
      )}
    </div>
  );
}
