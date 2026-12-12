"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { listPendingKeysForCurator, sweepExpired, type QueueKey } from "./decisionQueue";
import { dismissNotice, drain, getNoticeSet } from "./decisionFlusher";
import { PendingNotices } from "./pendingNotices";

export const GATE_REVEAL_BOUND_MS = 5_000;

export const GATE_WAITING_LINE = "Gathering up the answers you already gave — just a moment";
export const GATE_CATCHUP_LINE =
  "A few of your answers are still on their way — everything here catches up in a moment";

/**
 * Crash/pause/completion recovery (spec §3.4): before any sort surface renders
 * from stale server-selected data, drain this curator's pending queues through
 * the SAME module engine (a drain already started by a trigger hook is awaited,
 * never raced — F12), refresh, and only then mount the children — a conditional
 * mount, never CSS-hide, so a round component can never copy a stale queue into
 * client state. The children are the already-fetched server subtree; this gate
 * defers mounting, it fetches nothing.
 */
export function PendingDecisionsGate({
  curatorId,
  collectionId,
  children,
}: {
  curatorId: string;
  collectionId: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [pendingKeys] = useState<QueueKey[]>(() => listPendingKeysForCurator(curatorId));
  const recovering = pendingKeys.length > 0;
  const [drained, setDrained] = useState(!recovering);
  const [boundedReveal, setBoundedReveal] = useState(false);
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    if (!recovering) {
      sweepExpired(Date.now());
      return;
    }
    const bound = setTimeout(() => setBoundedReveal(true), GATE_REVEAL_BOUND_MS);
    dismissNotice({ kind: "auth_required" });
    void drain(pendingKeys, { recovery: true }).finally(() => {
      clearTimeout(bound);
      sweepExpired(Date.now());
      if (getNoticeSet().some((n) => n.kind === "auth_required")) {
        setDrained(true);
        return;
      }
      startTransition(() => {
        router.refresh();
        setDrained(true);
      });
    });
  }, [recovering, pendingKeys, router]);

  const revealed = !recovering || boundedReveal || (drained && !isPending);

  return (
    <>
      {recovering && (
        <div className="mx-auto max-w-xl space-y-2 empty:hidden">
          {!revealed && <PendingNotices collectionId={collectionId} />}
          {revealed && !drained && (
            <p role="status" className="rounded-control bg-content-soft px-4 py-3 text-sm text-ink-soft">
              {GATE_CATCHUP_LINE}
            </p>
          )}
        </div>
      )}
      {revealed ? children : (
        <p role="status" className="mx-auto max-w-xl text-sm text-ink-soft">
          {GATE_WAITING_LINE}
        </p>
      )}
    </>
  );
}
