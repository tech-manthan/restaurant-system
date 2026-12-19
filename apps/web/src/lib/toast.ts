/**
 * One toast system for every Parosa screen: staff, guests, phone and desktop apps. Anything
 * can call toast.success / error / warning / info; the <Toaster /> on the page shows them.
 */
export type ToastKind = "success" | "error" | "warning" | "info";

export interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
  /** A second, smaller line. */
  detail?: string;
  /** Play the alert sound, if sound is on for this device. */
  sound?: boolean;
}

type Listener = (list: Toast[]) => void;

const MAX = 5;
const LIFE: Record<ToastKind, number> = { success: 4000, info: 6000, warning: 8000, error: 8000 };
const FLASH_KEY = "parosa.flash";
const SOUND_KEY = "parosa.sound";

let list: Toast[] = [];
let next = 1;
const listeners = new Set<Listener>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();

function emit() {
  for (const l of listeners) l(list);
}

export function dismiss(id: number) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  list = list.filter((t) => t.id !== id);
  emit();
}

function show(kind: ToastKind, text: string, opts: { detail?: string; sound?: boolean } = {}): number {
  // the same message again inside a few seconds just stays up rather than stacking
  const same = list.find((t) => t.kind === kind && t.text === text && t.detail === opts.detail);
  if (same) {
    clearTimeout(timers.get(same.id));
    timers.set(same.id, setTimeout(() => dismiss(same.id), LIFE[kind]));
    return same.id;
  }
  const t: Toast = { id: next++, kind, text, ...opts };
  list = [...list, t].slice(-MAX);
  timers.set(t.id, setTimeout(() => dismiss(t.id), LIFE[kind]));
  emit();
  if (opts.sound && soundOn()) beep(kind);
  return t.id;
}

export const toast = {
  success: (text: string, opts?: { detail?: string; sound?: boolean }) => show("success", text, opts),
  error: (text: string, opts?: { detail?: string; sound?: boolean }) => show("error", text, opts),
  warning: (text: string, opts?: { detail?: string; sound?: boolean }) => show("warning", text, opts),
  info: (text: string, opts?: { detail?: string; sound?: boolean }) => show("info", text, opts),
};

export function onToasts(l: Listener): () => void {
  listeners.add(l);
  l(list);
  return () => listeners.delete(l);
}

export function clearToasts() {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  list = [];
  emit();
}

/** A message that survives a page change, like "your session ended" before going to sign-in. */
export function flash(kind: ToastKind, text: string) {
  try {
    sessionStorage.setItem(FLASH_KEY, JSON.stringify({ kind, text }));
  } catch {
    /* private mode */
  }
}

export function showFlash() {
  try {
    const v = sessionStorage.getItem(FLASH_KEY);
    if (!v) return;
    sessionStorage.removeItem(FLASH_KEY);
    const { kind, text } = JSON.parse(v) as { kind: ToastKind; text: string };
    show(kind, text);
  } catch {
    /* nothing saved */
  }
}

// ---- sound, chosen per device (the kitchen tablet wants it, the owner's laptop may not) ----
export function soundOn(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) === "on";
  } catch {
    return false;
  }
}

export function setSound(on: boolean) {
  localStorage.setItem(SOUND_KEY, on ? "on" : "off");
  if (on) beep("info"); // also lets the browser start audio, which it allows only after a tap
}

let ctx: AudioContext | null = null;
export function beep(kind: ToastKind) {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    ctx ??= new AC();
    const notes = kind === "warning" || kind === "error" ? [880, 660, 880] : [660, 990];
    notes.forEach((f, i) => {
      const o = ctx!.createOscillator();
      const g = ctx!.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ctx!.currentTime + i * 0.18);
      g.gain.exponentialRampToValueAtTime(0.25, ctx!.currentTime + i * 0.18 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx!.currentTime + i * 0.18 + 0.16);
      o.connect(g).connect(ctx!.destination);
      o.start(ctx!.currentTime + i * 0.18);
      o.stop(ctx!.currentTime + i * 0.18 + 0.17);
    });
  } catch {
    /* no audio on this device */
  }
}
