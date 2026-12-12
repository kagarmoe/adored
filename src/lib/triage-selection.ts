import type { Item, Disposition } from "@/types";

export interface TriageQueueEntry {
  item: Item;
  deferred: boolean;
}

export function selectTriageQueue(
  items: Item[],
  preferenceItemIds: Set<string>,
  dispositionByItemId: Map<string, Disposition>,
): TriageQueueEntry[] {
  const candidates = items.filter(
    (i) => !preferenceItemIds.has(i.id) && dispositionByItemId.get(i.id) !== "set_aside",
  );
  const active = candidates.filter((i) => dispositionByItemId.get(i.id) !== "deferred");
  const deferred = candidates.filter((i) => dispositionByItemId.get(i.id) === "deferred");
  return [
    ...active.map((item) => ({ item, deferred: false })),
    ...deferred.map((item) => ({ item, deferred: true })),
  ];
}
