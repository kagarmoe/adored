import { ulid } from "ulid";

export interface QueueKey {
  curatorId: string;
  sessionId: string;
  collectionId?: string;
}

export type PendingEntry =
  | {
      kind: "decision";
      clientKey: string;
      type: "triage" | "pairwise_compare" | "usage";
      decision: Record<string, unknown>;
      enqueuedAt: string;
    }
  | {
      kind: "disposition";
      clientKey: string;
      itemId: string;
      disposition: "set_aside" | "deferred" | "clear";
      enqueuedAt: string;
    };

interface Envelope {
  v: 1;
  curatorId: string;
  sessionId: string;
  collectionId?: string;
  entries: PendingEntry[];
}

const PENDING_PREFIX = "adored.pending.v1.";
const QUARANTINE_PREFIX = "adored.quarantine.v1.";
const QUARANTINE_CAP = 50;
export const GC_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const PENDING_CHANGED_EVENT = "adored:pending-changed";

export function newClientKey(): string {
  return ulid().toLowerCase();
}

export function pendingStorageKey(key: QueueKey): string {
  return `${PENDING_PREFIX}${key.curatorId}.${key.sessionId}`;
}

export function quarantineStorageKey(key: QueueKey): string {
  return `${QUARANTINE_PREFIX}${key.curatorId}.${key.sessionId}`;
}

function parseEnvelope(raw: string | null): Envelope | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const env = parsed as Partial<Envelope>;
    if (env.v !== 1) return null;
    if (typeof env.curatorId !== "string" || typeof env.sessionId !== "string") return null;
    if (!Array.isArray(env.entries)) return null;
    return env as Envelope;
  } catch {
    return null;
  }
}

function readVerifiedEnvelope(storageKey: string, key: QueueKey): Envelope | null {
  if (typeof window === "undefined") return null;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(storageKey);
  } catch {
    return null;
  }
  const env = parseEnvelope(raw);
  if (env === null) return null;
  if (env.curatorId !== key.curatorId || env.sessionId !== key.sessionId) return null;
  return env;
}

function writeEnvelope(storageKey: string, env: Envelope): void {
  window.localStorage.setItem(storageKey, JSON.stringify(env));
  try {
    window.dispatchEvent(new CustomEvent(PENDING_CHANGED_EVENT, { detail: storageKey }));
  } catch {
  }
}

export function readQueue(key: QueueKey): PendingEntry[] {
  return readVerifiedEnvelope(pendingStorageKey(key), key)?.entries ?? [];
}

export function readQueueCollectionId(key: QueueKey): string | undefined {
  const stored = readVerifiedEnvelope(pendingStorageKey(key), key)?.collectionId;
  return typeof stored === "string" ? stored : key.collectionId;
}

export type EnqueueResult = "persisted" | "needs_fallback";

export async function enqueue(
  key: QueueKey,
  entry: PendingEntry,
  onQuotaExceeded?: () => Promise<void>,
): Promise<EnqueueResult> {
  if (typeof window === "undefined") return "needs_fallback";
  const storageKey = pendingStorageKey(key);
  const build = (): Envelope => {
    const existing = readVerifiedEnvelope(storageKey, key);
    return {
      v: 1,
      curatorId: key.curatorId,
      sessionId: key.sessionId,
      collectionId: existing?.collectionId ?? key.collectionId,
      entries: [...(existing?.entries ?? []), entry],
    };
  };
  try {
    writeEnvelope(storageKey, build());
    return "persisted";
  } catch {
    if (onQuotaExceeded) {
      try {
        await onQuotaExceeded();
        writeEnvelope(storageKey, build());
        return "persisted";
      } catch {
        return "needs_fallback";
      }
    }
    return "needs_fallback";
  }
}

function rewriteEntries(key: QueueKey, next: (entries: PendingEntry[]) => PendingEntry[]): boolean {
  if (typeof window === "undefined") return false;
  const storageKey = pendingStorageKey(key);
  const env = readVerifiedEnvelope(storageKey, key);
  if (env === null) return false;
  const entries = next(env.entries);
  if (entries.length === env.entries.length) return false;
  try {
    if (entries.length === 0) {
      window.localStorage.removeItem(storageKey);
    } else {
      writeEnvelope(storageKey, { ...env, entries });
    }
    return true;
  } catch {
    return false;
  }
}

export function removeEntries(key: QueueKey, clientKeys: string[]): void {
  const drop = new Set(clientKeys);
  rewriteEntries(key, (entries) => entries.filter((e) => !drop.has(e.clientKey)));
}

export function removeQueued(key: QueueKey, clientKey: string): boolean {
  return rewriteEntries(key, (entries) => entries.filter((e) => e.clientKey !== clientKey));
}

export function quarantineEntries(key: QueueKey, entries: PendingEntry[]): void {
  if (typeof window === "undefined" || entries.length === 0) return;
  const storageKey = quarantineStorageKey(key);
  const existing = readVerifiedEnvelope(storageKey, key)?.entries ?? [];
  const kept = [...existing, ...entries].slice(-QUARANTINE_CAP);
  try {
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({ v: 1, curatorId: key.curatorId, sessionId: key.sessionId, entries: kept }),
    );
  } catch {
  }
}

export function readQuarantine(key: QueueKey): PendingEntry[] {
  return readVerifiedEnvelope(quarantineStorageKey(key), key)?.entries ?? [];
}

function allStorageKeys(): string[] {
  const keys: string[] = [];
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k !== null) keys.push(k);
    }
  } catch {
  }
  return keys;
}

export function listPendingKeysForCurator(curatorId: string): QueueKey[] {
  if (typeof window === "undefined") return [];
  const prefix = `${PENDING_PREFIX}${curatorId}.`;
  const out: QueueKey[] = [];
  for (const storageKey of allStorageKeys()) {
    if (!storageKey.startsWith(prefix)) continue;
    const sessionId = storageKey.slice(prefix.length);
    const key: QueueKey = { curatorId, sessionId };
    const env = readVerifiedEnvelope(storageKey, key);
    if (env === null) continue;
    out.push(typeof env.collectionId === "string" ? { ...key, collectionId: env.collectionId } : key);
  }
  return out;
}

export function deleteQueue(key: QueueKey): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(pendingStorageKey(key));
  } catch {
  }
}

export function sweepExpired(nowMs: number): void {
  if (typeof window === "undefined") return;
  const doomed: string[] = [];
  for (const storageKey of allStorageKeys()) {
    if (!storageKey.startsWith(PENDING_PREFIX) && !storageKey.startsWith(QUARANTINE_PREFIX)) continue;
    let newest = 0;
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(storageKey);
    } catch {
      continue;
    }
    const env = parseEnvelope(raw);
    for (const entry of env?.entries ?? []) {
      const at = Date.parse((entry as { enqueuedAt?: string }).enqueuedAt ?? "");
      if (Number.isFinite(at) && at > newest) newest = at;
    }
    if (nowMs - newest > GC_TTL_MS) doomed.push(storageKey);
  }
  for (const storageKey of doomed) {
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
    }
  }
}
