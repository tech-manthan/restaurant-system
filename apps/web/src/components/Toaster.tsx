import { useEffect, useState } from "react";
import { dismiss, onToasts, showFlash, soundOn, setSound, type Toast } from "../lib/toast";

const ICON: Record<Toast["kind"], string> = { success: "✓", error: "!", warning: "!", info: "i" };

/** Shows the toasts. One on every page, mounted once in the app. */
export function Toaster() {
  const [list, setList] = useState<Toast[]>([]);
  useEffect(() => {
    const off = onToasts(setList);
    showFlash();
    return off;
  }, []);
  return (
    <div className="toasts" aria-live="polite" aria-relevant="additions">
      {list.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>
          <span className="toast-icon" aria-hidden="true">{ICON[t.kind]}</span>
          <div className="toast-body">
            <div>{t.text}</div>
            {t.detail && <div className="small">{t.detail}</div>}
          </div>
          <button className="toast-close" aria-label="Close" onClick={() => dismiss(t.id)}>×</button>
        </div>
      ))}
    </div>
  );
}

/** Sound on or off for alerts on this device. */
export function SoundToggle({ className = "btn sm" }: { className?: string }) {
  const [on, setOn] = useState(soundOn());
  return (
    <button className={className} aria-pressed={on} onClick={() => { setSound(!on); setOn(!on); }}>
      {on ? "Sound on" : "Sound off"}
    </button>
  );
}
