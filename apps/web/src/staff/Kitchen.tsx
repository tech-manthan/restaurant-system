import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { OrderStatus } from "@parosa/shared";
import { api } from "../lib/api";
import { orderWhere, timeAgo } from "../lib/format";
import type { Order } from "../lib/types";
import { useOrderEvents } from "../lib/useLiveOrders";
import { useSession } from "../session";
import { Loading, useAsync } from "../components/ui";
import { ParosaMark } from "../components/Logo";

const LATE_MIN = 15;

function beep() {
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.15, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.4);
  } catch {
    /* sound not allowed yet */
  }
}

export function KitchenPage() {
  const { me, has, can } = useSession();
  const stations = has("hardware") ? me?.tenant.settings.hardware.stations ?? [] : [];
  const [station, setStation] = useState(() => localStorage.getItem("parosa.kds.station") ?? "");
  const stationOk = stations.some((s) => s.id === station) ? station : "";
  const res = useAsync(() => api<{ orders: Order[] }>(`/api/kitchen/orders${stationOk ? `?station=${encodeURIComponent(stationOk)}` : ""}`), [stationOk]);
  const [awake, setAwake] = useState(false);
  // a kitchen tablet should stay on while the screen is open
  useEffect(() => {
    if (!awake) return;
    let lock: { release: () => Promise<void> } | null = null;
    const wl = (navigator as unknown as { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock;
    const get = () => wl?.request("screen").then((l) => { lock = l; }).catch(() => {});
    void get();
    const again = () => { if (document.visibilityState === "visible") void get(); };
    document.addEventListener("visibilitychange", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
      void lock?.release();
    };
  }, [awake]);
  const [, tick] = useState(0);
  const [sound, setSound] = useState(false);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const known = useRef<Set<string> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useOrderEvents(() => void res.reload());
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  // flash and chime for orders that weren't on screen before
  useEffect(() => {
    const ids = new Set((res.data?.orders ?? []).map((o) => o.id));
    if (known.current) {
      const added = [...ids].filter((id) => !known.current!.has(id));
      if (added.length) {
        setFresh(new Set(added));
        if (sound) beep();
        setTimeout(() => setFresh(new Set()), 1500);
      }
    }
    if (res.data) known.current = ids;
  }, [res.data, sound]);

  if (!has("kds")) {
    return <div className="kds"><p>The kitchen screen is turned off for this restaurant. An owner can turn it on in Settings.</p></div>;
  }
  if (!res.data) return <div className="kds"><Loading error={res.error} /></div>;

  async function move(o: Order, status: OrderStatus) {
    setError(null);
    try {
      await api(`/api/orders/${o.id}/status`, { body: { status } });
      void res.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const orders = [...res.data.orders].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const cols: { title: string; list: Order[] }[] = [
    { title: "New", list: orders.filter((o) => o.status === "placed" || o.status === "accepted") },
    { title: "Preparing", list: orders.filter((o) => o.status === "preparing") },
    { title: "Ready", list: orders.filter((o) => o.status === "ready") },
  ];
  const name = me?.tenant.branding.displayName || me?.tenant.name;

  return (
    <div className="kds">
      <div className="kds-head">
        <div className="row">
          <ParosaMark size={32} dark />
          <h1 style={{ color: "#fff" }}>Kitchen</h1>
          <span style={{ color: "#94a3b8" }}>{name}</span>
        </div>
        <div className="row">
          {stations.length > 0 && (
            <select className="input" style={{ maxWidth: 180 }} aria-label="Station" value={stationOk} onChange={(e) => { setStation(e.target.value); localStorage.setItem("parosa.kds.station", e.target.value); }}>
              <option value="">All stations</option>
              {stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
          <label className="check" style={{ color: "#cbd5e1" }}>
            <input type="checkbox" checked={awake} onChange={(e) => setAwake(e.target.checked)} /> Keep screen on
          </label>
          <button className="btn sm" onClick={() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {})}>Full screen</button>
          <label className="check" style={{ color: "#cbd5e1" }}>
            <input type="checkbox" checked={sound} onChange={(e) => { setSound(e.target.checked); if (e.target.checked) beep(); }} /> Sound for new orders
          </label>
          {me?.user.role !== "kitchen" && <Link className="btn sm" to="/app">Back to dashboard</Link>}
        </div>
      </div>
      {error && <div className="error" role="alert" style={{ marginBottom: 12 }}>{error}</div>}
      <div className="kds-cols">
        {cols.map((c) => (
          <section key={c.title} className="kds-col" aria-label={c.title}>
            <h2>{c.title} <span className="count">{c.list.length}</span></h2>
            {c.list.length === 0 && <div style={{ color: "#64748b" }}>Nothing here</div>}
            {c.list.map((o) => {
              const mins = (Date.now() - new Date(o.created_at).getTime()) / 60000;
              return (
                <article key={o.id} className={`kt ${mins > LATE_MIN && o.status !== "ready" ? "late" : ""} ${fresh.has(o.id) ? "new" : ""}`}>
                  <div className="kt-head">
                    <span className="kt-num">#{o.number}</span>
                    <span style={{ color: "#94a3b8" }}>
                      {orderWhere(o)} · {timeAgo(o.created_at)}
                    </span>
                  </div>
                  <ul className="kt-items">
                    {o.items.map((i) => (
                      <li key={i.id}>
                        <b>{i.qty}×</b>{i.name}
                        {i.addons.length > 0 && <div className="sub">+ {i.addons.map((a) => a.name).join(", ")}</div>}
                        {i.notes && <div className="sub">“{i.notes}”</div>}
                      </li>
                    ))}
                  </ul>
                  {o.notes && <div className="sub" style={{ color: "#fbbf24", marginBottom: 8 }}>Note: {o.notes}</div>}
                  <div className="row">
                    {o.status === "placed" && <button className="btn" onClick={() => move(o, "accepted")}>Accept</button>}
                    {(o.status === "placed" || o.status === "accepted") && <button className="btn primary" onClick={() => move(o, "preparing")}>Start</button>}
                    {o.status === "preparing" && <button className="btn primary" onClick={() => move(o, "ready")}>Ready</button>}
                    {o.status === "ready" && can("manager", "cashier", "waiter") && <button className="btn" onClick={() => move(o, "served")}>Served</button>}
                  </div>
                </article>
              );
            })}
          </section>
        ))}
      </div>
    </div>
  );
}
