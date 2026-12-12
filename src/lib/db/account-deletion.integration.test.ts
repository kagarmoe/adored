// @vitest-environment node

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { mockAuth } from "../../../e2e/fixtures/mock-auth";
import { generateId } from "@/lib/id";

import {
  user as userTable,
  account as accountTable,
  session as sessionTable,
  verification as verificationTable,
  collectionsTable,
  itemsTable,
  photosTable,
  sessionsTable,
  decisionEventsTable,
  preferencesTable,
  sortResultsTable,
  sortResultItemsTable,
  sortResultSharesTable,
  invitationsTable,
  membershipsTable,
  itemDispositionsTable,
} from "@/lib/db/schema";

const { mockGetSession } = vi.hoisted(() => ({ mockGetSession: vi.fn() }));
vi.mock("@/lib/auth", () => mockAuth(mockGetSession));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

const mockDel = vi.fn().mockResolvedValue(undefined);
vi.mock("@vercel/blob", () => ({ del: (...args: unknown[]) => mockDel(...args) }));

vi.mock("@/lib/photo-variants", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/lib/photo-variants")>();
  return { ...orig, deleteVariants: vi.fn().mockResolvedValue(undefined) };
});

import { DELETE as meDelete } from "@/app/api/users/me/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;


/** Read raw user row — bypasses mapToUser so we see exactly what's in the DB. */
async function rawUserRow(id: string) {
  const { db } = getTestDb();
  const [row] = await db.select().from(userTable).where(eq(userTable.id, id));
  return row ?? null;
}

async function countRows(
  db: ReturnType<typeof getTestDb>["db"],
  table: any,
  where: any,
): Promise<number> {
  const rows = await db.select().from(table).where(where);
  return rows.length;
}

describeDb("AccountDeletionService via DELETE /api/users/me", () => {
  let userId: string;
  let otherUserId: string;

  let caCollectionId: string;
  let caItemId: string;
  let caPhotoId: string;
  let caPhotoKey: string;
  let caSessionId: string;
  let caDecisionEventId: string;
  let caPrefId: string;
  let caDraftResultId: string;
  let caDraftResultItemId: string;
  let caFinalizedResultId: string;
  let caFinalizedResultItemId: string;
  let caShareId: string;
  let caInvitationId: string;
  let caMembershipId: string;
  let caDispositionId: string;

  let cbCollectionId: string;
  let cbItemId: string;
  let cbVSessionId: string;
  let cbVResultId: string;
  let cbVResultItemId: string;
  let uMembershipId: string;
  let uCbSessionId: string;
  let uCbDecisionEventId: string;
  let uCbPrefId: string;
  let uCbResultId: string;
  let uCbResultItemId: string;
  let uCbShareId: string;
  let uCbDispositionId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    mockDel.mockResolvedValue(undefined);

    const { db } = getTestDb();

    userId = generateId("user");
    otherUserId = generateId("user");
    caPhotoKey = "https://blob.example/ca-hero.jpg";

    await db.insert(userTable).values([
      {
        id: userId,
        email: `u-${userId}@adored.test`,
        name: "User U",
        emailVerified: true,
      },
      {
        id: otherUserId,
        email: `v-${otherUserId}@adored.test`,
        name: "User V",
        emailVerified: true,
      },
    ]);

    await db.insert(accountTable).values({
      id: generateId("acct"),
      userId,
      accountId: userId,
      providerId: "credential",
      password: "hashed",
    });
    await db.insert(sessionTable).values({
      id: generateId("sess"),
      userId,
      token: generateId("ntok"),
      expiresAt: new Date(Date.now() + 86400_000),
    });
    await db.insert(verificationTable).values({
      id: generateId("ver"),
      identifier: `u-${userId}@adored.test`,
      value: generateId("vval"),
      expiresAt: new Date(Date.now() + 3600_000),
    });

    caCollectionId = generateId("col");
    await db.insert(collectionsTable).values({
      id: caCollectionId,
      ownerId: userId,
      name: "CA Collection",
      slug: `ca-${caCollectionId}`,
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    caItemId = generateId("item");
    await db.insert(itemsTable).values({
      id: caItemId,
      collectionId: caCollectionId,
      name: "CA Item",
      unit: "imperial",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    caPhotoId = generateId("photo");
    await db.insert(photosTable).values({
      id: caPhotoId,
      itemId: caItemId,
      collectionId: caCollectionId,
      blobKey: caPhotoKey,
      filename: "ca-hero.jpg",
      mimeType: "image/jpeg",
      fileSize: 1,
      uploadedBy: userId,
      isHero: true,
      rotation: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    caSessionId = generateId("sess");
    await db.insert(sessionsTable).values({
      id: caSessionId,
      collectionId: caCollectionId,
      curatorId: userId,
      number: 1,
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    caDecisionEventId = generateId("evt");
    await db.insert(decisionEventsTable).values({
      id: caDecisionEventId,
      sessionId: caSessionId,
      type: "triage",
      decision: { itemId: caItemId, result: "top" },
      createdAt: new Date(),
    });

    caPrefId = generateId("pref");
    await db.insert(preferencesTable).values({
      id: caPrefId,
      collectionId: caCollectionId,
      curatorId: userId,
      itemId: caItemId,
      score: "0.9",
      confidence: "1.0",
      rankBucket: "top",
      comparisonCount: 3,
      lastSeen: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    caDraftResultId = generateId("result");
    await db.insert(sortResultsTable).values({
      id: caDraftResultId,
      collectionId: caCollectionId,
      curatorId: userId,
      number: 1,
      status: "draft",
      name: "CA Draft",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    caDraftResultItemId = generateId("sri");
    await db.insert(sortResultItemsTable).values({
      id: caDraftResultItemId,
      sortResultId: caDraftResultId,
      itemId: caItemId,
      computedRank: 1,
      computedBucket: "top",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    caFinalizedResultId = generateId("result");
    await db.insert(sortResultsTable).values({
      id: caFinalizedResultId,
      collectionId: caCollectionId,
      curatorId: userId,
      number: 2,
      status: "finalized",
      name: "CA Finalized",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    caFinalizedResultItemId = generateId("sri");
    await db.insert(sortResultItemsTable).values({
      id: caFinalizedResultItemId,
      sortResultId: caFinalizedResultId,
      itemId: caItemId,
      computedRank: 1,
      computedBucket: "top",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    caShareId = generateId("share");
    await db.insert(sortResultSharesTable).values({
      id: caShareId,
      sortResultId: caFinalizedResultId,
      shareToken: generateId("tok"),
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    caInvitationId = generateId("inv");
    await db.insert(invitationsTable).values({
      id: caInvitationId,
      collectionId: caCollectionId,
      email: "invitee@adored.test",
      token: generateId("invtok"),
      status: "pending",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    caMembershipId = generateId("mem");
    await db.insert(membershipsTable).values({
      id: caMembershipId,
      collectionId: caCollectionId,
      userId,
      role: "owner",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    caDispositionId = generateId("disp");
    await db.insert(itemDispositionsTable).values({
      id: caDispositionId,
      collectionId: caCollectionId,
      curatorId: userId,
      itemId: caItemId,
      disposition: "set_aside",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    cbCollectionId = generateId("col");
    await db.insert(collectionsTable).values({
      id: cbCollectionId,
      ownerId: otherUserId,
      name: "CB Collection",
      slug: `cb-${cbCollectionId}`,
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    cbItemId = generateId("item");
    await db.insert(itemsTable).values({
      id: cbItemId,
      collectionId: cbCollectionId,
      name: "CB Item (V owns)",
      unit: "imperial",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    cbVSessionId = generateId("sess");
    await db.insert(sessionsTable).values({
      id: cbVSessionId,
      collectionId: cbCollectionId,
      curatorId: otherUserId,
      number: 1,
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    cbVResultId = generateId("result");
    await db.insert(sortResultsTable).values({
      id: cbVResultId,
      collectionId: cbCollectionId,
      curatorId: otherUserId,
      number: 1,
      status: "draft",
      name: "CB V Draft",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    cbVResultItemId = generateId("sri");
    await db.insert(sortResultItemsTable).values({
      id: cbVResultItemId,
      sortResultId: cbVResultId,
      itemId: cbItemId,
      computedRank: 1,
      computedBucket: "top",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    uMembershipId = generateId("mem");
    await db.insert(membershipsTable).values({
      id: uMembershipId,
      collectionId: cbCollectionId,
      userId,
      role: "curator",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    uCbSessionId = generateId("sess");
    await db.insert(sessionsTable).values({
      id: uCbSessionId,
      collectionId: cbCollectionId,
      curatorId: userId,
      number: 2,
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    uCbDecisionEventId = generateId("evt");
    await db.insert(decisionEventsTable).values({
      id: uCbDecisionEventId,
      sessionId: uCbSessionId,
      type: "triage",
      decision: { itemId: cbItemId, result: "high" },
      createdAt: new Date(),
    });

    uCbPrefId = generateId("pref");
    await db.insert(preferencesTable).values({
      id: uCbPrefId,
      collectionId: cbCollectionId,
      curatorId: userId,
      itemId: cbItemId,
      score: "0.5",
      confidence: "1.0",
      rankBucket: "high",
      comparisonCount: 1,
      lastSeen: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    uCbResultId = generateId("result");
    await db.insert(sortResultsTable).values({
      id: uCbResultId,
      collectionId: cbCollectionId,
      curatorId: userId,
      number: 2,
      status: "draft",
      name: "CB U Draft",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    uCbResultItemId = generateId("sri");
    await db.insert(sortResultItemsTable).values({
      id: uCbResultItemId,
      sortResultId: uCbResultId,
      itemId: cbItemId,
      computedRank: 1,
      computedBucket: "high",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    uCbShareId = generateId("share");
    await db.insert(sortResultSharesTable).values({
      id: uCbShareId,
      sortResultId: uCbResultId,
      shareToken: generateId("tok"),
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    uCbDispositionId = generateId("disp");
    await db.insert(itemDispositionsTable).values({
      id: uCbDispositionId,
      collectionId: cbCollectionId,
      curatorId: userId,
      itemId: cbItemId,
      disposition: "deferred",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  afterAll(async () => {
    await closeDb();
  });

  it("full cascade: owned collection gone, borrowed slice gone, V's rows intact, PII scrubbed, blobs deleted", async () => {
    const { db } = getTestDb();

    expect(await countRows(db, collectionsTable, eq(collectionsTable.id, caCollectionId))).toBe(1);
    expect(await countRows(db, itemsTable, eq(itemsTable.id, caItemId))).toBe(1);
    expect(await countRows(db, photosTable, eq(photosTable.id, caPhotoId))).toBe(1);
    expect(await countRows(db, sessionsTable, eq(sessionsTable.id, caSessionId))).toBe(1);
    expect(await countRows(db, decisionEventsTable, eq(decisionEventsTable.id, caDecisionEventId))).toBe(1);
    expect(await countRows(db, preferencesTable, eq(preferencesTable.id, caPrefId))).toBe(1);
    expect(await countRows(db, sortResultsTable, eq(sortResultsTable.id, caDraftResultId))).toBe(1);
    expect(await countRows(db, sortResultItemsTable, eq(sortResultItemsTable.id, caDraftResultItemId))).toBe(1);
    expect(await countRows(db, sortResultSharesTable, eq(sortResultSharesTable.id, caShareId))).toBe(1);
    expect(await countRows(db, invitationsTable, eq(invitationsTable.id, caInvitationId))).toBe(1);
    expect(await countRows(db, membershipsTable, eq(membershipsTable.id, caMembershipId))).toBe(1);
    expect(await countRows(db, itemDispositionsTable, eq(itemDispositionsTable.id, caDispositionId))).toBe(1);
    expect(await countRows(db, membershipsTable, eq(membershipsTable.id, uMembershipId))).toBe(1);
    expect(await countRows(db, itemDispositionsTable, eq(itemDispositionsTable.id, uCbDispositionId))).toBe(1);
    expect(await countRows(db, sessionsTable, eq(sessionsTable.id, uCbSessionId))).toBe(1);
    expect(await countRows(db, decisionEventsTable, eq(decisionEventsTable.id, uCbDecisionEventId))).toBe(1);
    expect(await countRows(db, preferencesTable, eq(preferencesTable.id, uCbPrefId))).toBe(1);
    expect(await countRows(db, sortResultsTable, eq(sortResultsTable.id, uCbResultId))).toBe(1);
    expect(await countRows(db, sortResultItemsTable, eq(sortResultItemsTable.id, uCbResultItemId))).toBe(1);
    expect(await countRows(db, sortResultSharesTable, eq(sortResultSharesTable.id, uCbShareId))).toBe(1);
    expect(await countRows(db, collectionsTable, eq(collectionsTable.id, cbCollectionId))).toBe(1);
    expect(await countRows(db, itemsTable, eq(itemsTable.id, cbItemId))).toBe(1);
    expect(await countRows(db, sessionsTable, eq(sessionsTable.id, cbVSessionId))).toBe(1);
    expect(await countRows(db, sortResultsTable, eq(sortResultsTable.id, cbVResultId))).toBe(1);
    expect(await countRows(db, sortResultItemsTable, eq(sortResultItemsTable.id, cbVResultItemId))).toBe(1);

    mockGetSession.mockResolvedValue({ user: { id: userId } });
    const res = await meDelete();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.message).toBe("User account deleted");

    expect(await countRows(db, collectionsTable, eq(collectionsTable.id, caCollectionId))).toBe(0);
    expect(await countRows(db, itemsTable, eq(itemsTable.id, caItemId))).toBe(0);
    expect(await countRows(db, photosTable, eq(photosTable.id, caPhotoId))).toBe(0);
    expect(await countRows(db, sessionsTable, eq(sessionsTable.id, caSessionId))).toBe(0);
    expect(await countRows(db, decisionEventsTable, eq(decisionEventsTable.id, caDecisionEventId))).toBe(0);
    expect(await countRows(db, preferencesTable, eq(preferencesTable.id, caPrefId))).toBe(0);
    expect(await countRows(db, sortResultsTable, eq(sortResultsTable.id, caDraftResultId))).toBe(0);
    expect(await countRows(db, sortResultsTable, eq(sortResultsTable.id, caFinalizedResultId))).toBe(0);
    expect(await countRows(db, sortResultItemsTable, eq(sortResultItemsTable.id, caDraftResultItemId))).toBe(0);
    expect(await countRows(db, sortResultItemsTable, eq(sortResultItemsTable.id, caFinalizedResultItemId))).toBe(0);
    expect(await countRows(db, sortResultSharesTable, eq(sortResultSharesTable.id, caShareId))).toBe(0);
    expect(await countRows(db, invitationsTable, eq(invitationsTable.id, caInvitationId))).toBe(0);
    expect(await countRows(db, membershipsTable, eq(membershipsTable.id, caMembershipId))).toBe(0);
    expect(await countRows(db, itemDispositionsTable, eq(itemDispositionsTable.id, caDispositionId))).toBe(0);

    expect(await countRows(db, membershipsTable, eq(membershipsTable.id, uMembershipId))).toBe(0);
    expect(await countRows(db, itemDispositionsTable, eq(itemDispositionsTable.id, uCbDispositionId))).toBe(0);
    expect(await countRows(db, sessionsTable, eq(sessionsTable.id, uCbSessionId))).toBe(0);
    expect(await countRows(db, decisionEventsTable, eq(decisionEventsTable.id, uCbDecisionEventId))).toBe(0);
    expect(await countRows(db, preferencesTable, eq(preferencesTable.id, uCbPrefId))).toBe(0);
    expect(await countRows(db, sortResultsTable, eq(sortResultsTable.id, uCbResultId))).toBe(0);
    expect(await countRows(db, sortResultItemsTable, eq(sortResultItemsTable.id, uCbResultItemId))).toBe(0);
    expect(await countRows(db, sortResultSharesTable, eq(sortResultSharesTable.id, uCbShareId))).toBe(0);

    expect(await countRows(db, collectionsTable, eq(collectionsTable.id, cbCollectionId))).toBe(1);
    expect(await countRows(db, itemsTable, eq(itemsTable.id, cbItemId))).toBe(1);
    expect(await countRows(db, sessionsTable, eq(sessionsTable.id, cbVSessionId))).toBe(1);
    expect(await countRows(db, sortResultsTable, eq(sortResultsTable.id, cbVResultId))).toBe(1);
    expect(await countRows(db, sortResultItemsTable, eq(sortResultItemsTable.id, cbVResultItemId))).toBe(1);

    const userRow = await rawUserRow(userId);
    expect(userRow).not.toBeNull();
    expect(userRow!.email).toBe(`deleted+${userId}@deleted.invalid`);
    expect(userRow!.name).toBe(`deleted+${userId}@deleted.invalid`);
    expect(userRow!.image).toBeNull();
    expect(userRow!.emailVerified).toBe(false);

    const acctRows = await db.select().from(accountTable).where(eq(accountTable.userId, userId));
    expect(acctRows).toHaveLength(0);
    const sessRows = await db.select().from(sessionTable).where(eq(sessionTable.userId, userId));
    expect(sessRows).toHaveLength(0);

    const vtRows = await db
      .select()
      .from(verificationTable)
      .where(eq(verificationTable.identifier, `u-${userId}@adored.test`));
    expect(vtRows).toHaveLength(0);

    expect(mockDel).toHaveBeenCalledWith(caPhotoKey);
  });

  it("401 when no session", async () => {
    mockGetSession.mockResolvedValue(null);
    const res = await meDelete();
    expect(res.status).toBe(401);
  });

  it("DELETE keys off session id — cannot delete another user's account", async () => {
    mockGetSession.mockResolvedValue({ user: { id: userId } });
    const res = await meDelete();
    expect(res.status).toBe(200);

    const vRow = await rawUserRow(otherUserId);
    expect(vRow).not.toBeNull();
    expect(vRow!.email).toBe(`v-${otherUserId}@adored.test`);
  });

  it("non-vacuous proof: dropping one delete makes the test fail (session not erased without deleteByCurator)", async () => {
    const { db } = getTestDb();

    const { SessionRepository } = await import(
      "@/server/repositories/implementations/SessionRepository"
    );
    const original = SessionRepository.prototype.deleteByCurator;
    SessionRepository.prototype.deleteByCurator = async () => {};

    try {
      const { AccountDeletionService } = await import(
        "@/server/services/AccountDeletionService"
      );
      await new AccountDeletionService(db).deleteCurrentUser(userId);

      const surviving = await db
        .select()
        .from(sessionsTable)
        .where(eq(sessionsTable.id, uCbSessionId));
      expect(surviving).toHaveLength(1);
    } finally {
      SessionRepository.prototype.deleteByCurator = original;
    }
  });

  it("F1: purges a SOFT-DELETED owned collection and its children/blobs", async () => {
    const { db } = getTestDb();

    const archivedColId = generateId("col");
    const archivedKey = "https://blob.example/archived-hero.jpg";
    await db.insert(collectionsTable).values({
      id: archivedColId,
      ownerId: userId,
      name: "Archived CA",
      slug: `arch-${archivedColId}`,
      status: "archived",
      deletedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const archivedItemId = generateId("item");
    await db.insert(itemsTable).values({
      id: archivedItemId,
      collectionId: archivedColId,
      name: "Archived Item",
      unit: "imperial",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const archivedPhotoId = generateId("photo");
    await db.insert(photosTable).values({
      id: archivedPhotoId,
      itemId: archivedItemId,
      collectionId: archivedColId,
      blobKey: archivedKey,
      filename: "archived-hero.jpg",
      mimeType: "image/jpeg",
      fileSize: 1,
      uploadedBy: userId,
      isHero: true,
      rotation: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    expect(await countRows(db, collectionsTable, eq(collectionsTable.id, archivedColId))).toBe(1);
    expect(await countRows(db, itemsTable, eq(itemsTable.id, archivedItemId))).toBe(1);
    expect(await countRows(db, photosTable, eq(photosTable.id, archivedPhotoId))).toBe(1);

    mockGetSession.mockResolvedValue({ user: { id: userId } });
    const res = await meDelete();
    expect(res.status).toBe(200);

    expect(await countRows(db, collectionsTable, eq(collectionsTable.id, archivedColId))).toBe(0);
    expect(await countRows(db, itemsTable, eq(itemsTable.id, archivedItemId))).toBe(0);
    expect(await countRows(db, photosTable, eq(photosTable.id, archivedPhotoId))).toBe(0);
    expect(mockDel).toHaveBeenCalledWith(archivedKey);
  });

  it("F6a: owned-collection purge writes a collection.purge audit row", async () => {
    const { db } = getTestDb();
    const { auditLogTable } = await import("@/lib/db/schema");

    mockGetSession.mockResolvedValue({ user: { id: userId } });
    const res = await meDelete();
    expect(res.status).toBe(200);

    const auditRows = await db
      .select()
      .from(auditLogTable)
      .where(eq(auditLogTable.collectionId, caCollectionId));
    expect(auditRows.length).toBeGreaterThanOrEqual(1);
    expect(auditRows.some((r) => r.action === "collection.purge" && r.actorId === userId)).toBe(true);
  });

  it("purses-obe0: account deletion writes an account.delete audit row attributed to the actor", async () => {
    const { db } = getTestDb();
    const { auditLogTable } = await import("@/lib/db/schema");

    mockGetSession.mockResolvedValue({ user: { id: userId } });
    const res = await meDelete();
    expect(res.status).toBe(200);

    const auditRows = await db
      .select()
      .from(auditLogTable)
      .where(eq(auditLogTable.action, "account.delete"));

    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]).toMatchObject({
      action: "account.delete",
      targetType: "user",
      targetId: userId,
      actorId: userId,
      collectionId: "__account__",
    });
    expect((auditRows[0].metadata as Record<string, number>).ownedCollections).toBe(1);
  });

  it("purses-obe0: the account.delete sentinel row never surfaces in a real collection's audit view", async () => {
    const { db } = getTestDb();
    const { AuditLogRepository } = await import(
      "@/server/repositories/implementations/AuditLogRepository"
    );

    mockGetSession.mockResolvedValue({ user: { id: userId } });
    const res = await meDelete();
    expect(res.status).toBe(200);

    const auditRepo = new AuditLogRepository(db);

    const sentinelRows = await auditRepo.findByCollection("__account__");
    expect(sentinelRows.some((r) => r.action === "account.delete")).toBe(true);

    const cbAudit = await auditRepo.findByCollection(cbCollectionId);
    expect(cbAudit.some((r) => r.action === "account.delete")).toBe(false);

    const caAudit = await auditRepo.findByCollection(caCollectionId);
    expect(caAudit.some((r) => r.action === "account.delete")).toBe(false);
  });

  it("F2: scrubs uploaded_by on borrowed photos; row + V's collection survive", async () => {
    const { db } = getTestDb();

    const borrowedPhotoId = generateId("photo");
    const borrowedPhotoKey = "https://blob.example/borrowed-by-u.jpg";
    await db.insert(photosTable).values({
      id: borrowedPhotoId,
      itemId: cbItemId,
      collectionId: cbCollectionId,
      blobKey: borrowedPhotoKey,
      filename: "borrowed-by-u.jpg",
      mimeType: "image/jpeg",
      fileSize: 1,
      uploadedBy: userId,
      isHero: false,
      rotation: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const before = await db.select().from(photosTable).where(eq(photosTable.id, borrowedPhotoId));
    expect(before).toHaveLength(1);
    expect(before[0].uploadedBy).toBe(userId);

    mockGetSession.mockResolvedValue({ user: { id: userId } });
    const res = await meDelete();
    expect(res.status).toBe(200);

    const after = await db.select().from(photosTable).where(eq(photosTable.id, borrowedPhotoId));
    expect(after).toHaveLength(1);
    expect(after[0].uploadedBy).toBe(`deleted+${userId}@deleted.invalid`);
    expect(after[0].blobKey).toBe(borrowedPhotoKey);
    expect(mockDel).not.toHaveBeenCalledWith(borrowedPhotoKey);
    expect(await countRows(db, collectionsTable, eq(collectionsTable.id, cbCollectionId))).toBe(1);
  });

  it("F3: scrubs invitation email in borrowed collection; row survives", async () => {
    const { db } = getTestDb();

    const borrowedInvId = generateId("inv");
    const uEmail = `u-${userId}@adored.test`;
    await db.insert(invitationsTable).values({
      id: borrowedInvId,
      collectionId: cbCollectionId,
      email: uEmail,
      token: generateId("invtok"),
      status: "accepted",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const before = await db.select().from(invitationsTable).where(eq(invitationsTable.id, borrowedInvId));
    expect(before).toHaveLength(1);
    expect(before[0].email).toBe(uEmail);

    mockGetSession.mockResolvedValue({ user: { id: userId } });
    const res = await meDelete();
    expect(res.status).toBe(200);

    const after = await db.select().from(invitationsTable).where(eq(invitationsTable.id, borrowedInvId));
    expect(after).toHaveLength(1);
    expect(after[0].email).toBe(`deleted+${userId}@deleted.invalid`);
  });

  it("F4: when an owned-collection purge throws, PII is NOT scrubbed and route returns 500", async () => {
    const { db } = getTestDb();

    const { CollectionPurgeService } = await import(
      "@/server/services/CollectionPurgeService"
    );
    const original = CollectionPurgeService.prototype.purge;
    CollectionPurgeService.prototype.purge = async () => {
      throw new Error("simulated purge failure");
    };

    try {
      mockGetSession.mockResolvedValue({ user: { id: userId } });
      const res = await meDelete();

      expect(res.status).toBe(500);

      const userRow = await rawUserRow(userId);
      expect(userRow).not.toBeNull();
      expect(userRow!.email).toBe(`u-${userId}@adored.test`);
      expect(userRow!.name).toBe("User U");
      expect(userRow!.emailVerified).toBe(true);

      const acctRows = await db.select().from(accountTable).where(eq(accountTable.userId, userId));
      expect(acctRows.length).toBeGreaterThanOrEqual(1);
      expect(acctRows[0].password).toBe("hashed");
      const sessRows = await db.select().from(sessionTable).where(eq(sessionTable.userId, userId));
      expect(sessRows.length).toBeGreaterThanOrEqual(1);

      expect(await countRows(db, membershipsTable, eq(membershipsTable.id, uMembershipId))).toBe(1);
    } finally {
      CollectionPurgeService.prototype.purge = original;
    }
  });
});
