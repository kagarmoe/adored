// @vitest-environment node

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline, seedBareCollection, seedFullCollection, seedUserRow } from "../../../e2e/fixtures/seed";
import { mockAuth } from "../../../e2e/fixtures/mock-auth";
import { CollectionRepository } from "@/server/repositories/implementations/CollectionRepository";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { MembershipRepository } from "@/server/repositories/implementations/MembershipRepository";

const { mockGetSession } = vi.hoisted(() => ({ mockGetSession: vi.fn() }));

vi.mock("@/lib/auth", () => mockAuth(mockGetSession));

vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

import { GET as membersGet, POST as membersPost } from "@/app/api/collections/[id]/members/route";
import { POST as archivePost } from "@/app/api/collections/[id]/archive/route";
import { POST as collectionRestorePost } from "@/app/api/collections/[id]/restore/route";
import { POST as itemRestorePost } from "@/app/api/items/[id]/restore/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

function req(method: string, body?: unknown) {
  return new Request("http://localhost/", {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }) as any;
}

const getReq = () => req("GET");
const postReq = (body?: unknown) => req("POST", body ?? {});

describeDb("lifecycle route integration tests — members + archive/restore", () => {
  let ownerId: string;
  let strangerId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    ownerId = await seedBaseline();
    strangerId = await seedUserRow("stranger");
  });

  afterAll(async () => {
    await closeDb();
  });

  describe("GET /api/collections/[id]/members", () => {
    it("401 when unauthenticated", async () => {
      mockGetSession.mockResolvedValue(null);
      const { collectionId } = await seedFullCollection(ownerId);

      const res = await membersGet(getReq(), { params: Promise.resolve({ id: collectionId }) });
      expect(res.status).toBe(401);
    });

    it("happy path — owner gets the membership list (real rows)", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const { collectionId, memberId } = await seedFullCollection(ownerId);

      const res = await membersGet(getReq(), { params: Promise.resolve({ id: collectionId }) });
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(Array.isArray(body)).toBe(true);
      expect(body).toHaveLength(1);
      expect(body[0]).toMatchObject({ collectionId, userId: memberId });
    });

    it("happy path — member gets the membership list (real rows)", async () => {
      const { collectionId, memberId } = await seedFullCollection(ownerId);
      mockGetSession.mockResolvedValue({ user: { id: memberId } });

      const res = await membersGet(getReq(), { params: Promise.resolve({ id: collectionId }) });
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(Array.isArray(body)).toBe(true);
    });


    it("returns empty array for collection with no members", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const collectionId = await seedBareCollection(ownerId);

      const res = await membersGet(getReq(), { params: Promise.resolve({ id: collectionId }) });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual([]);
    });
  });

  describe("POST /api/collections/[id]/members", () => {
    it("401 when unauthenticated", async () => {
      mockGetSession.mockResolvedValue(null);
      const { collectionId } = await seedFullCollection(ownerId);

      const res = await membersPost(
        postReq({ userId: strangerId }),
        { params: Promise.resolve({ id: collectionId }) },
      );
      expect(res.status).toBe(401);
    });

    it("403 when non-owner (non-manager) tries to add a member", async () => {
      const { collectionId, memberId } = await seedFullCollection(ownerId);
      mockGetSession.mockResolvedValue({ user: { id: memberId } });

      const res = await membersPost(
        postReq({ userId: strangerId }),
        { params: Promise.resolve({ id: collectionId }) },
      );
      expect(res.status).toBe(403);
    });


    it("happy path — owner adds a new member; real membership row created", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const collectionId = await seedBareCollection(ownerId);
      const { db } = getTestDb();

      const newUserId = await seedUserRow("new-member");

      const res = await membersPost(
        postReq({ userId: newUserId }),
        { params: Promise.resolve({ id: collectionId }) },
      );
      expect(res.status).toBe(201);

      const body = await res.json();
      expect(body).toMatchObject({ collectionId, userId: newUserId });

      const membershipRepo = new MembershipRepository(db);
      const memberships = await membershipRepo.findByCollection(collectionId);
      expect(memberships).toHaveLength(1);
      expect(memberships[0]).toMatchObject({ collectionId, userId: newUserId, role: "curator" });
    });

    it("400 on invalid JSON body", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const { collectionId } = await seedFullCollection(ownerId);

      const badReq = new Request("http://localhost/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "not-json",
      }) as any;

      const res = await membersPost(badReq, { params: Promise.resolve({ id: collectionId }) });
      expect(res.status).toBe(400);
    });

    it("404s an absent collection (requireApiCapability resolves-then-authorizes)", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });

      const res = await membersPost(
        postReq({ userId: strangerId }),
        { params: Promise.resolve({ id: "col-absent" }) },
      );
      expect(res.status).toBe(404);
    });

    it("owner gets 400 on an invalid body (missing userId) via errorResponse — no member created (purses-pv9)", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const collectionId = await seedBareCollection(ownerId);
      const { db } = getTestDb();
      const before = await new MembershipRepository(db).findByCollection(collectionId);

      const res = await membersPost(
        postReq({}),
        { params: Promise.resolve({ id: collectionId }) },
      );
      expect(res.status).toBe(400);
      expect(await new MembershipRepository(db).findByCollection(collectionId)).toHaveLength(before.length);
    });
  });

  describe("POST /api/collections/[id]/archive", () => {
    it("401 when unauthenticated", async () => {
      mockGetSession.mockResolvedValue(null);
      const { collectionId } = await seedFullCollection(ownerId);

      const res = await archivePost(postReq(), { params: Promise.resolve({ id: collectionId }) });
      expect(res.status).toBe(401);
    });

    it("403 when non-owner member tries to archive", async () => {
      const { collectionId, memberId } = await seedFullCollection(ownerId);
      mockGetSession.mockResolvedValue({ user: { id: memberId } });

      const res = await archivePost(postReq(), { params: Promise.resolve({ id: collectionId }) });
      expect(res.status).toBe(403);
    });


    it("404s an absent collection (resolve-then-authorize)", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });

      const res = await archivePost(postReq(), { params: Promise.resolve({ id: "col-absent" }) });
      expect(res.status).toBe(404);
    });

    it("happy path — owner archives; DB status flips to 'archived'", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const { db } = getTestDb();
      const { collectionId } = await seedFullCollection(ownerId);

      const before = await new CollectionRepository(db).findById(collectionId);
      expect(before?.status).toBe("active");

      const res = await archivePost(postReq(), { params: Promise.resolve({ id: collectionId }) });
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body).toMatchObject({ id: collectionId, status: "archived" });

      const after = await new CollectionRepository(db).findById(collectionId);
      expect(after?.status).toBe("archived");
    });
  });

  describe("POST /api/collections/[id]/restore", () => {
    it("401 when unauthenticated", async () => {
      mockGetSession.mockResolvedValue(null);
      const { collectionId } = await seedFullCollection(ownerId);

      const res = await collectionRestorePost(postReq(), { params: Promise.resolve({ id: collectionId }) });
      expect(res.status).toBe(401);
    });

    it("403 when non-owner member tries to restore", async () => {
      const { collectionId, memberId } = await seedFullCollection(ownerId);
      mockGetSession.mockResolvedValue({ user: { id: memberId } });

      const res = await collectionRestorePost(postReq(), { params: Promise.resolve({ id: collectionId }) });
      expect(res.status).toBe(403);
    });


    it("404s an absent collection (resolve-then-authorize)", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });

      const res = await collectionRestorePost(postReq(), { params: Promise.resolve({ id: "col-absent" }) });
      expect(res.status).toBe(404);
    });

    it("happy path — owner restores archived collection; DB status flips to 'active'", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const { db } = getTestDb();
      const { collectionId } = await seedFullCollection(ownerId);

      await new CollectionRepository(db).update(collectionId, { status: "archived" });
      const before = await new CollectionRepository(db).findById(collectionId);
      expect(before?.status).toBe("archived");

      const res = await collectionRestorePost(postReq(), { params: Promise.resolve({ id: collectionId }) });
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body).toMatchObject({ id: collectionId, status: "active" });

      const after = await new CollectionRepository(db).findById(collectionId);
      expect(after?.status).toBe("active");
    });

    it("archive → restore round-trip; collection returns to 'active'", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const { db } = getTestDb();
      const { collectionId } = await seedFullCollection(ownerId);

      await archivePost(postReq(), { params: Promise.resolve({ id: collectionId }) });
      const archived = await new CollectionRepository(db).findById(collectionId);
      expect(archived?.status).toBe("archived");

      const restoreRes = await collectionRestorePost(postReq(), { params: Promise.resolve({ id: collectionId }) });
      expect(restoreRes.status).toBe(200);

      const restored = await new CollectionRepository(db).findById(collectionId);
      expect(restored?.status).toBe("active");
    });
  });

  describe("POST /api/items/[id]/restore", () => {
    it("401 when unauthenticated", async () => {
      mockGetSession.mockResolvedValue(null);
      const { itemAId } = await seedFullCollection(ownerId);

      const res = await itemRestorePost(postReq(), { params: Promise.resolve({ id: itemAId }) });
      expect(res.status).toBe(401);
    });

    it("happy path — owner restores a soft-deleted item; deletedAt cleared", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const { db } = getTestDb();
      const { collectionId } = await seedFullCollection(ownerId);

      const itemRepo = new ItemRepository(db);
      const item = await itemRepo.create({ collectionId, name: "Restore Me" });
      await itemRepo.softDelete(item.id);

      const deleted = await itemRepo.findByIdIncludingDeleted(item.id);
      expect(deleted?.deletedAt).not.toBeNull();

      const res = await itemRestorePost(postReq(), { params: Promise.resolve({ id: item.id }) });
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body).toMatchObject({ id: item.id, collectionId });
      expect(body.deletedAt).toBeNull();

      const restored = await itemRepo.findById(item.id);
      expect(restored).not.toBeNull();
      expect(restored?.deletedAt).toBeNull();
    });

    it("403s a stranger restoring a foreign item — and leaves it soft-deleted", async () => {
      mockGetSession.mockResolvedValue({ user: { id: strangerId } });
      const { db } = getTestDb();
      const { collectionId } = await seedFullCollection(ownerId);

      const itemRepo = new ItemRepository(db);
      const item = await itemRepo.create({ collectionId, name: "Foreign Item" });
      await itemRepo.softDelete(item.id);

      const res = await itemRestorePost(postReq(), { params: Promise.resolve({ id: item.id }) });
      expect(res.status).toBe(403);

      expect(await itemRepo.findById(item.id)).toBeNull();
      const stillDeleted = await itemRepo.findByIdIncludingDeleted(item.id);
      expect(stillDeleted?.deletedAt).not.toBeNull();
    });

    it("404s an absent item id (resolve-then-authorize)", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });

      const res = await itemRestorePost(postReq(), { params: Promise.resolve({ id: "item-absent" }) });
      expect(res.status).toBe(404);
    });
  });
});
