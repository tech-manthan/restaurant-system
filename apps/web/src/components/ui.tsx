import { useCallback, useEffect, useState, type ReactNode } from "react";
import { STATUS_LABEL } from "../lib/format";

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fn, deps);
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await run());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [run]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, loading, reload, setData };
}

export function Spinner() {
  return <div className="spinner" role="status" aria-label="Loading" />;
}

export function Loading({ error }: { error?: string | null }) {
  if (error) return <div className="error">{error}</div>;
  return (
    <div className="row" style={{ padding: 24 }}>
      <Spinner /> <span className="muted">Loading…</span>
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge ${status}`}>{STATUS_LABEL[status] ?? status}</span>;
}

export function PayBadge({ status }: { status: string }) {
  const label = status === "paid" ? "Paid" : status === "pending" ? "Paying" : status === "refunded" ? "Refunded" : "Unpaid";
  return <span className={`badge ${status}`}>{label}</span>;
}

export function Veg({ veg }: { veg: boolean }) {
  return <span className={veg ? "veg" : "veg non"} role="img" aria-label={veg ? "Vegetarian" : "Non-vegetarian"} />;
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="row between" style={{ marginBottom: 14 }}>
          <h2>{title}</h2>
          <button className="btn ghost sm" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

/** Rupee text input that holds paise. */
export function MoneyInput({ value, onChange, id }: { value: number; onChange: (paise: number) => void; id?: string }) {
  const [text, setText] = useState((value / 100).toString());
  useEffect(() => setText((value / 100).toString()), [value]);
  return (
    <input
      id={id}
      className="input"
      inputMode="decimal"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (Number.isFinite(n) && n >= 0) onChange(Math.round(n * 100));
      }}
    />
  );
}
