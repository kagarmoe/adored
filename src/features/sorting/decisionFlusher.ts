"use client";

import { useEffect } from "react";
import { withWebLock } from "@/lib/web-lock";
import { BatchEntrySchema, type BatchResult } from "@/lib/decision-batch-schema";
import {
  PENDING_CHANGED_EVENT,
  deleteQueue,
  pendingStorageKey,
  quarantineEntries,
  readQueue,
  readQueueCollectionId,
  removeEntries,
  type PendingEntry,
  type QueueKey,
} from "./decisionQueue";

export interface DrainOptions {
  recovery?: boolean;
  keepalive?: boolean;
}

export type AckOutcome =
  | { status: "created" | "duplicate" }
  | { status: "rejected"; reason?: string };

export type FlushNotice =
  | { kind: "rejected_unknown_item"; count: number; collectionId: string | undefined }
  | { kind: "quarantined"; count: number; collectionId: string | undefined }
  | { kind: "session_conflict"; sessionId: string; collectionId: string | undefined }
  | { kind: "closed_session_discarded" }
  | { kind: "disposition_superseded"; collectionId: string | undefined }
  | { kind: "auth_required" };

export const BACKOFF_MS = [1_000, 4_000, 15_000, 60_000] as const;
export const FLUSH_PENDING_THRESHOLD = 5;
export const FLUSH_AFTER_OLDEST_MS = 4_000;
const BATCH_CHUNK = 50;

type DecisionEntry = Extract<PendingEntry, { kind: "decision" }>;
type DispositionEntry = Extract<PendingEntry, { kind: "disposition" }>;

type StepResult = "done" | "continue" | "stop" | "backoff";

interface DrainRun {
  opts: DrainOptions;
  collectionId: string | undefined;
  rejected: number;
  quarantined: number;
}

const drains = new Map<string, { promise: Promise<void>; run: DrainRun }>();
const attempts = new Map<string, number>();
const backoffPreempts = new Map<string, () => void>();
const keepaliveNext = new Set<string>();
const currentNotices = new Map<string, FlushNotice>();
const ackWaiters = new Map<string, Array<(o: AckOutcome) => void>>();
const ackOutcomes = new Map<string, AckOutcome>();
const ACK_OUTCOME_BUFFER = 200;
const inFlightEntries = new Set<string>();

function lockName(key: QueueKey): string {
  return `adored.flush.v1.${key.curatorId}.${key.sessionId}`;
}

export function noticeKey(n: FlushNotice): string {
  switch (n.kind) {
    case "auth_required":
    case "closed_session_discarded":
      return n.kind;
    case "session_conflict":
      return `${n.kind}\u0000${n.collectionId ?? ""}\u0000${n.sessionId}`;
    default:
      return `${n.kind}\u0000${n.collectionId ?? ""}`;
  }
}

let noticeSet: readonly FlushNotice[] = [];
const noticeSetListeners = new Set<() => void>();

function publishNoticeSet(): void {
  noticeSet = [...currentNotices.values()];
  for (const listener of [...noticeSetListeners]) listener();
}

function emitNotice(notice: FlushNotice): void {
  currentNotices.set(noticeKey(notice), notice);
  publishNoticeSet();
}

export function subscribeNoticeSet(listener: () => void): () => void {
  noticeSetListeners.add(listener);
  return () => void noticeSetListeners.delete(listener);
}

export function getNoticeSet(): readonly FlushNotice[] {
  return noticeSet;
}

export function dismissNotice(notice: FlushNotice): void {
  if (currentNotices.delete(noticeKey(notice))) publishNoticeSet();
}

function ackId(storageKey: string, clientKey: string): string {
  return `${storageKey}\u0000${clientKey}`;
}

function resolveAck(storageKey: string, clientKey: string, outcome: AckOutcome): void {
  const id = ackId(storageKey, clientKey);
  const waiters = ackWaiters.get(id);
  if (waiters !== undefined) {
    ackWaiters.delete(id);
    for (const waiter of waiters) waiter(outcome);
    return;
  }
  ackOutcomes.set(id, outcome);
  if (ackOutcomes.size > ACK_OUTCOME_BUFFER) {
    const oldest = ackOutcomes.keys().next().value;
    if (oldest !== undefined) ackOutcomes.delete(oldest);
  }
}

export function isInFlight(key: QueueKey, clientKey: string): boolean {
  return inFlightEntries.has(ackId(pendingStorageKey(key), clientKey));
}

export function awaitAck(key: QueueKey, clientKey: string): Promise<AckOutcome> {
  const id = ackId(pendingStorageKey(key), clientKey);
  const buffered = ackOutcomes.get(id);
  if (buffered !== undefined) {
    ackOutcomes.delete(id);
    return Promise.resolve(buffered);
  }
  return new Promise<AckOutcome>((resolve) => {
    const waiters = ackWaiters.get(id) ?? [];
    waiters.push(resolve);
    ackWaiters.set(id, waiters);
  });
}


export function drain(keys: QueueKey[], opts: DrainOptions = {}): Promise<void> {
  if (keys.length === 1) return drainKey(keys[0], opts);
  return Promise.all(keys.map((key) => drainKey(key, opts))).then(() => undefined);
}

export function triggerFlush(key: QueueKey): Promise<void> {
  return drain([key]);
}

function drainKey(key: QueueKey, opts: DrainOptions): Promise<void> {
  const storageKey = pendingStorageKey(key);
  const inFlight = drains.get(storageKey);
  if (inFlight !== undefined) {
    if (opts.recovery) inFlight.run.opts.recovery = true;
    return inFlight.promise;
  }
  const run: DrainRun = { opts: { ...opts }, collectionId: readQueueCollectionId(key), rejected: 0, quarantined: 0 };
  const promise = runDrain(key, run).finally(() => {
    if (drains.get(storageKey)?.promise === promise) drains.delete(storageKey);
  });
  drains.set(storageKey, { promise, run });
  return promise;
}

async function runDrain(key: QueueKey, run: DrainRun): Promise<void> {
  const storageKey = pendingStorageKey(key);
  try {
    for (;;) {
      const step = await withWebLock(lockName(key), () => performStep(key, run));
      if (step === "continue") continue;
      if (step === "backoff") {
        const attempt = attempts.get(storageKey) ?? 0;
        attempts.set(storageKey, attempt + 1);
        await backoffWait(storageKey, BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]);
        continue;
      }
      return;
    }
  } finally {
    const { collectionId } = run;
    if (run.rejected > 0) emitNotice({ kind: "rejected_unknown_item", count: run.rejected, collectionId });
    if (run.quarantined > 0) emitNotice({ kind: "quarantined", count: run.quarantined, collectionId });
  }
}

async function performStep(key: QueueKey, drainRun: DrainRun): Promise<StepResult> {
  const entries = readQueue(key);
  if (entries.length === 0) return "done";
  const head = entries[0];
  if (head.kind === "decision") return flushDecisionRun(key, entries, drainRun);
  return flushDisposition(key, head, drainRun);
}

function quarantine(key: QueueKey, entries: PendingEntry[], drainRun: DrainRun): void {
  quarantineEntries(key, entries);
  removeEntries(
    key,
    entries.map((e) => e.clientKey),
  );
  drainRun.quarantined += entries.length;
  const storageKey = pendingStorageKey(key);
  for (const entry of entries) {
    resolveAck(storageKey, entry.clientKey, { status: "rejected", reason: "quarantined" });
  }
}

function consumeKeepalive(storageKey: string, opts: DrainOptions): boolean {
  if (keepaliveNext.delete(storageKey)) return true;
  return opts.keepalive === true;
}

async function flushDecisionRun(
  key: QueueKey,
  entries: PendingEntry[],
  drainRun: DrainRun,
): Promise<StepResult> {
  const storageKey = pendingStorageKey(key);
  const run: DecisionEntry[] = [];
  for (const entry of entries) {
    if (entry.kind !== "decision") break;
    run.push(entry);
    if (run.length === BATCH_CHUNK) break;
  }

  const valid: DecisionEntry[] = [];
  const offenders: PendingEntry[] = [];
  for (const entry of run) {
    const parsed = BatchEntrySchema.safeParse({
      type: entry.type,
      decision: entry.decision,
      clientKey: entry.clientKey,
    });
    if (parsed.success) valid.push(entry);
    else offenders.push(entry);
  }
  if (offenders.length > 0) quarantine(key, offenders, drainRun);
  if (valid.length === 0) return "continue";

  const flightIds = valid.map((e) => ackId(storageKey, e.clientKey));
  for (const id of flightIds) inFlightEntries.add(id);
  try {
    let res: Response;
    try {
      res = await fetch(`/api/sessions/${key.sessionId}/decisions/batch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        keepalive: consumeKeepalive(storageKey, drainRun.opts),
        body: JSON.stringify({
          decisions: valid.map((e) => ({ type: e.type, decision: e.decision, clientKey: e.clientKey })),
        }),
      });
    } catch {
      return "backoff";
    }

    if (res.ok) {
      attempts.set(storageKey, 0);
      dismissNotice({ kind: "auth_required" });
      let results: BatchResult[] = [];
      try {
        results = ((await res.json()) as { results?: BatchResult[] }).results ?? [];
      } catch {
        results = [];
      }
      const byClientKey = new Map(results.map((r) => [r.clientKey, r]));
      const ackedKeys: string[] = [];
      for (const entry of valid) {
        const result = byClientKey.get(entry.clientKey);
        let outcome: AckOutcome;
        if (result?.status === "rejected") {
          outcome = { status: "rejected", reason: result.reason };
          drainRun.rejected += 1;
        } else {
          outcome = { status: result?.status === "created" ? "created" : "duplicate" };
        }
        ackedKeys.push(entry.clientKey);
        resolveAck(storageKey, entry.clientKey, outcome);
      }
      removeEntries(key, ackedKeys);
      return "continue";
    }

    return handleBatchFailure(key, res.status, valid, drainRun);
  } finally {
    for (const id of flightIds) inFlightEntries.delete(id);
  }
}

function handleBatchFailure(
  key: QueueKey,
  status: number,
  sent: DecisionEntry[],
  drainRun: DrainRun,
): StepResult {
  if (status === 400) {
    quarantine(key, sent, drainRun);
    return "continue";
  }
  if (status === 401) {
    emitNotice({ kind: "auth_required" });
    return "stop";
  }
  if (status === 403) {
    return "stop";
  }
  if (status === 409) {
    if (drainRun.opts.recovery) {
      const storageKey = pendingStorageKey(key);
      for (const entry of readQueue(key)) {
        resolveAck(storageKey, entry.clientKey, { status: "rejected", reason: "closed" });
      }
      emitNotice({ kind: "closed_session_discarded" });
      deleteQueue(key);
      return "done";
    }
    emitNotice({ kind: "session_conflict", sessionId: key.sessionId, collectionId: drainRun.collectionId });
    return "stop";
  }
  if (status >= 500) return "backoff";
  return "stop";
}

async function flushDisposition(
  key: QueueKey,
  entry: DispositionEntry,
  drainRun: DrainRun,
): Promise<StepResult> {
  const storageKey = pendingStorageKey(key);
  const collectionId = readQueueCollectionId(key);
  if (collectionId === undefined) {
    quarantine(key, [entry], drainRun);
    return "continue";
  }

  const flightId = ackId(storageKey, entry.clientKey);
  inFlightEntries.add(flightId);
  let res: Response;
  try {
    if (entry.disposition === "clear") {
      res = await fetch(`/api/collections/${collectionId}/dispositions/${entry.itemId}`, {
        method: "DELETE",
        keepalive: consumeKeepalive(storageKey, drainRun.opts),
      });
    } else {
      res = await fetch(`/api/collections/${collectionId}/dispositions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        keepalive: consumeKeepalive(storageKey, drainRun.opts),
        body: JSON.stringify({ itemId: entry.itemId, disposition: entry.disposition }),
      });
    }
  } catch {
    return "backoff";
  } finally {
    inFlightEntries.delete(flightId);
  }

  if (res.ok) {
    attempts.set(storageKey, 0);
    dismissNotice({ kind: "auth_required" });
    removeEntries(key, [entry.clientKey]);
    return "continue";
  }
  if (res.status === 409) {
    removeEntries(key, [entry.clientKey]);
    emitNotice({ kind: "disposition_superseded", collectionId: drainRun.collectionId });
    return "continue";
  }
  if (res.status === 404) {
    removeEntries(key, [entry.clientKey]);
    return "continue";
  }
  if (res.status === 400) {
    quarantine(key, [entry], drainRun);
    return "continue";
  }
  if (res.status === 401) {
    emitNotice({ kind: "auth_required" });
    return "stop";
  }
  if (res.status === 403) return "stop";
  if (res.status >= 500) return "backoff";
  return "stop";
}


function backoffWait(storageKey: string, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      backoffPreempts.delete(storageKey);
      resolve();
    }, ms);
    backoffPreempts.set(storageKey, () => {
      clearTimeout(timer);
      backoffPreempts.delete(storageKey);
      resolve();
    });
  });
}

function preemptBackoff(key: QueueKey): void {
  const storageKey = pendingStorageKey(key);
  keepaliveNext.add(storageKey);
  backoffPreempts.get(storageKey)?.();
}


export function useDecisionFlusher(key: QueueKey): void {
  const { curatorId, sessionId, collectionId } = key;
  useEffect(() => {
    const effectKey: QueueKey = { curatorId, sessionId, collectionId };
    const storageKey = pendingStorageKey(effectKey);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const schedule = () => {
      clearTimer();
      const entries = readQueue(effectKey);
      if (entries.length === 0) return;
      if (entries.length >= FLUSH_PENDING_THRESHOLD) {
        void drain([effectKey]);
        return;
      }
      const oldestAt = Date.parse(entries[0].enqueuedAt);
      const dueIn = Number.isFinite(oldestAt)
        ? Math.max(0, oldestAt + FLUSH_AFTER_OLDEST_MS - Date.now())
        : 0;
      timer = setTimeout(() => {
        timer = null;
        void drain([effectKey]);
      }, dueIn);
    };
    const onPendingChanged = (event: Event) => {
      if ((event as CustomEvent<string>).detail === storageKey) schedule();
    };
    const flushForUnload = () => {
      preemptBackoff(effectKey);
      void drain([effectKey], { keepalive: true });
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushForUnload();
    };
    window.addEventListener(PENDING_CHANGED_EVENT, onPendingChanged);
    window.addEventListener("pagehide", flushForUnload);
    document.addEventListener("visibilitychange", onVisibilityChange);
    schedule();
    return () => {
      clearTimer();
      window.removeEventListener(PENDING_CHANGED_EVENT, onPendingChanged);
      window.removeEventListener("pagehide", flushForUnload);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [curatorId, sessionId, collectionId]);
}
