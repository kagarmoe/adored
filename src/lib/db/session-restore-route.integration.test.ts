// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline, seedBareCollection, seedUserRow } from "../../../e2e/fixtures/seed";
import { MembershipRepository } from "@/server/repositories/implementations/MembershipRepository";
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

/** Add a distinct curator-role member to a collection; returns their user id. */
async function addMember(collectionId: string): Promise<string> {
  const { db } = getTestDb();
  const memberId = await seedUserRow("member");
  await new MembershipRepository(db).create({
    collectionId,
    userId: memberId,
    role: "curator",
  });
  return memberId;
}

describeDb("POST /api/sessions/[id]/restore (route -> repo -> DB) — purses-t9l IDOR", () => {
  let ownerId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    ownerId = await seedBaseline();
  });

  afterAll(async () => {
    await closeDb();
  });

  /** Seed a bare collection + a session whose curator is `curatorId`. */
  async function seedSession(curatorId: string) {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const session = await new SessionRepository(db).create({ collectionId, curatorId });
    return { collectionId, sessionId: session.id };
  }

  /** Soft-delete a session via the repo and assert it is gone from the active view. */
  async function softDelete(sessionId: string) {
    const { db } = getTestDb();
    await new SessionRepository(db).softDelete(sessionId);
    expect(await new SessionRepository(db).findById(sessionId)).toBeNull();
  }

  it("200s for the curator and re-activates the session (deletedAt cleared, findById finds it)", async () => {
    const { db } = getTestDb();
    const { sessionId } = await seedSession(ownerId);
    await softDelete(sessionId);
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await restoreSessionRoute(jsonReq("POST") as any, {
      params: Promise.resolve({ id: sessionId }),
    } as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe(sessionId);
    expect(body.deletedAt ?? null).toBeNull();

    const restored = await new SessionRepository(db).findById(sessionId);
    expect(restored).not.toBeNull();
    expect(restored!.deletedAt ?? null).toBeNull();
  });

  it("403s a co-member curator (NOT the session's curator) — and the session STAYS set aside", async () => {
    const { db } = getTestDb();
    const { collectionId, sessionId } = await seedSession(ownerId);
    await softDelete(sessionId);
    const memberId = await addMember(collectionId);
    mockGetSession.mockResolvedValue({ user: { id: memberId } });

    const res = await restoreSessionRoute(jsonReq("POST") as any, {
      params: Promise.resolve({ id: sessionId }),
    } as any);
    expect(res.status).toBe(403);

    expect(await new SessionRepository(db).findById(sessionId)).toBeNull();
    expect(await new SessionRepository(db).findByIdIncludingDeleted(sessionId)).not.toBeNull();
  });

  it("denies a non-member (collection gate) — and does NOT restore", async () => {
    const { db } = getTestDb();
    const { sessionId } = await seedSession(ownerId);
    await softDelete(sessionId);
    const strangerId = await seedUserRow("stranger");
    mockGetSession.mockResolvedValue({ user: { id: strangerId } });

    const res = await restoreSessionRoute(jsonReq("POST") as any, {
      params: Promise.resolve({ id: sessionId }),
    } as any);
    expect([403, 404]).toContain(res.status);

    expect(await new SessionRepository(db).findById(sessionId)).toBeNull();
    expect(await new SessionRepository(db).findByIdIncludingDeleted(sessionId)).not.toBeNull();
  });

  it("404s an absent session id", async () => {
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    const res = await restoreSessionRoute(jsonReq("POST") as any, {
      params: Promise.resolve({ id: "sess-absent" }),
    } as any);
    expect(res.status).toBe(404);
  });

  it("401s an unauthenticated caller — and does NOT restore", async () => {
    const { db } = getTestDb();
    const { sessionId } = await seedSession(ownerId);
    await softDelete(sessionId);
    mockGetSession.mockResolvedValue(null);

    const res = await restoreSessionRoute(jsonReq("POST") as any, {
      params: Promise.resolve({ id: sessionId }),
    } as any);
    expect(res.status).toBe(401);

    expect(await new SessionRepository(db).findById(sessionId)).toBeNull();
    expect(await new SessionRepository(db).findByIdIncludingDeleted(sessionId)).not.toBeNull();
  });
});
