// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline, seedBareCollection, seedUserRow } from "../../../e2e/fixtures/seed";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";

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

import { GET as listItems, POST as createItem } from "@/app/api/collections/[id]/items/route";
import {
  GET as getItem,
  PATCH as patchItem,
  DELETE as deleteItem,
} from "@/app/api/items/[id]/route";
import { PATCH as patchCollectionItem } from "@/app/api/collections/[id]/items/[itemId]/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

/** Build a JSON request the handlers read via req.json(). Body omitted => no body. */
function jsonReq(method: string, body?: unknown): Request {
  return new Request("http://localhost/api/x", {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describeDb("item routes (route -> ItemController -> repo -> DB)", () => {
  let ownerId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    ownerId = await seedBaseline();
  });

  afterAll(async () => {
    await closeDb();
  });

  describe("GET /api/collections/[id]/items", () => {
    it("401s an unauthenticated caller", async () => {
      const collectionId = await seedBareCollection(ownerId);
      mockGetSession.mockResolvedValue(null);
      const res = await listItems(jsonReq("GET") as any, { params: Promise.resolve({ id: collectionId }) } as any);
      expect(res.status).toBe(401);
    });

    it("404s an absent collection id", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const res = await listItems(jsonReq("GET") as any, { params: Promise.resolve({ id: "col-absent" }) } as any);
      expect(res.status).toBe(404);
    });

    it("200s for the owner and lists the collection's real items in order", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const repo = new ItemRepository(db);
      expect(await repo.findByCollection(collectionId)).toHaveLength(0);
      const a = await repo.create({ collectionId, name: "Item A" });
      const b = await repo.create({ collectionId, name: "Item B" });

      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const res = await listItems(jsonReq("GET") as any, { params: Promise.resolve({ id: collectionId }) } as any);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveLength(2);
      expect(body.map((i: { id: string }) => i.id).sort()).toEqual([a.id, b.id].sort());
    });
  });

  describe("POST /api/collections/[id]/items", () => {
    it("401s an unauthenticated caller — and creates no item", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      mockGetSession.mockResolvedValue(null);
      const res = await createItem(jsonReq("POST", { name: "x" }) as any, {
        params: Promise.resolve({ id: collectionId }),
      } as any);
      expect(res.status).toBe(401);
      expect(await new ItemRepository(db).findByCollection(collectionId)).toHaveLength(0);
    });

    it("403s a non-member — and creates no item", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const strangerId = await seedUserRow("stranger");
      mockGetSession.mockResolvedValue({ user: { id: strangerId } });
      const res = await createItem(jsonReq("POST", { name: "x" }) as any, {
        params: Promise.resolve({ id: collectionId }),
      } as any);
      expect(res.status).toBe(403);
      expect(await new ItemRepository(db).findByCollection(collectionId)).toHaveLength(0);
    });

    it("404s an absent collection id", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const res = await createItem(jsonReq("POST", { name: "x" }) as any, {
        params: Promise.resolve({ id: "col-absent" }),
      } as any);
      expect(res.status).toBe(404);
    });

    it("400s an invalid body (missing required name) — and creates no item", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      expect(await new ItemRepository(db).findByCollection(collectionId)).toHaveLength(0);

      const res = await createItem(jsonReq("POST", { brand: "no name here" }) as any, {
        params: Promise.resolve({ id: collectionId }),
      } as any);
      expect(res.status).toBe(400);

      expect(await new ItemRepository(db).findByCollection(collectionId)).toHaveLength(0);
    });

    it("201s for the owner and persists a real item (read back via repo)", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      expect(await new ItemRepository(db).findByCollection(collectionId)).toHaveLength(0);

      const res = await createItem(
        jsonReq("POST", { name: "Cherished Tote", brand: "Coach", color: "tan" }) as any,
        { params: Promise.resolve({ id: collectionId }) } as any,
      );
      expect(res.status).toBe(201);
      const body = await res.json();

      const persisted = await new ItemRepository(db).findById(body.id);
      expect(persisted).not.toBeNull();
      expect(persisted!.collectionId).toBe(collectionId);
      expect(persisted!.name).toBe("Cherished Tote");
      expect(persisted!.brand).toBe("Coach");
      expect(persisted!.color).toBe("tan");
    });
  });

  describe("GET /api/items/[id]", () => {
    it("401s an unauthenticated caller", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const item = await new ItemRepository(db).create({ collectionId, name: "Bag" });
      mockGetSession.mockResolvedValue(null);
      const res = await getItem(jsonReq("GET") as any, { params: Promise.resolve({ id: item.id }) } as any);
      expect(res.status).toBe(401);
    });

    it("404s (NOT 500) for an absent item id", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const res = await getItem(jsonReq("GET") as any, { params: Promise.resolve({ id: "item-absent" }) } as any);
      expect(res.status).toBe(404);
    });

    it("200s and returns a present item", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const item = await new ItemRepository(db).create({ collectionId, name: "Bag" });
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const res = await getItem(jsonReq("GET") as any, { params: Promise.resolve({ id: item.id }) } as any);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ id: item.id, name: "Bag" });
    });

    it("403s a stranger reading an item in a collection they cannot access", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const item = await new ItemRepository(db).create({ collectionId, name: "Owner's Bag" });
      const strangerId = await seedUserRow("stranger");
      mockGetSession.mockResolvedValue({ user: { id: strangerId } });

      const res = await getItem(jsonReq("GET") as any, { params: Promise.resolve({ id: item.id }) } as any);
      expect(res.status).toBe(403);
      expect(await new ItemRepository(db).findById(item.id)).not.toBeNull();
    });
  });

  describe("PATCH /api/items/[id]", () => {
    it("401s an unauthenticated caller — and does NOT mutate", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const item = await new ItemRepository(db).create({ collectionId, name: "Original" });
      mockGetSession.mockResolvedValue(null);

      const res = await patchItem(jsonReq("PATCH", { name: "Hacked" }) as any, {
        params: Promise.resolve({ id: item.id }),
      } as any);
      expect(res.status).toBe(401);
      expect((await new ItemRepository(db).findById(item.id))!.name).toBe("Original");
    });

    it("200s for an authenticated caller and persists the mutation", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const item = await new ItemRepository(db).create({ collectionId, name: "Original" });
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });

      expect((await new ItemRepository(db).findById(item.id))!.name).toBe("Original");

      const res = await patchItem(jsonReq("PATCH", { name: "Renamed", brand: "Gucci" }) as any, {
        params: Promise.resolve({ id: item.id }),
      } as any);
      expect(res.status).toBe(200);

      const after = await new ItemRepository(db).findById(item.id);
      expect(after!.name).toBe("Renamed");
      expect(after!.brand).toBe("Gucci");
    });

    it("403s a stranger patching an item they cannot access — and does NOT mutate", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const item = await new ItemRepository(db).create({ collectionId, name: "Owner's" });
      const strangerId = await seedUserRow("stranger");
      mockGetSession.mockResolvedValue({ user: { id: strangerId } });

      const res = await patchItem(jsonReq("PATCH", { name: "StrangerEdited" }) as any, {
        params: Promise.resolve({ id: item.id }),
      } as any);
      expect(res.status).toBe(403);
      expect((await new ItemRepository(db).findById(item.id))!.name).toBe("Owner's");
    });

    it("200s and persists an optional story (kept after the choice, Epic 2)", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const item = await new ItemRepository(db).create({ collectionId, name: "Tote" });
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      expect((await new ItemRepository(db).findById(item.id))!.story).toBeNull();

      const story = "To my niece, who always borrowed it.";
      const res = await patchItem(jsonReq("PATCH", { story }) as any, {
        params: Promise.resolve({ id: item.id }),
      } as any);
      expect(res.status).toBe(200);

      const after = await new ItemRepository(db).findById(item.id);
      expect(after!.story).toBe(story);
    });

    it("400s a story over the 2000-char cap via errorResponse — and does NOT mutate (Epic 2)", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const item = await new ItemRepository(db).create({ collectionId, name: "Tote" });
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      expect((await new ItemRepository(db).findById(item.id))!.story).toBeNull();

      const res = await patchItem(jsonReq("PATCH", { story: "x".repeat(2001) }) as any, {
        params: Promise.resolve({ id: item.id }),
      } as any);
      expect(res.status).toBe(400);
      expect((await new ItemRepository(db).findById(item.id))!.story).toBeNull();
    });

    it("400s an invalid body (empty name) via errorResponse — and does NOT mutate (purses-pv9)", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const item = await new ItemRepository(db).create({ collectionId, name: "Original" });
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      expect((await new ItemRepository(db).findById(item.id))!.name).toBe("Original");

      const res = await patchItem(jsonReq("PATCH", { name: "" }) as any, {
        params: Promise.resolve({ id: item.id }),
      } as any);
      expect(res.status).toBe(400);
      expect((await new ItemRepository(db).findById(item.id))!.name).toBe("Original");
    });
  });

  describe("PATCH /api/collections/[id]/items/[itemId] (item panel save)", () => {
    it("persists size, weight, unit and a cleared brand through the real route and DB", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const item = await new ItemRepository(db).create({ collectionId, name: "Tote", brand: "Coach" });
      expect((await new ItemRepository(db).findById(item.id))!.brand).toBe("Coach");
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const res = await patchCollectionItem(
        jsonReq("PATCH", { height: 30, weight: 1.2, unit: "metric", brand: null }) as any,
        { params: Promise.resolve({ id: collectionId, itemId: item.id }) } as any,
      );
      expect(res.status).toBe(200);
      const after = await new ItemRepository(db).findById(item.id);
      expect(after).toMatchObject({ height: "30", weight: "1.2", unit: "metric", brand: null, name: "Tote" });
    });
  });

  describe("DELETE /api/items/[id]", () => {
    it("401s an unauthenticated caller — and does NOT delete", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const item = await new ItemRepository(db).create({ collectionId, name: "Keep" });
      mockGetSession.mockResolvedValue(null);

      const res = await deleteItem(jsonReq("DELETE") as any, { params: Promise.resolve({ id: item.id }) } as any);
      expect(res.status).toBe(401);
      expect(await new ItemRepository(db).findById(item.id)).not.toBeNull();
    });

    it("200s for an authenticated caller and soft-deletes it (present before, gone after)", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const item = await new ItemRepository(db).create({ collectionId, name: "ToDelete" });
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });

      expect(await new ItemRepository(db).findById(item.id)).not.toBeNull();

      const res = await deleteItem(jsonReq("DELETE") as any, { params: Promise.resolve({ id: item.id }) } as any);
      expect(res.status).toBe(200);

      expect(await new ItemRepository(db).findById(item.id)).toBeNull();
    });

    it("403s a stranger deleting an item they cannot access — and does NOT delete", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const item = await new ItemRepository(db).create({ collectionId, name: "Owner's" });
      const strangerId = await seedUserRow("stranger");
      mockGetSession.mockResolvedValue({ user: { id: strangerId } });

      expect(await new ItemRepository(db).findById(item.id)).not.toBeNull();

      const res = await deleteItem(jsonReq("DELETE") as any, { params: Promise.resolve({ id: item.id }) } as any);
      expect(res.status).toBe(403);
      expect(await new ItemRepository(db).findById(item.id)).not.toBeNull();
    });
  });
});
