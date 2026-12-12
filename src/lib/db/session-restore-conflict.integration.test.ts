// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline, seedBareCollection } from "../../../e2e/fixtures/seed";
import { SessionRepository } from "@/server/repositories/implementations/SessionRepository";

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

import { POST as restoreSessionRoute } from "@/app/api/sessions/[id]/restore/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

/** Build a JSON request the handler reads (restore reads no body, but mirror shape). */
function jsonReq(method: string): Request {
  return new Request("http://localhost/api/sessions/x/restore", {
    method,
    headers: { "content-type": "application/json" },
  });
}

describeDb("POST /api/sessions/[id]/restore slot collision -> 409 (4bhh restore-aware)", () => {
  let ownerId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    ownerId = await seedBaseline();
  });

  afterAll(async () => {
    await closeDb();
  });

  it("409s (NOT 500) restoring a set-aside session whose slot a NEWER one now holds — A stays set aside, B unchanged", async () => {
    const { db } = getTestDb();
    const repo = new SessionRepository(db);
    const collectionId = await seedBareCollection(ownerId);
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const a = await repo.create({ collectionId, curatorId: ownerId });
    await repo.softDelete(a.id);
    const b = await repo.create({ collectionId, curatorId: ownerId });

    const res = await restoreSessionRoute(jsonReq("POST") as any, {
      params: Promise.resolve({ id: a.id }),
    } as any);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/already have a sort in progress/i);

    const aAfter = await repo.findByIdIncludingDeleted(a.id);
    expect(aAfter).not.toBeNull();
    expect(aAfter!.deletedAt ?? null).not.toBeNull();
    const live = await repo.findByCollection(collectionId);
    expect(live).toHaveLength(1);
    expect(live[0]!.id).toBe(b.id);
    expect(await repo.findInProgress(collectionId, ownerId)).toMatchObject({ id: b.id });
  });

  it("200s restoring a set-aside session when the slot is free", async () => {
    const { db } = getTestDb();
    const repo = new SessionRepository(db);
    const collectionId = await seedBareCollection(ownerId);
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const a = await repo.create({ collectionId, curatorId: ownerId });
    await repo.softDelete(a.id);
    expect(await repo.findById(a.id)).toBeNull();

    const res = await restoreSessionRoute(jsonReq("POST") as any, {
      params: Promise.resolve({ id: a.id }),
    } as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe(a.id);
    expect(body.deletedAt ?? null).toBeNull();

    const restored = await repo.findById(a.id);
    expect(restored).not.toBeNull();
    expect(restored!.deletedAt ?? null).toBeNull();
    expect(restored!.status).toBe("active");
  });

  it("findInProgress returns a PAUSED session and null when only terminal/deleted rows exist", async () => {
    const { db } = getTestDb();
    const repo = new SessionRepository(db);
    const collectionId = await seedBareCollection(ownerId);

    const paused = await repo.create({ collectionId, curatorId: ownerId });
    await repo.update(paused.id, { status: "paused" });
    expect(await repo.findActive(collectionId, ownerId)).toBeNull();
    expect(await repo.findInProgress(collectionId, ownerId)).toMatchObject({
      id: paused.id,
      status: "paused",
    });

    await repo.update(paused.id, { status: "completed" });
    const setAside = await repo.create({ collectionId, curatorId: ownerId });
    await repo.softDelete(setAside.id);
    expect(await repo.findInProgress(collectionId, ownerId)).toBeNull();
  });
});
