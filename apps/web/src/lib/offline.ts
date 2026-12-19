import type { OfflineOrderInput, OfflineSyncResult } from "@parosa/shared";
import { api, ApiError } from "./api";
import type { Category, DiningTable, MenuItem } from "./types";

/**
 * Offline billing on the device. The POS keeps a copy of the menu, saves bills made
 * without internet in a queue, and sends them when the connection is back. Each bill has
 * its own key, so sending it twice is harmless.
 */
export interface OfflineBundle {
  savedAt: string;
  /** The server's signed note that this device was online at savedAt. Bills carry it. */
  pass?: string;
  passUntil?: string;
  tax: { pricesIncludeTax: boolean; gstRegistered: boolean; defaultRateBp: number; roundToRupee: boolean };
  categories: Category[];
  items: MenuItem[];
  tables: Pick<DiningTable, "id" | "label" | "seats" | "is_active" | "sort">[];
}

export interface QueuedBill extends OfflineOrderInput {
  error?: string;
}

const k = (tenantId: string, what: string) => `parosa.offline.${what}.${tenantId}`;

function read<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, v: unknown) {
  localStorage.setItem(key, JSON.stringify(v));
  window.dispatchEvent(new Event("parosa-offline"));
}

function randomId(len: number): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
}

export function deviceId(): string {
  let id = localStorage.getItem("parosa.device");
  if (!id) {
    id = `dev-${randomId(12)}`;
    localStorage.setItem("parosa.device", id);
  }
  return id;
}

/** A failed fetch (no connection), as opposed to the server saying no. */
export function isNetworkError(e: unknown): boolean {
  return !(e instanceof ApiError) && e instanceof TypeError;
}

export function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function saveBundle(tenantId: string, b: OfflineBundle) {
  write(k(tenantId, "bundle"), b);
}

export function loadBundle(tenantId: string): OfflineBundle | null {
  return read<OfflineBundle | null>(k(tenantId, "bundle"), null);
}

export async function refreshBundle(tenantId: string): Promise<OfflineBundle | null> {
  try {
    const b = await api<OfflineBundle>(`/api/offline/bundle?deviceId=${encodeURIComponent(deviceId())}`);
    saveBundle(tenantId, b);
    return b;
  } catch {
    return loadBundle(tenantId);
  }
}

export function queued(tenantId: string): QueuedBill[] {
  return read<QueuedBill[]>(k(tenantId, "queue"), []);
}

export function nextLocalNumber(tenantId: string): number {
  const n = read<number>(k(tenantId, "counter"), 0) + 1;
  localStorage.setItem(k(tenantId, "counter"), String(n));
  return n;
}

export function queueBill(tenantId: string, bill: Omit<OfflineOrderInput, "key" | "createdAt" | "localNumber">): QueuedBill {
  const q: QueuedBill = {
    ...bill,
    key: `${deviceId()}-${Date.now().toString(36)}-${randomId(6)}`,
    createdAt: new Date().toISOString(),
    localNumber: nextLocalNumber(tenantId),
    // the pass this device holds now: the server checks the bill's time against it
    pass: loadBundle(tenantId)?.pass,
  };
  write(k(tenantId, "queue"), [...queued(tenantId), q]);
  return q;
}

export function dropBill(tenantId: string, key: string) {
  write(k(tenantId, "queue"), queued(tenantId).filter((b) => b.key !== key));
}

let syncing: Promise<OfflineSyncResult[]> | null = null;

/** Send waiting bills. Saved ones leave the queue; refused ones stay with the reason. */
export function syncNow(tenantId: string): Promise<OfflineSyncResult[]> {
  if (syncing) return syncing;
  syncing = (async () => {
    const all: OfflineSyncResult[] = [];
    try {
      let q = queued(tenantId);
      for (let i = 0; i < q.length; i += 50) {
        const batch = q.slice(i, i + 50).map(({ error: _e, ...b }) => b);
        const r = await api<{ results: OfflineSyncResult[] }>("/api/offline/sync", { body: { deviceId: deviceId(), orders: batch } });
        all.push(...r.results);
      }
      const byKey = new Map(all.map((r) => [r.key, r]));
      q = queued(tenantId)
        .filter((b) => !byKey.get(b.key)?.ok)
        .map((b) => (byKey.get(b.key)?.error ? { ...b, error: byKey.get(b.key)!.error } : b));
      write(k(tenantId, "queue"), q);
      return all;
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}
