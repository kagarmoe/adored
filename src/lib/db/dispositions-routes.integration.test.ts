// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline, seedBareCollection, seedUserRow } from "../../../e2e/fixtures/seed";
import { mockAuth } from "../../../e2e/fixtures/mock-auth";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { MembershipRepository } from "@/server/repositories/implementations/MembershipRepository";
import { ItemDispositionRepository } from "@/server/repositories/implementations/ItemDispositionRepository";
import { CollectionPreferenceItemRepository } from "@/server/repositories/implementations/CollectionPreferenceItemRepository";

const { mockGetSession } = vi.hoisted(() => ({ mockGetSession: vi.fn() }));

vi.mock("@/lib/auth", () => mockAuth(mockGetSession));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

import {
  POST as postDisposition,
  GET as listDispositions,
} from "@/app/api/collections/[id]/dispositions/route";
import { DELETE as deleteDisposition } from "@/app/api/collections/[id]/dispositions/[itemId]/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;


function postReq(collectionId: string, body: unknown): Request {
  return new Request(`http://localhost/api/collections/${collectionId}/dispositions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function getReq(collectionId: string, disposition?: string): Request {
  const qs = disposition ? `?disposition=${disposition}` : "";
  return new Request(`http://localhost/api/collections/${collectionId}/dispositions${qs}`);
}

function deleteReq(collectionId: string, itemId: string): Request {
  return new Request(
    `http://localhost/api/collections/${collectionId}/dispositions/${itemId}`,
    { method: "DELETE" },
  );
}

describeDb("disposition routes (route -> DispositionController -> repo -> DB)", () => {
  let ownerId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    ownerId = await seedBaseline();
  });

  afterAll(async () => {
    await closeDb();
  });

  it("(1) curator A POSTs a disposition on an item in their collection → 201 and the row is persisted", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const item = await new ItemRepository(db).create({ collectionId, name: "A's bag" });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const dispRepo = new ItemDispositionRepository(db);
    expect(await dispRepo.findByItem(item.id, ownerId)).toBeNull();

    const res = await postDisposition(
      postReq(collectionId, { itemId: item.id, disposition: "deferred" }) as any,
      { params: Promise.resolve({ id: collectionId }) } as any,
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({
      collectionId,
      curatorId: ownerId,
      itemId: item.id,
      disposition: "deferred",
    });

    const persisted = await dispRepo.findByItem(item.id, ownerId);
    expect(persisted).not.toBeNull();
    expect(persisted!.disposition).toBe("deferred");
    expect(persisted!.collectionId).toBe(collectionId);
  });

  it("(2) POST with an itemId from a collection A cannot access → no access (403/404) and writes no row", async () => {
    const { db } = getTestDb();
    const collA = await seedBareCollection(ownerId);
    const ownerB = await seedUserRow("ownerB");
    const collB = await seedBareCollection(ownerB);
    const itemB = await new ItemRepository(db).create({ collectionId: collB, name: "B's bag" });

    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postDisposition(
      postReq(collA, { itemId: itemB.id, disposition: "deferred" }) as any,
      { params: Promise.resolve({ id: collA }) } as any,
    );
    expect([403, 404]).toContain(res.status);

    const dispRepo = new ItemDispositionRepository(db);
    expect(await dispRepo.findByItem(itemB.id, ownerId)).toBeNull();
    expect(await dispRepo.findByCollectionAndCurator(collB, ownerId)).toHaveLength(0);
  });

  it("(2b) POST with item-access but a mismatched URL collection id → 404 and writes no row", async () => {
    const { db } = getTestDb();
    const collA = await seedBareCollection(ownerId);
    const collA2 = await seedBareCollection(ownerId);
    const itemA = await new ItemRepository(db).create({ collectionId: collA, name: "A's bag" });

    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    const res = await postDisposition(
      postReq(collA2, { itemId: itemA.id, disposition: "deferred" }) as any,
      { params: Promise.resolve({ id: collA2 }) } as any,
    );
    expect(res.status).toBe(404);

    const dispRepo = new ItemDispositionRepository(db);
    expect(await dispRepo.findByItem(itemA.id, ownerId)).toBeNull();
    expect(await dispRepo.findByCollectionAndCurator(collA2, ownerId)).toHaveLength(0);
  });

  it("(3) POST on an item that already has the caller's preference → 409", async () => {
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
      postReq(collectionId, { itemId: item.id, disposition: "set_aside" }) as any,
      { params: Promise.resolve({ id: collectionId }) } as any,
    );
    expect(res.status).toBe(409);

    expect(await new ItemDispositionRepository(db).findByItem(item.id, ownerId)).toBeNull();
  });

  it("(3b) POST with absent itemId → 400, and an invalid disposition enum → 400 — no row written", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const item = await new ItemRepository(db).create({ collectionId, name: "Bag" });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const resNoItem = await postDisposition(
      postReq(collectionId, { disposition: "deferred" }) as any,
      { params: Promise.resolve({ id: collectionId }) } as any,
    );
    expect(resNoItem.status).toBe(400);

    const resBadEnum = await postDisposition(
      postReq(collectionId, { itemId: item.id, disposition: "bin_it" }) as any,
      { params: Promise.resolve({ id: collectionId }) } as any,
    );
    expect(resBadEnum.status).toBe(400);

    expect(await new ItemDispositionRepository(db).findByItem(item.id, ownerId)).toBeNull();
  });

  it("(4) co-member B cannot delete or read curator A's disposition (keyed by curatorId)", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const curatorB = await seedUserRow("curatorB");
    await new MembershipRepository(db).create({
      collectionId,
      userId: curatorB,
      role: "curator",
    });
    const item = await new ItemRepository(db).create({ collectionId, name: "Shared bag" });

    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    const setRes = await postDisposition(
      postReq(collectionId, { itemId: item.id, disposition: "deferred" }) as any,
      { params: Promise.resolve({ id: collectionId }) } as any,
    );
    expect(setRes.status).toBe(201);

    const dispRepo = new ItemDispositionRepository(db);
    expect(await dispRepo.findByItem(item.id, ownerId)).not.toBeNull();

    mockGetSession.mockResolvedValue({ user: { id: curatorB } });
    const delRes = await deleteDisposition(
      deleteReq(collectionId, item.id) as any,
      { params: Promise.resolve({ id: collectionId, itemId: item.id }) } as any,
    );
    expect(delRes.status).toBe(200);

    const aRowAfter = await dispRepo.findByItem(item.id, ownerId);
    expect(aRowAfter).not.toBeNull();
    expect(aRowAfter!.disposition).toBe("deferred");

    const bListRes = await listDispositions(getReq(collectionId) as any, {
      params: Promise.resolve({ id: collectionId }),
    } as any);
    expect(bListRes.status).toBe(200);
    const bList = await bListRes.json();
    expect(Array.isArray(bList)).toBe(true);
    expect(bList).toHaveLength(0);

    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    const aListRes = await listDispositions(getReq(collectionId) as any, {
      params: Promise.resolve({ id: collectionId }),
    } as any);
    expect(aListRes.status).toBe(200);
    const aList = await aListRes.json();
    expect(aList).toHaveLength(1);
    expect(aList[0]).toMatchObject({ itemId: item.id, curatorId: ownerId, disposition: "deferred" });
  });

  it("(4b) when both A and B have dispositions on the same item, B's DELETE removes only B's row", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const curatorB = await seedUserRow("curatorB2");
    await new MembershipRepository(db).create({ collectionId, userId: curatorB, role: "curator" });
    const item = await new ItemRepository(db).create({ collectionId, name: "Shared bag 2" });
    const dispRepo = new ItemDispositionRepository(db);

    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    await postDisposition(
      postReq(collectionId, { itemId: item.id, disposition: "deferred" }) as any,
      { params: Promise.resolve({ id: collectionId }) } as any,
    );
    mockGetSession.mockResolvedValue({ user: { id: curatorB } });
    await postDisposition(
      postReq(collectionId, { itemId: item.id, disposition: "set_aside" }) as any,
      { params: Promise.resolve({ id: collectionId }) } as any,
    );
    expect(await dispRepo.findByItem(item.id, ownerId)).not.toBeNull();
    expect(await dispRepo.findByItem(item.id, curatorB)).not.toBeNull();

    const delRes = await deleteDisposition(
      deleteReq(collectionId, item.id) as any,
      { params: Promise.resolve({ id: collectionId, itemId: item.id }) } as any,
    );
    expect(delRes.status).toBe(200);
    expect(await dispRepo.findByItem(item.id, curatorB)).toBeNull();
    expect(await dispRepo.findByItem(item.id, ownerId)).not.toBeNull();
  });

  it("(5) DELETE on an item with no disposition for the caller → 200 (idempotent), no error", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const item = await new ItemRepository(db).create({ collectionId, name: "Never-disposed bag" });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await deleteDisposition(
      deleteReq(collectionId, item.id) as any,
      { params: Promise.resolve({ id: collectionId, itemId: item.id }) } as any,
    );
    expect(res.status).toBe(200);
  });

  it("(5b) DELETE an itemId that belongs to another collection (URL id mismatch) → 404", async () => {
    const { db } = getTestDb();
    const collA = await seedBareCollection(ownerId);
    const itemA = await new ItemRepository(db).create({ collectionId: collA, name: "A bag" });
    const ownerB = await seedUserRow("ownerB3");
    const collB = await seedBareCollection(ownerB);

    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    await postDisposition(
      postReq(collA, { itemId: itemA.id, disposition: "deferred" }) as any,
      { params: Promise.resolve({ id: collA }) } as any,
    );

    const res = await deleteDisposition(
      deleteReq(collB, itemA.id) as any,
      { params: Promise.resolve({ id: collB, itemId: itemA.id }) } as any,
    );
    expect(res.status).toBe(404);

    expect(await new ItemDispositionRepository(db).findByItem(itemA.id, ownerId)).not.toBeNull();
  });

  it("(6) unauthenticated caller → 401 on POST, GET, and DELETE — and no row written", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const item = await new ItemRepository(db).create({ collectionId, name: "Bag" });
    mockGetSession.mockResolvedValue(null);

    const postRes = await postDisposition(
      postReq(collectionId, { itemId: item.id, disposition: "deferred" }) as any,
      { params: Promise.resolve({ id: collectionId }) } as any,
    );
    expect(postRes.status).toBe(401);

    const getRes = await listDispositions(getReq(collectionId) as any, {
      params: Promise.resolve({ id: collectionId }),
    } as any);
    expect(getRes.status).toBe(401);

    const delRes = await deleteDisposition(
      deleteReq(collectionId, item.id) as any,
      { params: Promise.resolve({ id: collectionId, itemId: item.id }) } as any,
    );
    expect(delRes.status).toBe(401);

    expect(await new ItemDispositionRepository(db).findByItem(item.id, ownerId)).toBeNull();
  });


  it("(8) GET ?disposition=set_aside returns only set_aside rows for the caller", async () => {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const itemA = await new ItemRepository(db).create({ collectionId, name: "Deferred bag" });
    const itemB = await new ItemRepository(db).create({ collectionId, name: "Set-aside bag" });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    await postDisposition(
      postReq(collectionId, { itemId: itemA.id, disposition: "deferred" }) as any,
      { params: Promise.resolve({ id: collectionId }) } as any,
    );
    await postDisposition(
      postReq(collectionId, { itemId: itemB.id, disposition: "set_aside" }) as any,
      { params: Promise.resolve({ id: collectionId }) } as any,
    );

    const allRes = await listDispositions(getReq(collectionId) as any, {
      params: Promise.resolve({ id: collectionId }),
    } as any);
    expect((await allRes.json())).toHaveLength(2);

    const filteredRes = await listDispositions(getReq(collectionId, "set_aside") as any, {
      params: Promise.resolve({ id: collectionId }),
    } as any);
    expect(filteredRes.status).toBe(200);
    const filtered = await filteredRes.json();
    expect(filtered).toHaveLength(1);
    expect(filtered[0]).toMatchObject({ itemId: itemB.id, disposition: "set_aside" });
  });
});
