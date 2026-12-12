// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline, seedBareCollection } from "../../../e2e/fixtures/seed";
import { mockAuth } from "../../../e2e/fixtures/mock-auth";
import { sessionsTable } from "@/lib/db/schema";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { SessionRepository } from "@/server/repositories/implementations/SessionRepository";
import { ItemDispositionRepository } from "@/server/repositories/implementations/ItemDispositionRepository";
import { DecisionEventRepository } from "@/server/repositories/implementations/DecisionEventRepository";
import { CollectionPreferenceItemRepository } from "@/server/repositories/implementations/CollectionPreferenceItemRepository";
import * as txMod from "@/lib/transactions";

const { mockGetSession } = vi.hoisted(() => ({ mockGetSession: vi.fn() }));

vi.mock("@/lib/auth", () => mockAuth(mockGetSession));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

import { POST as postDecision } from "@/app/api/sessions/[id]/decisions/route";
import { POST as postDisposition } from "@/app/api/collections/[id]/dispositions/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

function decisionReq(sessionId: string, body: unknown): Request {
  return new Request(`http://localhost/api/sessions/${sessionId}/decisions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function dispositionReq(collectionId: string, body: unknown): Request {
  return new Request(`http://localhost/api/collections/${collectionId}/dispositions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describeDb("decisions/dispositions hardening (route -> controller -> repo -> DB)", () => {
  let ownerId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    ownerId = await seedBaseline();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await closeDb();
  });


  it("sxfo: malformed JSON body → 400, and NO decision_events row is persisted", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const sortSession = await new SessionRepository(db).create({ collectionId, curatorId: ownerId });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postDecision(
      decisionReq(sortSession.id, "{ not valid json ]") as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(400);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(0);
  });

  it("sxfo: an out-of-enum `type` ('garbage') → 400 (not 500) and NO row persisted", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const item = await new ItemRepository(db).create({ collectionId, name: "Bag" });
    const sortSession = await new SessionRepository(db).create({ collectionId, curatorId: ownerId });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postDecision(
      decisionReq(sortSession.id, { type: "garbage", decision: { itemId: item.id } }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(400);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(0);
  });

  it("sxfo: a valid `type` but an out-of-shape decision (bad triage result) → 400 and NO row", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const item = await new ItemRepository(db).create({ collectionId, name: "Bag" });
    const sortSession = await new SessionRepository(db).create({ collectionId, curatorId: ownerId });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postDecision(
      decisionReq(sortSession.id, { type: "triage", decision: { itemId: item.id, result: "nope" } }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(400);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(0);
  });

  it("sxfo: a valid triage decision on an active session → 201 and the event persists", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const item = await new ItemRepository(db).create({ collectionId, name: "Bag" });
    const sortSession = await new SessionRepository(db).create({ collectionId, curatorId: ownerId });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postDecision(
      decisionReq(sortSession.id, { type: "triage", decision: { itemId: item.id, result: "top" } }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(201);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(1);
  });


  it("duv4: a decision on a COMPLETED (terminal) session → 409 and NO row persisted", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const item = await new ItemRepository(db).create({ collectionId, name: "Bag" });
    const sortSession = await new SessionRepository(db).create({ collectionId, curatorId: ownerId });
    await db.update(sessionsTable).set({ status: "completed" }).where(eq(sessionsTable.id, sortSession.id));
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postDecision(
      decisionReq(sortSession.id, { type: "triage", decision: { itemId: item.id, result: "top" } }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(409);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(0);
  });


  it("duv4: the decisions path takes the (collection,curator) advisory lock inside its tx", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const item = await new ItemRepository(db).create({ collectionId, name: "Bag" });
    const sortSession = await new SessionRepository(db).create({ collectionId, curatorId: ownerId });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const lockSpy = vi.spyOn(txMod, "lockCollectionCurator");

    const res = await postDecision(
      decisionReq(sortSession.id, { type: "triage", decision: { itemId: item.id, result: "top" } }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(201);
    expect(lockSpy).toHaveBeenCalledWith(expect.anything(), collectionId, ownerId);
  });


  it("duv4: setDisposition still throws PreferenceExistsError (409) when a preference exists — re-checked under the lock", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const item = await new ItemRepository(db).create({ collectionId, name: "Triaged bag" });
    await new CollectionPreferenceItemRepository(db).create({
      collectionId,
      curatorId: ownerId,
      itemId: item.id,
      score: 0.5,
      confidence: 0.5,
      rankBucket: "medium",
      comparisonCount: 0,
    });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postDisposition(
      dispositionReq(collectionId, { itemId: item.id, disposition: "set_aside" }) as any,
      { params: Promise.resolve({ id: collectionId }) } as any,
    );
    expect(res.status).toBe(409);
    expect(await new ItemDispositionRepository(db).findByItem(item.id, ownerId)).toBeNull();
  });

  it("duv4: the setDisposition path takes the SAME (collection,curator) advisory lock inside its tx", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const item = await new ItemRepository(db).create({ collectionId, name: "Bag" });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const lockSpy = vi.spyOn(txMod, "lockCollectionCurator");

    const res = await postDisposition(
      dispositionReq(collectionId, { itemId: item.id, disposition: "deferred" }) as any,
      { params: Promise.resolve({ id: collectionId }) } as any,
    );
    expect(res.status).toBe(201);
    expect(lockSpy).toHaveBeenCalledWith(expect.anything(), collectionId, ownerId);
    expect(await new ItemDispositionRepository(db).findByItem(item.id, ownerId)).not.toBeNull();
  });


  it("stln: triage referencing an item in ANOTHER collection → 400, NO event, NO preference planted, disposition NOT cleared", async () => {
    const { db } = getTestDb();
    const ownCollectionId = await seedBareCollection(ownerId);
    const foreignCollectionId = await seedBareCollection(ownerId);
    const foreignItem = await new ItemRepository(db).create({ collectionId: foreignCollectionId, name: "Foreign bag" });
    await new ItemDispositionRepository(db).upsert({
      collectionId: foreignCollectionId,
      curatorId: ownerId,
      itemId: foreignItem.id,
      disposition: "set_aside",
    });
    const sortSession = await new SessionRepository(db).create({ collectionId: ownCollectionId, curatorId: ownerId });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postDecision(
      decisionReq(sortSession.id, { type: "triage", decision: { itemId: foreignItem.id, result: "top" } }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(400);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(0);
    expect(await new CollectionPreferenceItemRepository(db).findByCollection(ownCollectionId, ownerId)).toHaveLength(0);
    expect(await new ItemDispositionRepository(db).findByItem(foreignItem.id, ownerId)).not.toBeNull();
  });

  it("stln: triage referencing a NONEXISTENT itemId → 400 and NO event", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const sortSession = await new SessionRepository(db).create({ collectionId, curatorId: ownerId });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postDecision(
      decisionReq(sortSession.id, { type: "triage", decision: { itemId: "item_does_not_exist", result: "top" } }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(400);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(0);
  });

  it("stln: usage referencing an item in ANOTHER collection → 400 and NO event", async () => {
    const { db } = getTestDb();
    const ownCollectionId = await seedBareCollection(ownerId);
    const foreignCollectionId = await seedBareCollection(ownerId);
    const foreignItem = await new ItemRepository(db).create({ collectionId: foreignCollectionId, name: "Foreign bag" });
    const sortSession = await new SessionRepository(db).create({ collectionId: ownCollectionId, curatorId: ownerId });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postDecision(
      decisionReq(sortSession.id, { type: "usage", decision: { itemId: foreignItem.id, result: "uses" } }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(400);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(0);
  });

  it("stln: pairwise_compare where ONE side is foreign → 400 and NO event", async () => {
    const { db } = getTestDb();
    const ownCollectionId = await seedBareCollection(ownerId);
    const foreignCollectionId = await seedBareCollection(ownerId);
    const liveItem = await new ItemRepository(db).create({ collectionId: ownCollectionId, name: "Live bag" });
    const foreignItem = await new ItemRepository(db).create({ collectionId: foreignCollectionId, name: "Foreign bag" });
    const sortSession = await new SessionRepository(db).create({ collectionId: ownCollectionId, curatorId: ownerId });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postDecision(
      decisionReq(sortSession.id, {
        type: "pairwise_compare",
        decision: { itemAId: liveItem.id, itemBId: foreignItem.id, result: "item_a" },
      }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(400);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(0);
  });

  it("stln: usage on a LIVE item → 201 and the event persists (positive control)", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const item = await new ItemRepository(db).create({ collectionId, name: "Bag" });
    const sortSession = await new SessionRepository(db).create({ collectionId, curatorId: ownerId });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postDecision(
      decisionReq(sortSession.id, { type: "usage", decision: { itemId: item.id, result: "uses" } }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(201);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(1);
  });

  it("stln: pairwise_compare of two LIVE items → 201 and the event persists (positive control)", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const itemA = await new ItemRepository(db).create({ collectionId, name: "Bag A" });
    const itemB = await new ItemRepository(db).create({ collectionId, name: "Bag B" });
    const sortSession = await new SessionRepository(db).create({ collectionId, curatorId: ownerId });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postDecision(
      decisionReq(sortSession.id, {
        type: "pairwise_compare",
        decision: { itemAId: itemA.id, itemBId: itemB.id, result: "item_a" },
      }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(201);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(1);
  });
});
