"use client";

import { drain, triggerFlush } from "./decisionFlusher";
import { readQueue, type QueueKey } from "./decisionQueue";

export const PAUSE_PREFLUSH_BOUND_MS = 2_000;

export type SessionStatus = "active" | "paused" | "completed" | "abandoned";

async function preflushBounded(key: QueueKey): Promise<void> {
  await Promise.race([
    triggerFlush(key).catch(() => undefined),
    new Promise<void>((resolve) => {
      setTimeout(resolve, PAUSE_PREFLUSH_BOUND_MS);
    }),
  ]);
}

export async function patchSessionStatus(key: QueueKey, status: SessionStatus): Promise<Response> {
  if (status === "paused") {
    await preflushBounded(key);
  } else if (status === "completed" || status === "abandoned") {
    await drain([key]);
    if (readQueue(key).length > 0) {
      throw new Error("Some answers are still on their way — this can finish once they land.");
    }
  }
  return fetch(`/api/sessions/${key.sessionId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });
}
