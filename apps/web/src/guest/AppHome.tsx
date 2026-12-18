import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { DEFAULT_SERVER, readGuestLink, serverBase, setServerBase } from "../lib/server";
import { ParosaWordmark } from "../components/Logo";
import { Field, Modal } from "../components/ui";

interface Recent { server: string; path: string; name: string }
const RECENT = "parosa.recent";

/** Home screen of the guest phone app: scan a table's QR code or open a restaurant's link. */
export function AppHome() {
  const nav = useNavigate();
  const [link, setLink] = useState("");
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState<{ server: string; path: string } | null>(null);
  const [scanning, setScanning] = useState(false);
  const recent: Recent[] = JSON.parse(localStorage.getItem(RECENT) ?? "[]");

  function open(target: { server: string; path: string }, trusted = false) {
    // another server than the one the app came with: the guest says yes once
    if (!trusted && target.server !== (DEFAULT_SERVER || serverBase()) && !recent.some((r) => r.server === target.server)) return setConfirm(target);
    setServerBase(target.server);
    const name = target.path.split("/")[2] ?? "";
    localStorage.setItem(RECENT, JSON.stringify([{ ...target, name }, ...recent.filter((r) => r.path !== target.path)].slice(0, 6)));
    nav(target.path);
  }

  function submit(e?: FormEvent) {
    e?.preventDefault();
    setErr("");
    const t = readGuestLink(link);
    if (!t) return setErr("That isn't a Parosa restaurant link. Scan the QR code on your table, or paste the link the restaurant sent you.");
    open(t);
  }

  return (
    <div className="auth-wrap">
      <div className="card pad stack auth-card">
        <ParosaWordmark size={32} />
        <h1>Order at your table</h1>
        {"BarcodeDetector" in window && <button className="btn primary lg" onClick={() => setScanning(true)}>Scan the table's QR code</button>}
        <form className="stack" onSubmit={submit}>
          <Field label="Or paste the restaurant's link"><input className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…/r/spice-route" autoCapitalize="none" inputMode="url" /></Field>
          {err && <div className="error" role="alert">{err}</div>}
          <button className="btn">Open</button>
        </form>
        {recent.length > 0 && (
          <div className="stack" style={{ gap: 6 }}>
            <span className="label">Recent</span>
            {recent.map((r) => <button key={r.path + r.server} className="btn ghost" onClick={() => open(r, true)}>{r.name}</button>)}
          </div>
        )}
      </div>
      {scanning && <Scanner onClose={() => setScanning(false)} onCode={(code) => { setScanning(false); setLink(code); const t = readGuestLink(code); if (t) open(t); else setErr("That QR code isn't a Parosa table code."); }} />}
      {confirm && (
        <Modal title="Open this restaurant?" onClose={() => setConfirm(null)}>
          <div className="stack">
            <p>This restaurant runs Parosa on its own server at <b>{new URL(confirm.server).host}</b>. Only open it if you're at that restaurant.</p>
            <div className="row"><button className="btn primary" onClick={() => { const c = confirm; setConfirm(null); open(c, true); }}>Open</button><button className="btn" onClick={() => setConfirm(null)}>Cancel</button></div>
          </div>
        </Modal>
      )}
    </div>
  );
}

interface Detector { detect(src: HTMLVideoElement): Promise<{ rawValue: string }[]> }

function Scanner({ onClose, onCode }: { onClose: () => void; onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let stream: MediaStream | null = null;
    let stop = false;
    const Det = (window as unknown as { BarcodeDetector: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        video.current!.srcObject = stream;
        await video.current!.play();
        const det = new Det({ formats: ["qr_code"] });
        while (!stop) {
          const found = await det.detect(video.current!).catch(() => []);
          if (found[0]) return onCode(found[0].rawValue);
          await new Promise((r) => setTimeout(r, 300));
        }
      } catch {
        setErr("The camera isn't available. Paste the link instead.");
      }
    })();
    return () => {
      stop = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onCode]);
  return (
    <Modal title="Scan the QR code" onClose={onClose}>
      {err ? <div className="error">{err}</div> : <video ref={video} playsInline muted style={{ width: "100%", borderRadius: 12 }} />}
    </Modal>
  );
}
