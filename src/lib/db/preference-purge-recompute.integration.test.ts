// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline, seedBareCollection } from "../../../e2e/fixtures/seed";
import { mockAuth } from "../../../e2e/fixtures/mock-auth";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { SessionRepository } from "@/server/repositories/implementations/SessionRepository";
import { CollectionPreferenceItemRepository } from "@/server/repositories/implementations/CollectionPreferenceItemRepository";
import { DecisionEventRepository } from "@/server/repositories/implementations/DecisionEventRepository";
import { ItemPurgeService } from "@/server/services/ItemPurgeService";

const { mockGetSession, mockBlobDel } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
  mockBlobDel: vi.fn(),
}));

vi.mock("@/lib/auth", () => mockAuth(mockGetSession));
vi.mock("@vercel/blob", () => ({ del: mockBlobDel }));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

import { POST as postDecision } from "@/app/api/sessions/[id]/decisions/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

function decisionReq(sessionId: string, body: unknown): Request {
  return new Request(`http://localhost/api/sessions/${sessionId}/decisions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describeDb("recompute never resurrects a purged item (route -> service -> DB) — purses-5g1g", () => {
  let ownerId: string;

  async function prefRowCount(itemId: string): Promise<number> {
    const { db } = getTestDb();
    const rows = await db.execute(
      sql`SELECT count(*)::int AS n FROM preferences WHERE item_id = ${itemId}`,
    );
    return Number((rows as unknown as { n: number }[])[0].n);
  }

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    mockBlobDel.mockResolvedValue(undefined);
    ownerId = await seedBaseline();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await closeDb();
  });

  it("purging a triaged item leaves NO ghost preference row, does not FK-fail the next recompute, and keeps survivors' scores", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const itemRepo = new ItemRepository(db);
    const itemA = await itemRepo.create({ collectionId, name: "Doomed bag" });
    const itemB = await itemRepo.create({ collectionId, name: "Kept bag B" });
    const itemC = await itemRepo.create({ collectionId, name: "Kept bag C" });
    const sortSession = await new SessionRepository(db).create({ collectionId, curatorId: ownerId });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    for (const [item, result] of [
      [itemA, "top"],
      [itemB, "high"],
      [itemC, "medium"],
    ] as const) {
      const res = await postDecision(
        decisionReq(sortSession.id, {
          type: "triage",
          decision: { itemId: item.id, result },
          clientKey: `triage-${item.id}`,
        }) as any,
        { params: Promise.resolve({ id: sortSession.id }) } as any,
      );
      expect(res.status).toBe(201);
    }

    const prefRepo = new CollectionPreferenceItemRepository(db);
    const before = new Map(
      (await prefRepo.findByCollection(collectionId, ownerId)).map((p) => [p.itemId, p]),
    );
    expect(before.has(itemA.id)).toBe(true);
    expect(before.has(itemB.id)).toBe(true);
    expect(before.has(itemC.id)).toBe(true);

    await ItemPurgeService.fromDb(db).purge(itemA, ownerId);
    expect(await prefRowCount(itemA.id)).toBe(0);
    const survivingEvents = await new DecisionEventRepository(db).findBySession(sortSession.id);
    expect(survivingEvents.some((e) => (e.decision as { itemId?: string }).itemId === itemA.id)).toBe(true);

    const res = await postDecision(
      decisionReq(sortSession.id, {
        type: "pairwise_compare",
        decision: { itemAId: itemB.id, itemBId: itemC.id, result: "item_a" },
        clientKey: "compare-bc",
      }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(201);

    expect(await prefRowCount(itemA.id)).toBe(0);

    const after = new Map(
      (await prefRepo.findByCollection(collectionId, ownerId)).map((p) => [p.itemId, p]),
    );
    expect(after.has(itemA.id)).toBe(false);
    expect(Number(after.get(itemB.id)!.score)).toBeCloseTo(Number(before.get(itemB.id)!.score));
    expect(Number(after.get(itemC.id)!.score)).toBeCloseTo(Number(before.get(itemC.id)!.score));
  });
});
