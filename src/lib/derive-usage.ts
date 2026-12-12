import { compareByCreatedAtThenId } from "@/lib/decision-order";
import type { DecisionEvent, UsageDecision } from "@/types";

export type UsageAnswer = "uses" | "not_uses";

export function deriveUsage(
  events: readonly DecisionEvent[],
  liveItemIds: ReadonlySet<string>,
): Map<string, UsageAnswer> {
  const usage = events
    .filter((e) => e.type === "usage")
    .sort(compareByCreatedAtThenId);
  const byItem = new Map<string, UsageAnswer>();
  for (const e of usage) {
    const d = e.decision as UsageDecision;
    if (liveItemIds.has(d.itemId)) byItem.set(d.itemId, d.result);
  }
  return byItem;
}
