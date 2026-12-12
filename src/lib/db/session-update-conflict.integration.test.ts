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

import { PATCH as patchSessionRoute } from "@/app/api/sessions/[id]/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

/** Build a JSON PATCH request the handler reads. */
function patchReq(body: unknown): Request {
  return new Request("http://localhost/api/sessions/x", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describeDb("PATCH /api/sessions/[id] slot collision -> 409 (whole-branch review — third writer)", () => {
  let ownerId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    ownerId = await seedBaseline();
  });

  afterAll(async () => {
    await closeDb();
  });

  it("409s (NOT 500) re-activating a completed session whose slot a NEWER one now holds — A stays completed, B unchanged", async () => {
    const { db } = getTestDb();
    const repo = new SessionRepository(db);
    const collectionId = await seedBareCollection(ownerId);
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const a = await repo.create({ collectionId, curatorId: ownerId });
    await repo.update(a.id, { status: "completed" });
    const b = await repo.create({ collectionId, curatorId: ownerId });

    const res = await patchSessionRoute(patchReq({ status: "active" }) as any, {
      params: Promise.resolve({ id: a.id }),
    } as any);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/already have a sort in progress/i);

    const aAfter = await repo.findByIdIncludingDeleted(a.id);
    expect(aAfter).not.toBeNull();
    expect(aAfter!.status).toBe("completed");
    expect(await repo.findInProgress(collectionId, ownerId)).toMatchObject({ id: b.id });
  });

  it("409s re-activating a completed session to PAUSED while a newer in-progress one holds the slot", async () => {
    const { db } = getTestDb();
    const repo = new SessionRepository(db);
    const collectionId = await seedBareCollection(ownerId);
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const a = await repo.create({ collectionId, curatorId: ownerId });
    await repo.update(a.id, { status: "completed" });
    await repo.create({ collectionId, curatorId: ownerId });

    const res = await patchSessionRoute(patchReq({ status: "paused" }) as any, {
      params: Promise.resolve({ id: a.id }),
    } as any);
    expect(res.status).toBe(409);
  });

  it("200s a status PATCH when the slot is free (no collision -> no false 409)", async () => {
    const { db } = getTestDb();
    const repo = new SessionRepository(db);
    const collectionId = await seedBareCollection(ownerId);
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const a = await repo.create({ collectionId, curatorId: ownerId });
    const res = await patchSessionRoute(patchReq({ status: "paused" }) as any, {
      params: Promise.resolve({ id: a.id }),
    } as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("paused");
  });
});
