import type { Item } from "@/types";
import type { UsageAnswer } from "@/lib/derive-usage";
import { ItemCard } from "@/features/items/ItemCard";
import { MostLovedHero } from "@/features/results/MostLovedHero";
import { effectiveBucket, type Bucket } from "@/lib/results-buckets";

/** The minimal per-row shape both the live Standing and a finalized snapshot
 *  share: a stable key, the item id, and the two bucket fields effectiveBucket
 *  reads. Live preferences carry no manual overlay, so manualBucket is null. */
export interface RankedRow {
  id: string;
  itemId: string;
  computedBucket: Bucket;
  manualBucket: Bucket | null;
}

export interface RankedJoinedRow {
  ri: RankedRow;
  item: Item;
}

interface RankedResultsProps {
  /** The loved tail (top/high/medium), most-loved first. loved[0] is the hero. */
  loved: RankedJoinedRow[];
  /** The Onward tail (low), asked forward — never tallied. */
  onward: RankedJoinedRow[];
  collectionId: string;
  coverUrl: (itemId: string) => string | undefined;
  /** Epic S1: the live usage fold, keyed by itemId. A row whose item is in the
   *  map gets a quiet usage chip; an absent item gets none (undecided). The raw
   *  event log is NEVER passed here — only this small derived map (DATA-6). */
  usageByItemId?: ReadonlyMap<string, UsageAnswer>;
}

/** The affirmation composition for a saved ranking (`/collections/[id]/results/[resultNumber]`):
 *  most-loved hero → the full ranking → the forward-framed Onward section → an affirmation close.
 *  The caller derives loved/onward from the partitionRanked/effectiveBucket source (TONE #1
 *  affirmation-first, no counts). The welcome walkthrough's `WelcomeStanding` mirrors this shape
 *  with its own rows. */
export function RankedResults({ loved, onward, collectionId, coverUrl, usageByItemId }: RankedResultsProps) {
  return (
    <div className="space-y-8">
      {loved.length > 0 && (
        <MostLovedHero
          item={loved[0].item}
          collectionId={collectionId}
          heroPhotoUrl={coverUrl(loved[0].item.id)}
        />
      )}
      {loved.length > 1 && (
        <section className="space-y-4">
          <h2 className="font-display text-2xl text-ink">The full ranking</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
            {loved.slice(1).map(({ ri, item }) => (
              <ItemCard
                key={ri.id}
                item={item}
                collectionId={collectionId}
                heroPhotoUrl={coverUrl(item.id)}
                bucket={effectiveBucket(ri)}
                usage={usageByItemId?.get(item.id)}
              />
            ))}
          </div>
        </section>
      )}

      {loved.length === 0 && onward.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-display text-3xl text-ink">You&rsquo;ve made your choices.</h2>
          <p className="text-lg text-ink">You sat with each one and let yourself feel clearly. That clarity is the gift here — and it&rsquo;s yours.</p>
        </section>
      )}

      {onward.length > 0 && (
        <section className="space-y-4 pt-2">
          <div className="space-y-1">
            <h2 className="font-display text-xl text-ink-soft">
              <span className="block text-sm font-semibold uppercase tracking-wide">Onward</span>
              <span>Where these go next</span>
            </h2>
            <p className="text-ink-soft">These are ready to move on &mdash; to a new home, or simply on from here.</p>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
            {onward.map(({ ri, item }) => (
              <ItemCard
                key={ri.id}
                item={item}
                collectionId={collectionId}
                heroPhotoUrl={coverUrl(item.id)}
                bucket={effectiveBucket(ri)}
                usage={usageByItemId?.get(item.id)}
              />
            ))}
          </div>
        </section>
      )}

      <p className="font-display text-xl text-ink">
        {loved.length > 0
          ? "What you love most is at the top."
          : "You looked, honestly, at every one. That took something."}
      </p>
    </div>
  );
}
