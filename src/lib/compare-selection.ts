import type { CollectionPreferenceItem, Item, RankBucket } from "@/types";

const COMPARABLE_BUCKETS: ReadonlySet<RankBucket> = new Set<RankBucket>(["top", "high"]);

export function selectComparableItems(
  items: readonly Item[],
  preferences: readonly CollectionPreferenceItem[],
): Item[] {
  const bucketOf = new Map(preferences.map((p) => [p.itemId, p.rankBucket]));
  return items.filter((item) => {
    const bucket = bucketOf.get(item.id);
    return item.deletedAt === null && bucket !== undefined && COMPARABLE_BUCKETS.has(bucket);
  });
}
