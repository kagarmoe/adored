import type {
  CollectionPreferenceItem,
  DecisionEvent,
  PairwiseDecision,
  TriageDecision,
} from "@/types";
import { compareByCreatedAtThenId } from "@/lib/decision-order";

const TIER_SEED = {
  top: 0.875,
  high: 0.625,
  medium: 0.375,
  low: 0.125,
} as const;

const UNTRIAGED_DEFAULT = TIER_SEED.medium;

type ItemState = { score: number; count: number };

export class ScoringService {
  private scoreFromTriageEvent(
    result: "top" | "high" | "medium" | "low",
  ): number {
    return TIER_SEED[result];
  }

  private calculateConfidence(comparisonCount: number): number {
    return Math.min(1.0, comparisonCount / 10);
  }

  private getBucket(score: number): "top" | "high" | "medium" | "low" {
    if (score >= 0.75) return "top";
    if (score >= 0.5) return "high";
    if (score >= 0.25) return "medium";
    return "low";
  }

  async computePreferences(
    collectionId: string,
    curatorId: string,
    liveItemIds: ReadonlySet<string>,
    events: DecisionEvent[],
  ): Promise<CollectionPreferenceItem[]> {
    const itemState = new Map<string, ItemState>();
    const ensure = (itemId: string): ItemState => {
      let state = itemState.get(itemId);
      if (!state) {
        state = { score: UNTRIAGED_DEFAULT, count: 0 };
        itemState.set(itemId, state);
      }
      return state;
    };

    const ordered = [...events].sort(compareByCreatedAtThenId);

    for (const decision of ordered) {
      if (decision.type !== "triage") continue;
      const { itemId, result } = decision.decision as TriageDecision;
      const state = ensure(itemId);
      state.score = this.scoreFromTriageEvent(result);
      state.count++;
    }

    for (const decision of ordered) {
      if (decision.type !== "pairwise_compare") continue;
      const { itemAId, itemBId, result } =
        decision.decision as PairwiseDecision;

      if (result === "skip") continue;

      ensure(itemAId).count++;
      ensure(itemBId).count++;
    }

    const preferences: CollectionPreferenceItem[] = [];
    for (const [itemId, data] of itemState) {
      if (data.count === 0) continue;
      if (!liveItemIds.has(itemId)) continue;
      preferences.push({
        id: `${collectionId}-${curatorId}-${itemId}`,
        collectionId,
        curatorId,
        itemId,
        score: data.score,
        confidence: this.calculateConfidence(data.count),
        rankBucket: this.getBucket(data.score),
        comparisonCount: data.count,
        orderRank: null,
        lastSeen: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }

    return preferences;
  }
}
