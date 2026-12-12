// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline, seedFullCollection, seedUserRow } from "../../../e2e/fixtures/seed";
import { mockAuth } from "../../../e2e/fixtures/mock-auth";
import { SessionRepository } from "@/server/repositories/implementations/SessionRepository";
import { DecisionEventRepository } from "@/server/repositories/implementations/DecisionEventRepository";
import { CollectionPreferenceItemRepository } from "@/server/repositories/implementations/CollectionPreferenceItemRepository";

const { mockGetSession } = vi.hoisted(() => ({ mockGetSession: vi.fn() }));

vi.mock("@/lib/auth", () => mockAuth(mockGetSession));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

import { GET as getItems } from "@/app/api/collections/[id]/preferences/items/route";
import { POST as recalculate } from "@/app/api/collections/[id]/preferences/recalculate/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;


function makeGetReq(collectionId: string) {
  return new Request(`http://localhost/api/collections/${collectionId}/preferences/items`);
}

function makePostReq(collectionId: string) {
  return new Request(
    `http://localhost/api/collections/${collectionId}/preferences/recalculate`,
    { method: "POST" },
  );
}

describeDb(
  "GET /api/collections/[id]/preferences/items + POST /api/collections/[id]/preferences/recalculate (route -> DB)",
  () => {
    let ownerId: string;

    beforeEach(async () => {
      await resetDb();
      vi.clearAllMocks();
      ownerId = await seedBaseline();
    });

    afterAll(async () => {
      await closeDb();
    });


    describe("GET preferences/items", () => {
      it("(1) 401 when unauthenticated", async () => {
        mockGetSession.mockResolvedValue(null);
        const seed = await seedFullCollection(ownerId);

        const res = await getItems(makeGetReq(seed.collectionId) as any, {
          params: Promise.resolve({ id: seed.collectionId }),
        });
        expect(res.status).toBe(401);
      });

      it("(2) returns the caller's preference rows for a collection they are a member of", async () => {
        const seed = await seedFullCollection(ownerId);
        mockGetSession.mockResolvedValue({ user: { id: seed.memberId } });

        const res = await getItems(makeGetReq(seed.collectionId) as any, {
          params: Promise.resolve({ id: seed.collectionId }),
        });
        expect(res.status).toBe(200);

        const body = await res.json();
        expect(Array.isArray(body)).toBe(true);
        expect(body).toHaveLength(1);
        expect(body[0]).toMatchObject({
          collectionId: seed.collectionId,
          curatorId: seed.memberId,
          itemId: seed.itemBId,
          rankBucket: "medium",
        });
        expect(typeof body[0].score).toBe("number");
        expect(typeof body[0].confidence).toBe("number");
      });

      it("(3) returns empty array when the caller has no preferences yet (owner has none seeded)", async () => {
        const seed = await seedFullCollection(ownerId);
        mockGetSession.mockResolvedValue({ user: { id: ownerId } });

        const res = await getItems(makeGetReq(seed.collectionId) as any, {
          params: Promise.resolve({ id: seed.collectionId }),
        });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(Array.isArray(body)).toBe(true);
        expect(body).toHaveLength(0);
      });

      it("(4) 404s an absent collection id (resolve-then-authorize)", async () => {
        mockGetSession.mockResolvedValue({ user: { id: ownerId } });

        const res = await getItems(makeGetReq("col-absent-xyz") as any, {
          params: Promise.resolve({ id: "col-absent-xyz" }),
        });
        expect(res.status).toBe(404);
      });

    });


    describe("POST preferences/recalculate", () => {
      it("(6) 401 when unauthenticated", async () => {
        mockGetSession.mockResolvedValue(null);
        const seed = await seedFullCollection(ownerId);

        const res = await recalculate(makePostReq(seed.collectionId) as any, {
          params: Promise.resolve({ id: seed.collectionId }),
        });
        expect(res.status).toBe(401);
      });

      it("(7) recalculate CREATES preference rows from real decision events and writes them to the DB", async () => {
        const seed = await seedFullCollection(ownerId);
        mockGetSession.mockResolvedValue({ user: { id: ownerId } });

        const { db } = getTestDb();
        const prefRepo = new CollectionPreferenceItemRepository(db);
        const before = await prefRepo.findByCollection(seed.collectionId, ownerId);
        expect(before).toHaveLength(0);

        const res = await recalculate(makePostReq(seed.collectionId) as any, {
          params: Promise.resolve({ id: seed.collectionId }),
        });
        expect(res.status).toBe(200);

        const body = await res.json();
        expect(body).toMatchObject({ message: "Preferences recalculated" });
        expect(Array.isArray(body.preferences)).toBe(true);
        expect(body.preferences).toHaveLength(1);
        expect(body.preferences[0]).toMatchObject({
          collectionId: seed.collectionId,
          curatorId: ownerId,
          itemId: seed.itemAId,
          rankBucket: "top",
        });
        expect(body.preferences[0].score).toBeCloseTo(0.875, 3);

        const after = await prefRepo.findByCollection(seed.collectionId, ownerId);
        expect(after).toHaveLength(1);
        expect(after[0]).toMatchObject({
          collectionId: seed.collectionId,
          curatorId: ownerId,
          itemId: seed.itemAId,
          rankBucket: "top",
        });
        expect(after[0].score).toBeCloseTo(0.875, 3);
      });

      it("(8) recalculate UPDATES existing preference rows when called again after new decisions", async () => {
        const seed = await seedFullCollection(ownerId);
        const { db } = getTestDb();

        await new DecisionEventRepository(db).create({
          sessionId: seed.sessionId,
          type: "triage",
          decision: { itemId: seed.itemBId, result: "low" },
        });

        mockGetSession.mockResolvedValue({ user: { id: ownerId } });

        const res = await recalculate(makePostReq(seed.collectionId) as any, {
          params: Promise.resolve({ id: seed.collectionId }),
        });
        expect(res.status).toBe(200);

        const prefRepo = new CollectionPreferenceItemRepository(db);
        const after = await prefRepo.findByCollection(seed.collectionId, ownerId);
        expect(after).toHaveLength(2);

        const prefA = after.find((p) => p.itemId === seed.itemAId);
        const prefB = after.find((p) => p.itemId === seed.itemBId);
        expect(prefA).toBeDefined();
        expect(prefB).toBeDefined();
        expect(prefA!.rankBucket).toBe("top");
        expect(prefA!.score).toBeCloseTo(0.875, 3);
        expect(prefB!.rankBucket).toBe("low");
        expect(prefB!.score).toBeCloseTo(0.125, 3);

        const res2 = await recalculate(makePostReq(seed.collectionId) as any, {
          params: Promise.resolve({ id: seed.collectionId }),
        });
        expect(res2.status).toBe(200);
        const after2 = await prefRepo.findByCollection(seed.collectionId, ownerId);
        expect(after2).toHaveLength(2);
        const prefA2 = after2.find((p) => p.itemId === seed.itemAId);
        expect(prefA2!.rankBucket).toBe("top");
      });

      it("(9) recalculate with no decision events leaves pre-existing preference rows untouched", async () => {
        const seed = await seedFullCollection(ownerId);
        mockGetSession.mockResolvedValue({ user: { id: seed.memberId } });

        const { db } = getTestDb();
        const prefRepo = new CollectionPreferenceItemRepository(db);

        const res = await recalculate(makePostReq(seed.collectionId) as any, {
          params: Promise.resolve({ id: seed.collectionId }),
        });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.preferences).toHaveLength(1);
        expect(body.preferences[0]).toMatchObject({
          curatorId: seed.memberId,
          itemId: seed.itemBId,
          rankBucket: "medium",
        });

        const after = await prefRepo.findByCollection(seed.collectionId, seed.memberId);
        expect(after).toHaveLength(1);
        expect(after[0].rankBucket).toBe("medium");
      });

      it("(10) recalculate 404s an absent collection (resolve-then-authorize)", async () => {
        mockGetSession.mockResolvedValue({ user: { id: ownerId } });

        const res = await recalculate(makePostReq("col-absent-xyz") as any, {
          params: Promise.resolve({ id: "col-absent-xyz" }),
        });
        expect(res.status).toBe(404);
      });

      it("(10b) recalculate 403s a stranger (not a member) — and writes no rows", async () => {
        const seed = await seedFullCollection(ownerId);
        const strangerId = await seedUserRow("stranger-recalc");
        mockGetSession.mockResolvedValue({ user: { id: strangerId } });
        const { db } = getTestDb();
        const prefRepo = new CollectionPreferenceItemRepository(db);

        const res = await recalculate(makePostReq(seed.collectionId) as any, {
          params: Promise.resolve({ id: seed.collectionId }),
        });
        expect(res.status).toBe(403);

        const after = await prefRepo.findByCollection(seed.collectionId, strangerId);
        expect(after).toHaveLength(0);
      });

      it("(11) member adds their own session+decisions and recalculate scopes to their curator id", async () => {
        const seed = await seedFullCollection(ownerId);
        const { db } = getTestDb();

        const memberSession = await new SessionRepository(db).create({
          collectionId: seed.collectionId,
          curatorId: seed.memberId,
        });
        await new DecisionEventRepository(db).create({
          sessionId: memberSession.id,
          type: "triage",
          decision: { itemId: seed.itemAId, result: "high" },
        });

        mockGetSession.mockResolvedValue({ user: { id: seed.memberId } });

        const res = await recalculate(makePostReq(seed.collectionId) as any, {
          params: Promise.resolve({ id: seed.collectionId }),
        });
        expect(res.status).toBe(200);
        const body = await res.json();

        expect(body.preferences).toHaveLength(2);
        expect(body.preferences.every((p: { curatorId: string }) => p.curatorId === seed.memberId)).toBe(true);

        const newPref = body.preferences.find((p: { itemId: string }) => p.itemId === seed.itemAId);
        expect(newPref).toBeDefined();
        expect(newPref.rankBucket).toBe("high");

        const existingPref = body.preferences.find((p: { itemId: string }) => p.itemId === seed.itemBId);
        expect(existingPref).toBeDefined();
        expect(existingPref.rankBucket).toBe("medium");

        const prefRepo = new CollectionPreferenceItemRepository(db);
        const ownerPrefs = await prefRepo.findByCollection(seed.collectionId, ownerId);
        expect(ownerPrefs).toHaveLength(0);
      });
    });
  },
);
