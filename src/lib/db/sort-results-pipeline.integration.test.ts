// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline } from "../../../e2e/fixtures/seed";
import { generateId } from "@/lib/id";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { CollectionPreferenceItemRepository } from "@/server/repositories/implementations/CollectionPreferenceItemRepository";
import { SortResultRepository } from "@/server/repositories/implementations/SortResultRepository";
import { SortResultItemRepository } from "@/server/repositories/implementations/SortResultItemRepository";
import { SortResultShareRepository } from "@/server/repositories/implementations/SortResultShareRepository";
import { SessionRepository } from "@/server/repositories/implementations/SessionRepository";
import { SortResultService } from "@/server/services/SortResultService";
import { buildRanking } from "@/server/services/sortResultMaterialization";
import { partitionRanked } from "@/lib/results-buckets";

const { mockGetSession, UnauthorizedError } = vi.hoisted(() => {
  class UnauthorizedError extends Error {
    constructor(message = "Unauthorized") { super(message); this.name = "UnauthorizedError"; }
  }
  return { mockGetSession: vi.fn(), UnauthorizedError };
});
vi.mock("@/lib/auth", () => ({
  getSession: mockGetSession,
  requireAuth: async () => {
    const s = await mockGetSession();
    if (!s?.user) throw new Error("Unauthorized");
    return s.user;
  },
  UnauthorizedError,
}));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

import { POST as createResult } from "@/app/api/sort-results/route";
import { GET as getResult } from "@/app/api/sort-results/[id]/route";
import { POST as finalizeResult } from "@/app/api/sort-results/[id]/finalize/route";
import { GET as getItem } from "@/app/api/sort-results/[id]/items/[rid]/route";
import { POST as createShare } from "@/app/api/sort-results/[id]/shares/route";
import { GET as getShare, PATCH as patchShare, DELETE as deleteShare } from "@/app/api/sort-results/[id]/shares/[sid]/route";
import { POST as supersede } from "@/app/api/sort-results/[id]/supersede/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

function jsonReq(method: string, body?: unknown): Request {
  return new Request("http://localhost/api/sort-results/x", {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
/** A request whose body is malformed JSON, so handler `req.json()` throws SyntaxError. */
function badJsonReq(method: string): Request {
  return new Request("http://localhost/api/sort-results/x", {
    method,
    headers: { "content-type": "application/json" },
    body: "{not json",
  });
}

describeDb("sort-results pipeline: happy + error branches (route -> repo -> DB)", () => {
  let ownerId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    ownerId = await seedBaseline();
  });
  afterAll(async () => {
    await closeDb();
  });

  /** A collection owned by ownerId. */
  async function seedCollection(): Promise<string> {
    const { db } = getTestDb();
    const collectionId = generateId("col");
    await db.execute(sql`
      INSERT INTO collections (id, owner_id, name, status, created_at, updated_at)
      VALUES (${collectionId}, ${ownerId}, 'Pipeline branches', 'active', now(), now())
    `);
    return collectionId;
  }

  /**
   * Seed a populated DRAFT result (owner = curator) the correct way: two real
   * items + two preferences, then SortResultService.createDraftResult materializes
   * one ranked SortResultItem per preference. Returns ids the cases assert against.
   */
  async function seedPopulatedDraft() {
    const { db } = getTestDb();
    const collectionId = await seedCollection();
    const itemRepo = new ItemRepository(db);
    const lowItem = await itemRepo.create({ collectionId });
    const highItem = await itemRepo.create({ collectionId });

    const prefRepo = new CollectionPreferenceItemRepository(db);
    await prefRepo.create({
      collectionId, curatorId: ownerId, itemId: lowItem.id,
      score: 0.875, confidence: 1, rankBucket: "top", comparisonCount: 0,
      orderRank: 1,
    });
    await prefRepo.create({
      collectionId, curatorId: ownerId, itemId: highItem.id,
      score: 0.875, confidence: 1, rankBucket: "top", comparisonCount: 0,
      orderRank: 0,
    });

    const service = new SortResultService(
      new SortResultRepository(db),
      new SortResultItemRepository(db),
      prefRepo,
      db,
    );
    const result = await service.createDraftResult(collectionId, ownerId, "Draft branches");
    return { collectionId, resultId: result.id, highItemId: highItem.id, lowItemId: lowItem.id };
  }

  function login(id: string) {
    mockGetSession.mockResolvedValue({ user: { id } });
  }

  describe("POST /api/sort-results (create) — input validation", () => {
    it("400s a body missing collectionId; no result row is created", async () => {
      const { db } = getTestDb();
      const collectionId = await seedCollection();
      expect(await new SortResultRepository(db).findByCollection(collectionId)).toEqual([]);

      login(ownerId);
      const res = await createResult(jsonReq("POST", { name: "X" }) as any);
      expect(res.status).toBe(400);
      expect(await new SortResultRepository(db).findByCollection(collectionId)).toEqual([]);
    });

    it("400s a body missing name; no result row is created", async () => {
      const { db } = getTestDb();
      const collectionId = await seedCollection();
      expect(await new SortResultRepository(db).findByCollection(collectionId)).toEqual([]);

      login(ownerId);
      const res = await createResult(jsonReq("POST", { collectionId }) as any);
      expect(res.status).toBe(400);
      expect(await new SortResultRepository(db).findByCollection(collectionId)).toEqual([]);
    });
  });

  describe("GET /api/sort-results/[id]", () => {
    it("200s for the curator and returns the result", async () => {
      const { resultId } = await seedPopulatedDraft();
      login(ownerId);
      const res = await getResult(jsonReq("GET") as any, { params: Promise.resolve({ id: resultId }) } as any);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({ id: resultId, status: "draft", curatorId: ownerId });
    });
  });

  describe("POST /api/sort-results/[id]/finalize", () => {
    it("200s and flips a draft to finalized (status persists, read back)", async () => {
      const { db } = getTestDb();
      const { resultId } = await seedPopulatedDraft();
      expect((await new SortResultRepository(db).findById(resultId))!.status).toBe("draft");

      login(ownerId);
      const res = await finalizeResult(jsonReq("POST") as any, { params: Promise.resolve({ id: resultId }) } as any);
      expect(res.status).toBe(200);
      expect((await res.json()).status).toBe("finalized");

      const persisted = await new SortResultRepository(db).findById(resultId);
      expect(persisted!.status).toBe("finalized");
      expect(persisted!.finalizedAt).not.toBeNull();
    });

    it("409s when finalizing an already-finalized result (state guard)", async () => {
      const { db } = getTestDb();
      const { resultId } = await seedPopulatedDraft();
      login(ownerId);
      const first = await finalizeResult(jsonReq("POST") as any, { params: Promise.resolve({ id: resultId }) } as any);
      expect(first.status).toBe(200);

      const second = await finalizeResult(jsonReq("POST") as any, { params: Promise.resolve({ id: resultId }) } as any);
      expect(second.status).toBe(409);
      expect((await new SortResultRepository(db).findById(resultId))!.status).toBe("finalized");
    });

    it("completes the curator's open (active) session in the same finalize", async () => {
      const { db } = getTestDb();
      const { collectionId, resultId } = await seedPopulatedDraft();
      const sessionRepo = new SessionRepository(db);
      const openSession = await sessionRepo.create({ collectionId, curatorId: ownerId });
      expect(openSession.status).toBe("active");

      login(ownerId);
      const res = await finalizeResult(jsonReq("POST") as any, { params: Promise.resolve({ id: resultId }) } as any);
      expect(res.status).toBe(200);
      expect((await res.json()).status).toBe("finalized");

      expect((await new SortResultRepository(db).findById(resultId))!.status).toBe("finalized");
      expect((await sessionRepo.findById(openSession.id))!.status).toBe("completed");
    });

    it("completes the curator's open (paused) session in the same finalize", async () => {
      const { db } = getTestDb();
      const { collectionId, resultId } = await seedPopulatedDraft();
      const sessionRepo = new SessionRepository(db);
      const openSession = await sessionRepo.create({ collectionId, curatorId: ownerId });
      await sessionRepo.update(openSession.id, { status: "paused" });
      expect((await sessionRepo.findById(openSession.id))!.status).toBe("paused");

      login(ownerId);
      const res = await finalizeResult(jsonReq("POST") as any, { params: Promise.resolve({ id: resultId }) } as any);
      expect(res.status).toBe(200);

      expect((await new SortResultRepository(db).findById(resultId))!.status).toBe("finalized");
      expect((await sessionRepo.findById(openSession.id))!.status).toBe("completed");
    });

    it("finalizes alone when the curator has no open session — no error, nothing else mutated", async () => {
      const { db } = getTestDb();
      const { resultId } = await seedPopulatedDraft();
      login(ownerId);

      const res = await finalizeResult(jsonReq("POST") as any, { params: Promise.resolve({ id: resultId }) } as any);
      expect(res.status).toBe(200);
      expect((await res.json()).status).toBe("finalized");
      expect((await new SortResultRepository(db).findById(resultId))!.status).toBe("finalized");
    });

    it("ATOMICITY: a session-complete failure rolls back the result finalize too", async () => {
      const { db } = getTestDb();
      const { collectionId, resultId } = await seedPopulatedDraft();
      const sessionRepo = new SessionRepository(db);
      const openSession = await sessionRepo.create({ collectionId, curatorId: ownerId });
      expect(openSession.status).toBe("active");

      login(ownerId);
      const spy = vi
        .spyOn(SessionRepository.prototype, "update")
        .mockRejectedValueOnce(new Error("simulated session-complete failure"));
      try {
        const res = await finalizeResult(jsonReq("POST") as any, { params: Promise.resolve({ id: resultId }) } as any);
        expect(res.status).toBe(500);
      } finally {
        spy.mockRestore();
      }

      expect((await new SortResultRepository(db).findById(resultId))!.status).toBe("draft");
      expect((await sessionRepo.findById(openSession.id))!.status).toBe("active");
    });
  });

  describe("GET /api/sort-results/[id]/items/[rid]", () => {
    /** The result's highest-ranked SortResultItem id. */
    async function firstResultItem(resultId: string) {
      const items = await new SortResultItemRepository(getTestDb().db).findByResult(resultId);
      return [...items].sort((a, b) => a.computedRank - b.computedRank)[0];
    }

    it("GET 200s and returns the item that belongs to the result", async () => {
      const { resultId } = await seedPopulatedDraft();
      const item = await firstResultItem(resultId);
      login(ownerId);
      const res = await getItem(jsonReq("GET") as any, { params: Promise.resolve({ id: resultId, rid: item.id }) } as any);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ id: item.id, sortResultId: resultId });
    });
  });

  describe("POST /api/sort-results/[id]/shares", () => {
    it("201s, creates a share row, and returns the token (read back)", async () => {
      const { db } = getTestDb();
      const { resultId } = await seedPopulatedDraft();
      const shareRepo = new SortResultShareRepository(db);
      expect(await shareRepo.findByResult(resultId)).toEqual([]);

      login(ownerId);
      const res = await createShare(jsonReq("POST", {}) as any, { params: Promise.resolve({ id: resultId }) } as any);
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(typeof body.shareToken).toBe("string");
      expect(body.shareToken.length).toBeGreaterThan(0);

      const after = await shareRepo.findByResult(resultId);
      expect(after).toHaveLength(1);
      expect(after[0].id).toBe(body.id);
      expect(after[0].status).toBe("active");
    });

    it("400s on invalid JSON (no share created)", async () => {
      const { db } = getTestDb();
      const { resultId } = await seedPopulatedDraft();
      login(ownerId);
      const res = await createShare(badJsonReq("POST") as any, { params: Promise.resolve({ id: resultId }) } as any);
      expect(res.status).toBe(400);
      expect(await new SortResultShareRepository(db).findByResult(resultId)).toEqual([]);
    });
  });

  describe("GET·PATCH·DELETE /api/sort-results/[id]/shares/[sid]", () => {
    /** A result with one active share belonging to it. */
    async function seedResultWithShare() {
      const { db } = getTestDb();
      const { resultId } = await seedPopulatedDraft();
      const share = await new SortResultShareRepository(db).create({
        sortResultId: resultId, shareToken: generateId("tok"),
      });
      return { resultId, shareId: share.id };
    }

    it("GET 200s and returns the share that belongs to the result", async () => {
      const { resultId, shareId } = await seedResultWithShare();
      login(ownerId);
      const res = await getShare(jsonReq("GET") as any, { params: Promise.resolve({ id: resultId, sid: shareId }) } as any);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ id: shareId, sortResultId: resultId, status: "active" });
    });

    it("PATCH 200s and persists a revoke (active before -> revoked after)", async () => {
      const { db } = getTestDb();
      const { resultId, shareId } = await seedResultWithShare();
      expect((await new SortResultShareRepository(db).findById(shareId))!.status).toBe("active");

      login(ownerId);
      const res = await patchShare(
        jsonReq("PATCH", { status: "revoked" }) as any,
        { params: Promise.resolve({ id: resultId, sid: shareId }) } as any,
      );
      expect(res.status).toBe(200);
      expect((await new SortResultShareRepository(db).findById(shareId))!.status).toBe("revoked");
    });

    it("PATCH 400s on invalid JSON (status unchanged)", async () => {
      const { db } = getTestDb();
      const { resultId, shareId } = await seedResultWithShare();
      login(ownerId);
      const res = await patchShare(badJsonReq("PATCH") as any, { params: Promise.resolve({ id: resultId, sid: shareId }) } as any);
      expect(res.status).toBe(400);
      expect((await new SortResultShareRepository(db).findById(shareId))!.status).toBe("active");
    });

    it("DELETE 200s and revokes the share (active before -> revoked after)", async () => {
      const { db } = getTestDb();
      const { resultId, shareId } = await seedResultWithShare();
      expect((await new SortResultShareRepository(db).findById(shareId))!.status).toBe("active");

      login(ownerId);
      const res = await deleteShare(jsonReq("DELETE") as any, { params: Promise.resolve({ id: resultId, sid: shareId }) } as any);
      expect(res.status).toBe(200);
      const after = await new SortResultShareRepository(db).findById(shareId);
      expect(after).not.toBeNull();
      expect(after!.status).toBe("revoked");
    });
  });

  describe("POST /api/sort-results/[id]/supersede", () => {
    /** A FINALIZED result (owner = curator) with materialized items. */
    async function seedFinalized() {
      const { db } = getTestDb();
      const { resultId, collectionId } = await seedPopulatedDraft();
      await new SortResultService(
        new SortResultRepository(db), new SortResultItemRepository(db),
        new CollectionPreferenceItemRepository(db), db,
      ).finalizeResult(resultId);
      return { resultId, collectionId };
    }

    it("401s when unauthenticated", async () => {
      const { resultId } = await seedFinalized();
      mockGetSession.mockResolvedValue(null);
      const res = await supersede(jsonReq("POST") as any, { params: Promise.resolve({ id: resultId }) } as any);
      expect(res.status).toBe(401);
    });

    it("403s a non-member and leaves the source unchanged (IDOR)", async () => {
      const { db } = getTestDb();
      const { resultId, collectionId } = await seedFinalized();
      const before = await new SortResultRepository(db).findByCollection(collectionId);
      login("intruder_user");
      const res = await supersede(jsonReq("POST") as any, { params: Promise.resolve({ id: resultId }) } as any);
      expect(res.status).toBe(403);
      expect(await new SortResultRepository(db).findByCollection(collectionId)).toHaveLength(before.length);
    });

    it("404s an absent result id", async () => {
      login(ownerId);
      const res = await supersede(jsonReq("POST") as any, { params: Promise.resolve({ id: "result_missing" }) } as any);
      expect(res.status).toBe(404);
    });

    it("409s a non-finalized (draft) result; nothing cloned", async () => {
      const { db } = getTestDb();
      const { resultId, collectionId } = await seedPopulatedDraft();
      const before = await new SortResultRepository(db).findByCollection(collectionId);
      login(ownerId);
      const res = await supersede(jsonReq("POST") as any, { params: Promise.resolve({ id: resultId }) } as any);
      expect(res.status).toBe(409);
      expect(await new SortResultRepository(db).findByCollection(collectionId)).toHaveLength(before.length);
    });

    it("201s cloning a finalized result into a NEW draft; the original is unchanged", async () => {
      const { db } = getTestDb();
      const { resultId, collectionId } = await seedFinalized();
      const resultRepo = new SortResultRepository(db);
      const itemRepo = new SortResultItemRepository(db);

      const before = await resultRepo.findByCollection(collectionId);
      expect(before).toHaveLength(1);
      const sourceItemsBefore = await itemRepo.findByResult(resultId);
      expect(sourceItemsBefore.length).toBeGreaterThan(0);

      login(ownerId);
      const res = await supersede(jsonReq("POST") as any, { params: Promise.resolve({ id: resultId }) } as any);
      expect(res.status).toBe(201);
      const revision = await res.json();
      expect(revision.id).not.toBe(resultId);
      expect(revision.status).toBe("draft");
      expect(revision.name).toBe("Draft branches (Revision)");

      const after = await resultRepo.findByCollection(collectionId);
      expect(after).toHaveLength(before.length + 1);
      const persistedRevision = await resultRepo.findById(revision.id);
      expect(persistedRevision).not.toBeNull();
      expect(persistedRevision!.status).toBe("draft");
      expect(await itemRepo.findByResult(revision.id)).toHaveLength(sourceItemsBefore.length);

      const source = await resultRepo.findById(resultId);
      expect(source!.status).toBe("finalized");
      expect(source!.finalizedAt).not.toBeNull();
      expect(await itemRepo.findByResult(resultId)).toHaveLength(sourceItemsBefore.length);
    });
  });

  describe("Finalize snapshot semantics: live-canonical, snapshot-frozen", () => {
    /**
     * Seed a collection with two "top" items (highItem orderRank 0, lowItem
     * orderRank 1) but DO NOT materialize a draft — the live preferences are the
     * source of truth the Decide surface reads. Returns the ids + a live-prefs
     * reader so cases can mutate prefs and re-read Standing.
     */
    async function seedLivePrefs() {
      const { db } = getTestDb();
      const collectionId = await seedCollection();
      const itemRepo = new ItemRepository(db);
      const highItem = await itemRepo.create({ collectionId });
      const lowItem = await itemRepo.create({ collectionId });
      const prefRepo = new CollectionPreferenceItemRepository(db);
      await prefRepo.create({
        collectionId, curatorId: ownerId, itemId: highItem.id,
        score: 0.9, confidence: 1, rankBucket: "top", comparisonCount: 0, orderRank: 0,
      });
      await prefRepo.create({
        collectionId, curatorId: ownerId, itemId: lowItem.id,
        score: 0.8, confidence: 1, rankBucket: "top", comparisonCount: 0, orderRank: 1,
      });
      return { collectionId, highItemId: highItem.id, lowItemId: lowItem.id };
    }

    it("freezes the snapshot: finalized items are UNCHANGED after later live-pref changes (insert + orderRank rewrite)", async () => {
      const { db } = getTestDb();
      const { collectionId, highItemId, lowItemId } = await seedLivePrefs();
      const itemRepo = new ItemRepository(db);
      const prefRepo = new CollectionPreferenceItemRepository(db);
      const sortItemRepo = new SortResultItemRepository(db);

      login(ownerId);
      const created = await createResult(
        jsonReq("POST", { collectionId, name: "Frozen" }) as any,
      );
      expect(created.status).toBe(201);
      const resultId = (await created.json()).id as string;
      const finalized = await finalizeResult(
        jsonReq("POST") as any, { params: Promise.resolve({ id: resultId }) } as any,
      );
      expect(finalized.status).toBe(200);

      const before = [...(await sortItemRepo.findByResult(resultId))]
        .sort((a, b) => a.computedRank - b.computedRank);
      expect(before.map((i) => i.itemId)).toEqual([highItemId, lowItemId]);

      const highPref = await prefRepo.findByItem(highItemId, ownerId);
      const lowPref = await prefRepo.findByItem(lowItemId, ownerId);
      await prefRepo.update(highPref!.id, { orderRank: 10 });
      await prefRepo.update(lowPref!.id, { orderRank: 11 });
      const inserted = await itemRepo.create({ collectionId });
      await prefRepo.create({
        collectionId, curatorId: ownerId, itemId: inserted.id,
        score: 0.99, confidence: 1, rankBucket: "top", comparisonCount: 0, orderRank: 0,
      });

      const livePrefs = await prefRepo.findByCollection(collectionId, ownerId);
      const live = buildRanking(livePrefs, new Set([highItemId, lowItemId, inserted.id]), []);
      expect(live.loved).toHaveLength(3);
      expect(live.loved[0].itemId).toBe(inserted.id);

      const after = [...(await sortItemRepo.findByResult(resultId))]
        .sort((a, b) => a.computedRank - b.computedRank);
      expect(after.map((i) => i.itemId)).toEqual([highItemId, lowItemId]);
      expect(after.map((i) => i.computedRank)).toEqual(before.map((i) => i.computedRank));
      expect(after.map((i) => i.computedBucket)).toEqual(before.map((i) => i.computedBucket));
    });

    it("preserves a manual overlay on the frozen snapshot across later live-pref changes", async () => {
      const { db } = getTestDb();
      const { collectionId, highItemId, lowItemId } = await seedLivePrefs();
      const prefRepo = new CollectionPreferenceItemRepository(db);
      const sortItemRepo = new SortResultItemRepository(db);

      login(ownerId);
      const created = await createResult(
        jsonReq("POST", { collectionId, name: "Overlay" }) as any,
      );
      const resultId = (await created.json()).id as string;

      const topRow = [...(await sortItemRepo.findByResult(resultId))]
        .sort((a, b) => a.computedRank - b.computedRank)[0];
      expect(topRow.itemId).toBe(highItemId);
      await sortItemRepo.update(topRow.id, { manualBucket: "low", manualRank: 3 });
      await finalizeResult(jsonReq("POST") as any, { params: Promise.resolve({ id: resultId }) } as any);

      const lowPref = await prefRepo.findByItem(lowItemId, ownerId);
      await prefRepo.update(lowPref!.id, { orderRank: 99 });

      const persisted = await sortItemRepo.findById(topRow.id);
      expect(persisted!.manualBucket).toBe("low");
      expect(persisted!.manualRank).toBe(3);
    });

    it("supersedes the curator's prior UNFINALIZED draft: at most one draft survives (the newest)", async () => {
      const { db } = getTestDb();
      const { collectionId, highItemId, lowItemId } = await seedLivePrefs();
      const prefRepo = new CollectionPreferenceItemRepository(db);
      const resultRepo = new SortResultRepository(db);
      const sortItemRepo = new SortResultItemRepository(db);

      login(ownerId);
      const first = await createResult(jsonReq("POST", { collectionId, name: "Draft one" }) as any);
      const firstId = (await first.json()).id as string;
      expect(
        [...(await sortItemRepo.findByResult(firstId))]
          .sort((a, b) => a.computedRank - b.computedRank)
          .map((i) => i.itemId),
      ).toEqual([highItemId, lowItemId]);
      expect(await resultRepo.findByCollection(collectionId)).toHaveLength(1);

      const highPref = await prefRepo.findByItem(highItemId, ownerId);
      const lowPref = await prefRepo.findByItem(lowItemId, ownerId);
      await prefRepo.update(highPref!.id, { orderRank: 2 });
      await prefRepo.update(lowPref!.id, { orderRank: 0 });
      const second = await createResult(jsonReq("POST", { collectionId, name: "Draft two" }) as any);
      const secondId = (await second.json()).id as string;
      expect(secondId).not.toBe(firstId);

      const remaining = await resultRepo.findByCollection(collectionId);
      expect(remaining).toHaveLength(1);
      expect(remaining[0].id).toBe(secondId);
      expect(await resultRepo.findById(firstId)).toBeNull();
      expect(await sortItemRepo.findByResult(firstId)).toEqual([]);
      expect(
        [...(await sortItemRepo.findByResult(secondId))]
          .sort((a, b) => a.computedRank - b.computedRank)
          .map((i) => i.itemId),
      ).toEqual([lowItemId, highItemId]);
    });

    it("does NOT supersede a FINALIZED result when a later draft is created (both coexist; finalized frozen)", async () => {
      const { db } = getTestDb();
      const { collectionId, highItemId, lowItemId } = await seedLivePrefs();
      const resultRepo = new SortResultRepository(db);
      const sortItemRepo = new SortResultItemRepository(db);

      login(ownerId);
      const savedRes = await createResult(jsonReq("POST", { collectionId, name: "Saved snapshot" }) as any);
      const savedId = (await savedRes.json()).id as string;
      await finalizeResult(jsonReq("POST") as any, { params: Promise.resolve({ id: savedId }) } as any);
      const savedItemsBefore = [...(await sortItemRepo.findByResult(savedId))]
        .sort((a, b) => a.computedRank - b.computedRank)
        .map((i) => i.itemId);
      expect(savedItemsBefore).toEqual([highItemId, lowItemId]);

      const draftRes = await createResult(jsonReq("POST", { collectionId, name: "Later draft" }) as any);
      const draftId = (await draftRes.json()).id as string;

      const all = await resultRepo.findByCollection(collectionId);
      expect(all).toHaveLength(2);
      const saved = await resultRepo.findById(savedId);
      expect(saved).not.toBeNull();
      expect(saved!.status).toBe("finalized");
      expect(saved!.finalizedAt).not.toBeNull();
      expect(
        [...(await sortItemRepo.findByResult(savedId))]
          .sort((a, b) => a.computedRank - b.computedRank)
          .map((i) => i.itemId),
      ).toEqual(savedItemsBefore);
      const draft = await resultRepo.findById(draftId);
      expect(draft!.status).toBe("draft");
      expect(draftId).not.toBe(savedId);
    });

    it("Finalize snapshots CURRENT Standing, not a stale earlier draft", async () => {
      const { db } = getTestDb();
      const { collectionId, highItemId, lowItemId } = await seedLivePrefs();
      const prefRepo = new CollectionPreferenceItemRepository(db);
      const sortItemRepo = new SortResultItemRepository(db);

      login(ownerId);
      const staleRes = await createResult(
        jsonReq("POST", { collectionId, name: "Stale" }) as any,
      );
      const staleId = (await staleRes.json()).id as string;
      const staleSnap = [...(await sortItemRepo.findByResult(staleId))]
        .sort((a, b) => a.computedRank - b.computedRank);
      expect(staleSnap.map((i) => i.itemId)).toEqual([highItemId, lowItemId]);

      const highPref = await prefRepo.findByItem(highItemId, ownerId);
      const lowPref = await prefRepo.findByItem(lowItemId, ownerId);
      await prefRepo.update(highPref!.id, { orderRank: 2 });
      await prefRepo.update(lowPref!.id, { orderRank: 0 });

      const freshRes = await createResult(
        jsonReq("POST", { collectionId, name: "Fresh" }) as any,
      );
      const freshId = (await freshRes.json()).id as string;
      expect(freshId).not.toBe(staleId);
      const freshSnap = [...(await sortItemRepo.findByResult(freshId))]
        .sort((a, b) => a.computedRank - b.computedRank);
      expect(freshSnap.map((i) => i.itemId)).toEqual([lowItemId, highItemId]);

      const finalized = await finalizeResult(
        jsonReq("POST") as any, { params: Promise.resolve({ id: freshId }) } as any,
      );
      expect(finalized.status).toBe(200);
      const frozen = [...(await sortItemRepo.findByResult(freshId))]
        .sort((a, b) => a.computedRank - b.computedRank);
      expect(frozen[0].itemId).toBe(lowItemId);
    });

    it("live Standing and the finalize snapshot share ONE derivation (same most-loved item)", async () => {
      const { db } = getTestDb();
      const { collectionId, highItemId, lowItemId } = await seedLivePrefs();
      const prefRepo = new CollectionPreferenceItemRepository(db);
      const sortItemRepo = new SortResultItemRepository(db);

      const livePrefs = await prefRepo.findByCollection(collectionId, ownerId);
      const standingMostLoved = buildRanking(livePrefs, new Set([highItemId, lowItemId]), []).loved[0].itemId;

      login(ownerId);
      const created = await createResult(
        jsonReq("POST", { collectionId, name: "Shared" }) as any,
      );
      const resultId = (await created.json()).id as string;
      const snapRows = (await sortItemRepo.findByResult(resultId)).map((r) => ({
        itemId: r.itemId, computedRank: r.computedRank,
        computedBucket: r.computedBucket, manualBucket: r.manualBucket,
      }));
      const { loved } = partitionRanked(snapRows);
      const snapshotMostLoved = [...loved]
        .sort((a, b) => a.computedRank - b.computedRank)[0].itemId;

      expect(snapshotMostLoved).toBe(standingMostLoved);
      expect(standingMostLoved).toBe(highItemId);
    });
  });
});
