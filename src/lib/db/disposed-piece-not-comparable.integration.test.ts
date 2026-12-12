// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline, seedBareCollection } from "../../../e2e/fixtures/seed";
import { mockAuth } from "../../../e2e/fixtures/mock-auth";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { SessionRepository } from "@/server/repositories/implementations/SessionRepository";
import { ItemDispositionRepository } from "@/server/repositories/implementations/ItemDispositionRepository";

const { mockGetSession } = vi.hoisted(() => ({ mockGetSession: vi.fn() }));

vi.mock("@/lib/auth", () => mockAuth(mockGetSession));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

import { POST as postDecision } from "@/app/api/sessions/[id]/decisions/route";
import { ItemController } from "@/server/api/items";
import { PreferenceController } from "@/server/api/preferences";
import { DecisionController } from "@/server/api/decisions";
import { DispositionController } from "@/server/api/dispositions";
import { chooseSortPhase } from "@/lib/sort-phase";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

function triageReq(sessionId: string, itemId: string, result: string): Request {
  return new Request(`http://localhost/api/sessions/${sessionId}/decisions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "triage", decision: { itemId, result } }),
  });
}

describeDb("a disposed piece is untriaged, so it is outside Love + Like and never pairs", () => {
  let curatorId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    curatorId = await seedBaseline();
  });

  afterAll(async () => {
    await closeDb();
  });

  it("a deferred item C never pairs and is absent from preferences, while A/B do pair", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(curatorId);
    const itemA = await new ItemRepository(db).create({ collectionId, name: "Bag A" });
    const itemB = await new ItemRepository(db).create({ collectionId, name: "Bag B" });
    const itemC = await new ItemRepository(db).create({ collectionId, name: "Bag C" });
    const sortSession = await new SessionRepository(db).create({ collectionId, curatorId });

    await new ItemDispositionRepository(db).upsert({
      collectionId,
      curatorId,
      itemId: itemC.id,
      disposition: "deferred",
    });

    mockGetSession.mockResolvedValue({ user: { id: curatorId } });
    for (const id of [itemA.id, itemB.id]) {
      const res = await postDecision(
        triageReq(sortSession.id, id, "top") as any,
        { params: Promise.resolve({ id: sortSession.id }) } as any,
      );
      expect(res.status).toBe(201);
    }

    const [items, preferences, decisions, dispositions] = await Promise.all([
      ItemController.fromDb(db).listItems(collectionId),
      PreferenceController.fromDb(db).listItemPreferences(collectionId, curatorId),
      DecisionController.fromDb(db).listForCurator(collectionId, curatorId),
      DispositionController.fromDb(db).listDispositions(collectionId, curatorId),
    ]);

    const prefItemIds = new Set(preferences.map((p) => p.itemId));
    expect(prefItemIds.has(itemC.id)).toBe(false);
    expect(prefItemIds.has(itemA.id)).toBe(true);
    expect(prefItemIds.has(itemB.id)).toBe(true);

    const phase = chooseSortPhase({
      items,
      preferences,
      dispositionByItemId: new Map(dispositions.map((d) => [d.itemId, d.disposition])),
      curatorDecisions: decisions,
      deferredOffered: true,
    });

    expect(phase.kind).toBe("pairs");
    if (phase.kind !== "pairs") return;
    const pairedIds = new Set([phase.pair[0].id, phase.pair[1].id]);
    expect(pairedIds.has(itemA.id)).toBe(true);
    expect(pairedIds.has(itemB.id)).toBe(true);
    expect(pairedIds.has(itemC.id)).toBe(false);
  });
});
