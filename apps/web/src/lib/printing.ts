import type { Printer } from "@parosa/shared";
import { api } from "./api";

/**
 * Printing receipts and kitchen tickets. Network printers print from the server (self-host);
 * a USB or Bluetooth thermal printer prints straight from Chrome through Web Serial;
 * anything else goes through the browser's print dialog.
 */
type Kind = "kot" | "receipt" | "test";

interface SerialPortLike {
  open(o: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  writable: WritableStream<Uint8Array> | null;
}
interface SerialLike {
  getPorts(): Promise<SerialPortLike[]>;
  requestPort(): Promise<SerialPortLike>;
}
const serial = () => (navigator as unknown as { serial?: SerialLike }).serial;

export const serialSupported = () => Boolean(serial());

function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function writeSerial(bytes: Uint8Array, ask: boolean) {
  const s = serial();
  if (!s) throw new Error("This browser can't reach USB printers. Use Chrome or Edge on a computer, or print through the browser.");
  let port = (await s.getPorts())[0];
  if (!port) {
    if (!ask) throw new Error("Connect the printer once from Printers & hardware first");
    port = await s.requestPort();
  }
  await port.open({ baudRate: 9600 });
  try {
    const w = port.writable!.getWriter();
    await w.write(bytes);
    w.releaseLock();
  } finally {
    await port.close();
  }
}

/** Print plain text on a slip-sized page through a hidden frame. */
export function browserPrint(text: string, widthMm: 58 | 80) {
  const f = document.createElement("iframe");
  f.setAttribute("aria-hidden", "true");
  f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(f);
  const doc = f.contentDocument!;
  const pre = doc.createElement("pre");
  pre.textContent = text;
  const style = doc.createElement("style");
  style.textContent = `@page { size: ${widthMm}mm auto; margin: 2mm } body { margin: 0 } pre { font: 11px/1.25 ui-monospace, monospace; white-space: pre-wrap; margin: 0 }`;
  doc.head.appendChild(style);
  doc.body.appendChild(pre);
  setTimeout(() => {
    f.contentWindow?.print();
    setTimeout(() => f.remove(), 1000);
  }, 50);
}

/** The Parosa desktop app can reach printers on the restaurant's network itself. */
interface DesktopBridge { printRaw(host: string, port: number, base64: string): Promise<void> }
export const desktop = (): DesktopBridge | undefined => (window as unknown as { parosaDesktop?: DesktopBridge }).parosaDesktop;

export async function printTicket(p: Printer, kind: Kind, orderId?: string, opts: { ask?: boolean } = {}) {
  const d = desktop();
  if (p.connection === "network" && d) {
    const q = new URLSearchParams({ printerId: p.id, kind, ...(orderId ? { orderId } : {}) });
    const t = await api<{ base64: string; copies: number }>(`/api/hardware/ticket?${q}`);
    for (let i = 0; i < t.copies; i++) await d.printRaw(p.host, p.port, t.base64);
    return;
  }
  if (p.connection === "network") {
    await api("/api/hardware/print", { body: { printerId: p.id, kind, orderId } });
    return;
  }
  const q = new URLSearchParams({ printerId: p.id, kind, ...(orderId ? { orderId } : {}) });
  const t = await api<{ base64: string; text: string; copies: number }>(`/api/hardware/ticket?${q}`);
  if (p.connection === "serial") {
    const bytes = fromBase64(t.base64);
    for (let i = 0; i < t.copies; i++) await writeSerial(bytes, opts.ask ?? false);
  } else {
    browserPrint(Array.from({ length: t.copies }, () => t.text).join("\n\n\n"), p.widthMm);
  }
}

export async function openDrawer(p: Printer) {
  const d = desktop();
  if (p.connection === "network" && d) {
    // ESC p 0 25 250: pulse the drawer on pin 2
    await d.printRaw(p.host, p.port, btoa(String.fromCharCode(0x1b, 0x40, 0x1b, 0x70, 0, 25, 250)));
    return;
  }
  const r = await api<{ ok?: boolean; base64?: string }>("/api/hardware/drawer", { body: { printerId: p.id } });
  if (r.base64 && p.connection === "serial") await writeSerial(fromBase64(r.base64), false);
}

/** Print to every printer of that role set to print by itself. Returns any problems. */
export async function autoPrint(printers: Printer[], kind: "kot" | "receipt", orderId: string): Promise<string[]> {
  const role = kind === "kot" ? "kitchen" : "receipt";
  const errors: string[] = [];
  for (const p of printers.filter((x) => x.role === role && x.autoPrint)) {
    try {
      await printTicket(p, kind, orderId);
    } catch (e) {
      const m = (e as Error).message;
      errors.push(m.startsWith(`${p.name}:`) ? m : `${p.name}: ${m}`);
    }
  }
  return errors;
}
