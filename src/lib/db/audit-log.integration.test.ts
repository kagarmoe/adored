// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { mockAuth } from "../../../e2e/fixtures/mock-auth";
import { seedBaseline } from "../../../e2e/fixtures/seed";
import { generateId } from "@/lib/id";
import { AuditLogRepository } from "@/server/repositories/implementations/AuditLogRepository";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { PhotoRepository } from "@/server/repositories/implementations/PhotoRepository";
import { CollectionPreferenceItemRepository } from "@/server/repositories/implementations/CollectionPreferenceItemRepository";
import { MembershipRepository } from "@/server/repositories/implementations/MembershipRepository";

const { mockGetSession, mockBlobDel } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
  mockBlobDel: vi.fn(),
}));
vi.mock("@/lib/auth", () => mockAuth(mockGetSession));
vi.mock("@vercel/blob", () => ({ del: mockBlobDel }));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

import { POST as purge } from "@/app/api/items/[id]/purge/route";
import { GET as auditRoute } from "@/app/api/collections/[id]/audit/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

describeDb("AuditLogRepository (repo -> DB) — purses-ite", () => {
  let collectionId: string;

  beforeEach(async () => {
    await resetDb();
    const ownerId = await seedBaseline();
    const { db } = getTestDb();
    collectionId = generateId("col");
    await db.execute(sql`
      INSERT INTO collections (id, owner_id, name, status, created_at, updated_at)
      VALUES (${collectionId}, ${ownerId}, 'Audit test', 'active', now(), now())
    `);
  });

  afterAll(async () => {
    await closeDb();
  });

  it("records entries and reads them back newest-first (total order)", async () => {
    const repo = new AuditLogRepository(getTestDb().db);
    await repo.record({
      actorId: "u-actor",
      action: "item.purge",
      targetType: "item",
      targetId: "itm-1",
      collectionId,
      metadata: { photosDeleted: 2, preferencesDeleted: 1 },
    });
    await repo.record({
      actorId: "u-actor",
      action: "item.purge",
      targetType: "item",
      targetId: "itm-2",
      collectionId,
      metadata: { photosDeleted: 0, preferencesDeleted: 0 },
    });

    const rows = await repo.findByCollection(collectionId);
    expect(rows).toHaveLength(2);
    expect(rows[0].targetId).toBe("itm-2");
    expect(rows[1].targetId).toBe("itm-1");
    expect(rows[0].action).toBe("item.purge");
    expect(rows[0].targetType).toBe("item");
    expect(rows[0].actorId).toBe("u-actor");
    expect(rows[1].metadata).toEqual({ photosDeleted: 2, preferencesDeleted: 1 });
    expect(rows[0].createdAt).toBeInstanceOf(Date);
  });

  it("omitted metadata persists as null", async () => {
    const repo = new AuditLogRepository(getTestDb().db);
    await repo.record({
      actorId: "u",
      action: "collection.purge",
      targetType: "collection",
      targetId: collectionId,
      collectionId,
    });
    const rows = await repo.findByCollection(collectionId);
    expect(rows).toHaveLength(1);
    expect(rows[0].metadata).toBeNull();
    expect(rows[0].action).toBe("collection.purge");
    expect(rows[0].targetType).toBe("collection");
  });

  it("limit actually truncates the result set", async () => {
    const repo = new AuditLogRepository(getTestDb().db);
    for (let i = 0; i < 5; i++) {
      await repo.record({
        actorId: "u",
        action: "item.purge",
        targetType: "item",
        targetId: `itm-${i}`,
        collectionId,
      });
    }
    const rows = await repo.findByCollection(collectionId, { limit: 3 });
    expect(rows).toHaveLength(3);
    expect(rows[0].targetId).toBe("itm-4");
  });

  it("scopes to the collection (no cross-collection leak)", async () => {
    const repo = new AuditLogRepository(getTestDb().db);
    await repo.record({
      actorId: "u",
      action: "item.purge",
      targetType: "item",
      targetId: "x",
      collectionId,
    });
    expect(await repo.findByCollection("col-other")).toHaveLength(0);
  });
});

const HTTP_KEY_A = "https://blob.example/a.jpg";
const HTTP_KEY_B = "https://blob.example/b.jpg";

describeDb("item purge -> audit_log (route -> service -> DB) — purses-ite", () => {
  let ownerId: string;
  let collectionId: string;

  /** Seed an item with EXACTLY 2 active http photos and EXACTLY 1 owner
   *  preference, so the audit metadata is the unambiguous {2, 1}. */
  async function seedItemWithChildren(): Promise<string> {
    const { db } = getTestDb();
    const item = await new ItemRepository(db).create({ collectionId });
    const photoRepo = new PhotoRepository(db);
    await photoRepo.create({
      itemId: item.id, collectionId, blobKey: HTTP_KEY_A, filename: "a.jpg",
      mimeType: "image/jpeg", fileSize: 1, uploadedBy: ownerId, isHero: true,
    });
    await photoRepo.create({
      itemId: item.id, collectionId, blobKey: HTTP_KEY_B, filename: "b.jpg",
      mimeType: "image/jpeg", fileSize: 1, uploadedBy: ownerId, isHero: false,
    });
    await new CollectionPreferenceItemRepository(db).create({
      collectionId, curatorId: ownerId, itemId: item.id,
      score: 0.5, confidence: 1, rankBucket: "medium", comparisonCount: 0,
    });
    return item.id;
  }

  async function photoRowCount(itemId: string): Promise<number> {
    const { db } = getTestDb();
    const rows = await db.execute(
      sql`SELECT count(*)::int AS n FROM photos WHERE item_id = ${itemId}`,
    );
    return Number((rows as unknown as { n: number }[])[0].n);
  }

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
    const { db } = getTestDb();
    collectionId = generateId("col");
    await db.execute(sql`
      INSERT INTO collections (id, owner_id, name, status, created_at, updated_at)
      VALUES (${collectionId}, ${ownerId}, 'Purge audit test', 'active', now(), now())
    `);
  });

  afterAll(async () => {
    await closeDb();
  });

  it("a committed purge writes exactly one audit row with actor + metadata counts", async () => {
    const { db } = getTestDb();
    const itemId = await seedItemWithChildren();
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await purge(
      new Request(`http://localhost/api/items/${itemId}/purge`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: "PURGE", actorId: "ATTACKER" }),
      }) as any,
      { params: Promise.resolve({ id: itemId }) },
    );
    expect(res.status).toBe(200);

    const rows = await new AuditLogRepository(db).findByCollection(collectionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "item.purge",
      targetType: "item",
      targetId: itemId,
      collectionId,
      actorId: ownerId,
    });
    expect(rows[0].actorId).not.toBe("ATTACKER");
    expect(rows[0].metadata).toEqual({ photosDeleted: 2, preferencesDeleted: 1 });
  });

  it("ATOMICITY: if the audit write fails, the whole purge rolls back (zero audit rows, item survives)", async () => {
    const { db } = getTestDb();
    const itemId = await seedItemWithChildren();
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const spy = vi
      .spyOn(AuditLogRepository.prototype, "record")
      .mockRejectedValueOnce(new Error("audit boom"));

    const res = await purge(
      new Request(`http://localhost/api/items/${itemId}/purge`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: "PURGE" }),
      }) as any,
      { params: Promise.resolve({ id: itemId }) },
    );
    expect(res.status).toBe(500);

    expect(await new ItemRepository(db).findByIdIncludingDeleted(itemId)).not.toBeNull();
    expect(await photoRowCount(itemId)).toBe(2);
    expect(await prefRowCount(itemId)).toBe(1);
    expect(await new AuditLogRepository(db).findByCollection(collectionId)).toHaveLength(0);

    spy.mockRestore();
  });
});

describeDb("GET /api/collections/[id]/audit (owner-only) — purses-ite", () => {
  let ownerId: string;
  let memberId: string;
  let strangerId: string;
  let collectionId: string;
  let emptyCollectionId: string;

  /** Insert a bare user row (no password needed — auth is mocked) and return its id. */
  async function seedUserRow(label: string): Promise<string> {
    const { db } = getTestDb();
    const id = generateId("user");
    await db
      .insert((await import("@/lib/db/schema")).user)
      .values({ id, email: `${label}-${id}@adored.test`, name: label });
    return id;
  }

  function auditReq(id: string, limit?: string): NextRequest {
    const qs = limit == null ? "" : `?limit=${limit}`;
    return new NextRequest(`http://localhost/api/collections/${id}/audit${qs}`);
  }

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    ownerId = await seedBaseline();
    const { db } = getTestDb();

    collectionId = generateId("col");
    emptyCollectionId = generateId("col");
    await db.execute(sql`
      INSERT INTO collections (id, owner_id, name, status, created_at, updated_at)
      VALUES
        (${collectionId}, ${ownerId}, 'Audit read', 'active', now(), now()),
        (${emptyCollectionId}, ${ownerId}, 'Audit read empty', 'active', now(), now())
    `);

    memberId = await seedUserRow("member");
    await new MembershipRepository(db).create({
      collectionId, userId: memberId, role: "curator",
    });

    strangerId = await seedUserRow("stranger");

    const repo = new AuditLogRepository(db);
    await repo.record({
      actorId: ownerId, action: "item.purge", targetType: "item",
      targetId: "itm-older", collectionId,
    });
    await repo.record({
      actorId: ownerId, action: "item.purge", targetType: "item",
      targetId: "itm-newer", collectionId,
    });
  });

  afterAll(async () => {
    await closeDb();
  });

  it("owner gets the collection's entries, newest-first", async () => {
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    const res = await auditRoute(auditReq(collectionId), { params: Promise.resolve({ id: collectionId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveLength(2);
    expect(body[0].targetId).toBe("itm-newer");
    expect(body[1].targetId).toBe("itm-older");
    expect(new Date(body[0].createdAt).getTime()).toBeGreaterThanOrEqual(
      new Date(body[1].createdAt).getTime(),
    );
  });

  it("non-owner member -> 403 (membership is not enough to read the trail)", async () => {
    mockGetSession.mockResolvedValue({ user: { id: memberId } });
    const res = await auditRoute(auditReq(collectionId), { params: Promise.resolve({ id: collectionId }) });
    expect(res.status).toBe(403);
  });

  it("stranger on a valid foreign collection -> 403; truly-absent id -> 404", async () => {
    mockGetSession.mockResolvedValue({ user: { id: strangerId } });
    expect(
      (await auditRoute(auditReq(collectionId), { params: Promise.resolve({ id: collectionId }) })).status,
    ).toBe(403);
    expect(
      (await auditRoute(auditReq("col-absent"), { params: Promise.resolve({ id: "col-absent" }) })).status,
    ).toBe(404);
  });

  it("empty collection -> 200 []", async () => {
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    const res = await auditRoute(auditReq(emptyCollectionId), { params: Promise.resolve({ id: emptyCollectionId }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it("?limit=abc/-5/99999 all return a bounded, non-error result (clamped, never 500)", async () => {
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    for (const q of ["abc", "-5", "99999"]) {
      const res = await auditRoute(auditReq(collectionId, q), { params: Promise.resolve({ id: collectionId }) });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body)).toBe(true);
      expect(body.length).toBeLessThanOrEqual(200);
    }
  });

  it("401 when unauthenticated (no session)", async () => {
    mockGetSession.mockResolvedValue(null);
    const res = await auditRoute(auditReq(collectionId), { params: Promise.resolve({ id: collectionId }) });
    expect(res.status).toBe(401);
  });
});
