import type { CollectionPreferenceItem, DecisionEvent, Item } from "@/types";
import type { CollectionPreferenceItemRepository } from "@/server/repositories/implementations/CollectionPreferenceItemRepository";
import type { DecisionEventRepository } from "@/server/repositories/implementations/DecisionEventRepository";
import type { SessionRepository } from "@/server/repositories/implementations/SessionRepository";
import type { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import type { ScoringService } from "@/server/services/ScoringService";
import { loadCuratorDecisionEvents } from "@/server/services/decision-log";
import {
  deriveOrder,
  toComparisonEvents,
  type ComparisonEvent,
  type RankItem,
} from "@/lib/insertion-ranking";
import { selectComparableItems } from "@/lib/compare-selection";

export class PreferenceStateService {
  constructor(
    private preferenceRepo: CollectionPreferenceItemRepository,
    private scoringService: ScoringService,
    private itemRepo: ItemRepository,
    private sessionRepo: SessionRepository,
    private decisionRepo: DecisionEventRepository,
  ) {}

  async recalculatePreferences(
    collectionId: string,
    curatorId: string,
  ): Promise<CollectionPreferenceItem[]> {
    const events = await this.loadDecisionEvents(collectionId, curatorId);

    const items = await this.itemRepo.findByCollection(collectionId);
    const liveItemIds = new Set(items.map((i) => i.id));

    const preferences = await this.scoringService.computePreferences(
      collectionId,
      curatorId,
      liveItemIds,
      events,
    );

    const orderRankByItem = this.deriveOrderRanks(items, preferences, events);

    await this.preferenceRepo.clearOrderRanks(collectionId, curatorId);
    await this.preferenceRepo.bulkUpsert(
      preferences.map((pref) => ({
        collectionId,
        curatorId,
        itemId: pref.itemId,
        score: pref.score,
        confidence: pref.confidence,
        rankBucket: pref.rankBucket,
        comparisonCount: pref.comparisonCount,
        orderRank: orderRankByItem.get(pref.itemId) ?? null,
      })),
    );

    return this.preferenceRepo.findByCollection(collectionId, curatorId);
  }

  private deriveOrderRanks(
    items: Item[],
    preferences: CollectionPreferenceItem[],
    events: DecisionEvent[],
  ): Map<string, number> {
    if (preferences.length === 0) return new Map();

    const rankItems: RankItem[] = selectComparableItems(items, preferences)
      .map((i) => ({ id: i.id, createdAt: i.createdAt }));

    const comparisons: ComparisonEvent[] = toComparisonEvents(events);
    const { order } = deriveOrder(rankItems, comparisons);
    return new Map(order.map((id, i) => [id, i]));
  }

  private async loadDecisionEvents(
    collectionId: string,
    curatorId: string,
  ): Promise<DecisionEvent[]> {
    return loadCuratorDecisionEvents(this.sessionRepo, this.decisionRepo, collectionId, curatorId);
  }

  async getItemPreferences(
    collectionId: string,
    curatorId: string,
  ): Promise<CollectionPreferenceItem[]> {
    return this.preferenceRepo.findByCollection(collectionId, curatorId);
  }
}
