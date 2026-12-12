import { describe, expect, it } from "vitest";
import { ScoringService } from "./ScoringService";
import type {
  DecisionEvent,
  PairwiseResult,
  TriageResult,
} from "@/types";

const COLLECTION = "col-1";
const CURATOR = "cur-1";
const SESSION = "sess-1";

function triage(itemId: string, result: TriageResult): DecisionEvent {
  return {
    id: `t-${itemId}-${result}`,
    sessionId: SESSION,
    type: "triage",
    decision: { itemId, result },
    createdAt: new Date(),
  };
}

function triageAt(
  itemId: string,
  result: TriageResult,
  seq: number,
): DecisionEvent {
  return {
    id: `t-${itemId}-${String(seq).padStart(4, "0")}`,
    sessionId: SESSION,
    type: "triage",
    decision: { itemId, result },
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)),
  };
}

function pairwise(
  itemAId: string,
  itemBId: string,
  result: PairwiseResult,
): DecisionEvent {
  return {
    id: `p-${itemAId}-${itemBId}-${result}`,
    sessionId: SESSION,
    type: "pairwise_compare",
    decision: { itemAId, itemBId, result },
    createdAt: new Date(),
  };
}

function referencedItemIds(decisions: DecisionEvent[]): Set<string> {
  const ids = new Set<string>();
  for (const d of decisions) {
    if (d.type === "pairwise_compare") {
      ids.add(d.decision.itemAId);
      ids.add(d.decision.itemBId);
    } else {
      ids.add((d.decision as { itemId: string }).itemId);
    }
  }
  return ids;
}

async function scoreByItem(
  decisions: DecisionEvent[],
  liveItemIds: ReadonlySet<string> = referencedItemIds(decisions),
) {
  const prefs = await new ScoringService().computePreferences(COLLECTION, CURATOR, liveItemIds, decisions);
  return new Map(prefs.map((p) => [p.itemId, p]));
}

describe("ScoringService.computePreferences", () => {
  it("round-trips each triage tier to its own bucket (purses-7lh)", async () => {
    const byItem = await scoreByItem([
      triage("love", "top"),
      triage("like", "high"),
      triage("maybe", "medium"),
      triage("release", "low"),
    ]);

    expect(byItem.get("love")!.score).toBeCloseTo(0.875);
    expect(byItem.get("love")!.rankBucket).toBe("top");
    expect(byItem.get("like")!.score).toBeCloseTo(0.625);
    expect(byItem.get("like")!.rankBucket).toBe("high");
    expect(byItem.get("maybe")!.score).toBeCloseTo(0.375);
    expect(byItem.get("maybe")!.rankBucket).toBe("medium");
    expect(byItem.get("release")!.score).toBeCloseTo(0.125);
    expect(byItem.get("release")!.rankBucket).toBe("low");
  });

  it("latest triage wins the bucket (high then top => top)", async () => {
    const byItem = await scoreByItem([
      triageAt("a", "high", 1),
      triageAt("a", "top", 2),
    ]);

    expect(byItem.get("a")!.rankBucket).toBe("top");
    expect(byItem.get("a")!.score).toBeCloseTo(0.875);
  });

  it("latest triage wins even when the re-triage lowers the tier (top then low)", async () => {
    const byItem = await scoreByItem([
      triageAt("a", "top", 1),
      triageAt("a", "low", 2),
    ]);

    expect(byItem.get("a")!.rankBucket).toBe("low");
    expect(byItem.get("a")!.score).toBeCloseTo(0.125);
  });

  it("pairwise does not move score or bucket (loss after a top triage stays top)", async () => {
    const byItem = await scoreByItem([
      triage("a", "top"),
      triage("b", "top"),
      pairwise("a", "b", "item_b"),
    ]);

    expect(byItem.get("a")!.score).toBeCloseTo(0.875);
    expect(byItem.get("a")!.rankBucket).toBe("top");
    expect(byItem.get("b")!.score).toBeCloseTo(0.875);
    expect(byItem.get("b")!.rankBucket).toBe("top");
  });

  it("same-tier items share a score after a pairwise, but the compare still counts", async () => {
    const byItem = await scoreByItem([
      triage("a", "high"),
      triage("b", "high"),
      pairwise("a", "b", "item_a"),
    ]);

    expect(byItem.get("a")!.score).toBeCloseTo(0.625);
    expect(byItem.get("b")!.score).toBeCloseTo(0.625);
    expect(byItem.get("a")!.score).toBe(byItem.get("b")!.score);
    expect(byItem.get("a")!.comparisonCount).toBe(2);
    expect(byItem.get("b")!.comparisonCount).toBe(2);
  });

  it("leaves orderRank null (assigned later by binary insertion, Epic 0 Task 7)", async () => {
    const byItem = await scoreByItem([
      triage("a", "high"),
      triage("b", "high"),
      pairwise("a", "b", "item_a"),
    ]);

    expect(byItem.get("a")!.orderRank).toBeNull();
    expect(byItem.get("b")!.orderRank).toBeNull();
  });

  it("treats a tie as no net swing that still counts as evidence", async () => {
    const byItem = await scoreByItem([
      triage("a", "high"),
      triage("b", "high"),
      pairwise("a", "b", "tie"),
    ]);

    expect(byItem.get("a")!.score).toBeCloseTo(0.625);
    expect(byItem.get("b")!.score).toBeCloseTo(0.625);
    expect(byItem.get("a")!.comparisonCount).toBe(2);
    expect(byItem.get("b")!.comparisonCount).toBe(2);
  });

  it("treats a skip as a complete no-op", async () => {
    const byItem = await scoreByItem([
      triage("a", "medium"),
      triage("b", "medium"),
      pairwise("a", "b", "skip"),
    ]);

    expect(byItem.get("a")!.score).toBeCloseTo(0.375);
    expect(byItem.get("b")!.score).toBeCloseTo(0.375);
    expect(byItem.get("a")!.comparisonCount).toBe(1);
    expect(byItem.get("b")!.comparisonCount).toBe(1);
  });

  it("counts ties but not skips toward confidence", async () => {
    const byItem = await scoreByItem([
      triage("a", "high"),
      triage("b", "high"),
      pairwise("a", "b", "tie"),
      pairwise("a", "b", "skip"),
    ]);

    expect(byItem.get("a")!.comparisonCount).toBe(2);
    expect(byItem.get("a")!.confidence).toBeCloseTo(0.2);
  });

  it("defaults an un-triaged item compared in pairwise to the Maybe center", async () => {
    const byItem = await scoreByItem([pairwise("a", "b", "tie")]);

    expect(byItem.get("a")!.score).toBeCloseTo(0.375);
    expect(byItem.get("a")!.rankBucket).toBe("medium");
    expect(byItem.get("a")!.comparisonCount).toBe(1);
  });

  it("drops an item outside the live set but keeps its opponent's evidence (purge safety)", async () => {
    const decisions = [
      triage("live", "high"),
      triage("purged", "high"),
      pairwise("live", "purged", "item_a"),
    ];
    const byItem = await scoreByItem(decisions, new Set(["live"]));

    expect(byItem.has("purged")).toBe(false);
    expect(byItem.get("live")!.score).toBeCloseTo(0.625);
    expect(byItem.get("live")!.rankBucket).toBe("high");
    expect(byItem.get("live")!.comparisonCount).toBe(2);
  });
});
