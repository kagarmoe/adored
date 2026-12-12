// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { mockAuth } from "../../../e2e/fixtures/mock-auth";
import { seedBaseline } from "../../../e2e/fixtures/seed";
import { generateId } from "@/lib/id";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { PhotoRepository } from "@/server/repositories/implementations/PhotoRepository";
import { MembershipRepository } from "@/server/repositories/implementations/MembershipRepository";
import { SessionRepository } from "@/server/repositories/implementations/SessionRepository";
import { DecisionEventRepository } from "@/server/repositories/implementations/DecisionEventRepository";
import { CollectionPreferenceItemRepository } from "@/server/repositories/implementations/CollectionPreferenceItemRepository";
import { SortResultRepository } from "@/server/repositories/implementations/SortResultRepository";
import { SortResultItemRepository } from "@/server/repositories/implementations/SortResultItemRepository";
import { SortResultShareRepository } from "@/server/repositories/implementations/SortResultShareRepository";
import { InvitationRepository } from "@/server/repositories/implementations/InvitationRepository";
import { CollectionRepository } from "@/server/repositories/implementations/CollectionRepository";
import { AuditLogRepository } from "@/server/repositories/implementations/AuditLogRepository";
import { ItemDispositionRepository } from "@/server/repositories/implementations/ItemDispositionRepository";

const { mockGetSession, mockBlobDel, mockBlobList } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
  mockBlobDel: vi.fn(),
  mockBlobList: vi.fn(),
}));
vi.mock("@/lib/auth", () => mockAuth(mockGetSession));
vi.mock("@vercel/blob", () => ({ del: mockBlobDel, list: mockBlobList }));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

import { POST as purge } from "@/app/api/collections/[id]/purge/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

const HTTP_KEY_ACTIVE = "https://blob.example/active.jpg";
const HTTP_KEY_SOFT = "https://blob.example/soft.jpg";

const COLLECTION_NAME = "My Beloved Bags";

/** Ids + name captured from a full seed, so each case can assert by exact id. */
interface FullSeed {
  collectionId: string;
  name: string;
  memberId: string;
  itemAId: string;
  itemBId: string;
  sessionId: string;
}

describeDb("POST /api/collections/[id]/purge (route -> service -> DB) — purgeCollection", () => {
  let ownerId: string;

  const countOf = (table: string) => (cid: string) =>
    getTestDb()
      .db.execute(sql`SELECT count(*)::int AS n FROM ${sql.raw(table)} WHERE collection_id = ${cid}`)
      .then((r) => Number((r as unknown as { n: number }[])[0].n));

  const countItems = countOf("items");
  const countPhotos = countOf("photos");
  const countPreferences = countOf("preferences");
  const countDispositions = countOf("item_dispositions");
  const countSessions = countOf("sessions");
  const countSortResults = countOf("sort_results");
  const countInvitations = countOf("invitations");
  const countMemberships = countOf("memberships");

  const countDecisions = (cid: string) =>
    getTestDb()
      .db.execute(
        sql`SELECT count(*)::int AS n FROM decision_events WHERE session_id IN (SELECT id FROM sessions WHERE collection_id = ${cid})`,
      )
      .then((r) => Number((r as unknown as { n: number }[])[0].n));

  const countSortResultItems = (cid: string) =>
    getTestDb()
      .db.execute(
        sql`SELECT count(*)::int AS n FROM sort_result_items WHERE sort_result_id IN (SELECT id FROM sort_results WHERE collection_id = ${cid})`,
      )
      .then((r) => Number((r as unknown as { n: number }[])[0].n));

  const countSortResultShares = (cid: string) =>
    getTestDb()
      .db.execute(
        sql`SELECT count(*)::int AS n FROM sort_result_shares WHERE sort_result_id IN (SELECT id FROM sort_results WHERE collection_id = ${cid})`,
      )
      .then((r) => Number((r as unknown as { n: number }[])[0].n));

  /** Every child-table count for a collection, in one shot. */
  async function allCounts(cid: string) {
    return {
      items: await countItems(cid),
      photos: await countPhotos(cid),
      preferences: await countPreferences(cid),
      dispositions: await countDispositions(cid),
      sessions: await countSessions(cid),
      decisionEvents: await countDecisions(cid),
      sortResults: await countSortResults(cid),
      sortResultItems: await countSortResultItems(cid),
      sortResultShares: await countSortResultShares(cid),
      invitations: await countInvitations(cid),
      memberships: await countMemberships(cid),
    };
  }

  /** Insert a bare user row (auth is mocked, so no password needed). */
  async function seedUserRow(label: string): Promise<string> {
    const { db } = getTestDb();
    const id = generateId("user");
    await db
      .insert((await import("@/lib/db/schema")).user)
      .values({ id, email: `${label}-${id}@adored.test`, name: label });
    return id;
  }

  /**
   * Seed a FULL collection owned by `ownerId`, populating EVERY cascade table so
   * every empty-after assertion is non-vacuous:
   *   - a 2nd member (membership row),
   *   - 2 items,
   *   - 2 photos with distinct http blobKeys (one soft-deleted),
   *   - a session (owner) + 1 decision_event,
   *   - the 2nd member's preference (1 row, on item B),
   *   - a DRAFT result + 1 result-item,
   *   - a FINALIZED result + 1 result-item + 1 share,
   *   - 1 invitation.
   */
  async function seedFullCollection(): Promise<FullSeed> {
    const { db } = getTestDb();
    const collectionId = generateId("col");
    await db.execute(sql`
      INSERT INTO collections (id, owner_id, name, slug, status, created_at, updated_at)
      VALUES (${collectionId}, ${ownerId}, ${COLLECTION_NAME}, ${`slug-${collectionId}`}, 'active', now(), now())
    `);

    const memberId = await seedUserRow("member");
    await new MembershipRepository(db).create({
      collectionId,
      userId: memberId,
      role: "curator",
    });

    const itemRepo = new ItemRepository(db);
    const itemA = await itemRepo.create({ collectionId });
    const itemB = await itemRepo.create({ collectionId });

    const photoRepo = new PhotoRepository(db);
    await photoRepo.create({
      itemId: itemA.id,
      collectionId,
      blobKey: HTTP_KEY_ACTIVE,
      filename: "active.jpg",
      mimeType: "image/jpeg",
      fileSize: 1,
      uploadedBy: ownerId,
      isHero: true,
    });
    const softPhoto = await photoRepo.create({
      itemId: itemB.id,
      collectionId,
      blobKey: HTTP_KEY_SOFT,
      filename: "soft.jpg",
      mimeType: "image/jpeg",
      fileSize: 1,
      uploadedBy: ownerId,
      isHero: false,
    });
    await photoRepo.softDelete(softPhoto.id);

    const session = await new SessionRepository(db).create({ collectionId, curatorId: ownerId });
    await new DecisionEventRepository(db).create({
      sessionId: session.id,
      type: "triage",
      decision: { itemId: itemA.id, result: "top" },
    });

    await new CollectionPreferenceItemRepository(db).create({
      collectionId,
      curatorId: memberId,
      itemId: itemB.id,
      score: 0.5,
      confidence: 1,
      rankBucket: "medium",
      comparisonCount: 0,
    });

    await new ItemDispositionRepository(db).upsert({
      collectionId,
      curatorId: ownerId,
      itemId: itemA.id,
      disposition: "set_aside",
    });

    const resultRepo = new SortResultRepository(db);
    const resultItemRepo = new SortResultItemRepository(db);
    const draft = await resultRepo.create({
      collectionId,
      curatorId: ownerId,
      name: "Draft ranking",
      status: "draft",
    });
    await resultItemRepo.create({
      sortResultId: draft.id,
      itemId: itemA.id,
      computedRank: 1,
      computedBucket: "top",
    });

    const finalized = await resultRepo.create({
      collectionId,
      curatorId: ownerId,
      name: "Finalized ranking",
      status: "finalized",
    });
    await resultItemRepo.create({
      sortResultId: finalized.id,
      itemId: itemB.id,
      computedRank: 1,
      computedBucket: "high",
    });
    await new SortResultShareRepository(db).create({
      sortResultId: finalized.id,
      shareToken: generateId("tok"),
    });

    await new InvitationRepository(db).create({
      collectionId,
      email: "invitee@adored.test",
      token: generateId("invtok"),
    });

    return { collectionId, name: COLLECTION_NAME, memberId, itemAId: itemA.id, itemBId: itemB.id, sessionId: session.id };
  }

  function purgeReq(body?: unknown) {
    return new Request("http://localhost/api/collections/x/purge", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    mockBlobDel.mockResolvedValue(undefined);
    mockBlobList.mockResolvedValue({ blobs: [], hasMore: false });
    ownerId = await seedBaseline();
  });

  afterAll(async () => {
    await closeDb();
  });

  it("(1) owner purge cascades EVERY child table, hard-deletes the collection, writes ONE audit row, dels every http blob", async () => {
    const { db } = getTestDb();
    const seed = await seedFullCollection();
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const before = await allCounts(seed.collectionId);
    expect(before).toEqual({
      items: 2,
      photos: 2,
      preferences: 1,
      dispositions: 1,
      sessions: 1,
      decisionEvents: 1,
      sortResults: 2,
      sortResultItems: 2,
      sortResultShares: 1,
      invitations: 1,
      memberships: 1,
    });
    expect(
      await new CollectionRepository(db).findByIdIncludingDeleted(seed.collectionId),
    ).not.toBeNull();

    const res = await purge(purgeReq({ confirm: seed.name }) as any, {
      params: Promise.resolve({ id: seed.collectionId }),
    });
    expect(res.status).toBe(200);

    const after = await allCounts(seed.collectionId);
    expect(after).toEqual({
      items: 0,
      photos: 0,
      preferences: 0,
      dispositions: 0,
      sessions: 0,
      decisionEvents: 0,
      sortResults: 0,
      sortResultItems: 0,
      sortResultShares: 0,
      invitations: 0,
      memberships: 0,
    });

    expect(
      await new CollectionRepository(db).findByIdIncludingDeleted(seed.collectionId),
    ).toBeNull();

    const audit = await new AuditLogRepository(db).findByCollection(seed.collectionId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: "collection.purge",
      targetType: "collection",
      targetId: seed.collectionId,
      collectionId: seed.collectionId,
      actorId: ownerId,
    });
    expect(audit[0].metadata).toEqual({ photosDeleted: 2, itemsDeleted: 2 });

    const delledKeys = mockBlobDel.mock.calls.map((c) => c[0]).sort();
    expect(delledKeys).toEqual([HTTP_KEY_ACTIVE, HTTP_KEY_SOFT].sort());
    expect(mockBlobDel).toHaveBeenCalledTimes(2);

    expect(mockBlobList).toHaveBeenCalledWith({
      prefix: `variants/${seed.collectionId}/`,
      cursor: undefined,
    });
  });

  it("(2) soft-delete THEN purge resolves the deleted collection and erases everything (canonical DELETE -> purge path)", async () => {
    const { db } = getTestDb();
    const seed = await seedFullCollection();

    await new CollectionRepository(db).softDelete(seed.collectionId);
    expect(await new CollectionRepository(db).findById(seed.collectionId)).toBeNull();

    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    const res = await purge(purgeReq({ confirm: seed.name }) as any, {
      params: Promise.resolve({ id: seed.collectionId }),
    });
    expect(res.status).toBe(200);

    const after = await allCounts(seed.collectionId);
    expect(Object.values(after).every((n) => n === 0)).toBe(true);
    expect(
      await new CollectionRepository(db).findByIdIncludingDeleted(seed.collectionId),
    ).toBeNull();
    expect(await new AuditLogRepository(db).findByCollection(seed.collectionId)).toHaveLength(1);
  });

  it("(3) ATOMICITY: if hardDelete throws, the WHOLE purge rolls back — nothing deleted, no audit row, collection survives", async () => {
    const { db } = getTestDb();
    const seed = await seedFullCollection();
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const before = await allCounts(seed.collectionId);

    const spy = vi
      .spyOn(CollectionRepository.prototype, "hardDelete")
      .mockRejectedValueOnce(new Error("boom"));

    const res = await purge(purgeReq({ confirm: seed.name }) as any, {
      params: Promise.resolve({ id: seed.collectionId }),
    });
    expect(res.status).toBe(500);

    const after = await allCounts(seed.collectionId);
    expect(after).toEqual(before);
    expect(
      await new CollectionRepository(db).findByIdIncludingDeleted(seed.collectionId),
    ).not.toBeNull();
    expect(await new AuditLogRepository(db).findByCollection(seed.collectionId)).toHaveLength(0);
    expect(mockBlobDel).not.toHaveBeenCalled();

    spy.mockRestore();
  });

  it("(4a) non-owner member -> 403; everything survives", async () => {
    const { db } = getTestDb();
    const seed = await seedFullCollection();
    mockGetSession.mockResolvedValue({ user: { id: seed.memberId } });

    const res = await purge(purgeReq({ confirm: seed.name }) as any, {
      params: Promise.resolve({ id: seed.collectionId }),
    });
    expect(res.status).toBe(403);

    expect(
      await new CollectionRepository(db).findByIdIncludingDeleted(seed.collectionId),
    ).not.toBeNull();
    expect((await allCounts(seed.collectionId)).items).toBe(2);
    expect(mockBlobDel).not.toHaveBeenCalled();
  });

  it("(4b) absent collection id -> 404", async () => {
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    const res = await purge(purgeReq({ confirm: "anything" }) as any, {
      params: Promise.resolve({ id: "col-absent" }),
    });
    expect(res.status).toBe(404);
    expect(mockBlobDel).not.toHaveBeenCalled();
  });

  it("(4c) owner with a WRONG confirm -> 400; nothing deleted", async () => {
    const { db } = getTestDb();
    const seed = await seedFullCollection();
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const before = await allCounts(seed.collectionId);
    const res = await purge(purgeReq({ confirm: "wrong" }) as any, {
      params: Promise.resolve({ id: seed.collectionId }),
    });
    expect(res.status).toBe(400);

    expect(await allCounts(seed.collectionId)).toEqual(before);
    expect(
      await new CollectionRepository(db).findByIdIncludingDeleted(seed.collectionId),
    ).not.toBeNull();
    expect(mockBlobDel).not.toHaveBeenCalled();
  });

  it("(4d) non-owner with a WRONG confirm -> 403 (authz precedes confirm; no name/existence oracle)", async () => {
    const { db } = getTestDb();
    const seed = await seedFullCollection();
    mockGetSession.mockResolvedValue({ user: { id: seed.memberId } });

    const res = await purge(purgeReq({ confirm: "wrong" }) as any, {
      params: Promise.resolve({ id: seed.collectionId }),
    });
    expect(res.status).toBe(403);
    expect(
      await new CollectionRepository(db).findByIdIncludingDeleted(seed.collectionId),
    ).not.toBeNull();
  });
});
