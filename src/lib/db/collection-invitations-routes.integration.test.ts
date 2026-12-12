// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline, seedBareCollection, seedUserRow } from "../../../e2e/fixtures/seed";
import { generateId } from "@/lib/id";
import { InvitationRepository } from "@/server/repositories/implementations/InvitationRepository";
import { MembershipRepository } from "@/server/repositories/implementations/MembershipRepository";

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

import { GET, POST } from "@/app/api/collections/[id]/invitations/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

/** Build a JSON request the handlers read via req.json(). Body omitted => no body. */
function jsonReq(method: string, body?: unknown): Request {
  return new Request("http://localhost/api/collections/x/invitations", {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Add a curator member to a collection. */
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

/** Seed an invitation directly via the repo (bypasses the route). Returns its id + token. */
async function seedInvitation(
  collectionId: string,
  email = "invitee@adored.test",
): Promise<{ id: string; token: string }> {
  const { db } = getTestDb();
  const token = generateId("tok");
  const inv = await new InvitationRepository(db).create({
    collectionId,
    email,
    token,
  });
  return { id: inv.id, token };
}

describeDb("collection invitations routes (route -> repo -> DB)", () => {
  let ownerId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    ownerId = await seedBaseline();
  });

  afterAll(async () => {
    await closeDb();
  });

  describe("GET", () => {
    it("401s an unauthenticated caller", async () => {
      const collectionId = await seedBareCollection(ownerId);
      await seedInvitation(collectionId);
      mockGetSession.mockResolvedValue(null);

      const res = await GET(jsonReq("GET") as any, { params: Promise.resolve({ id: collectionId }) } as any);
      expect(res.status).toBe(401);
    });

    it("404s an absent collection id", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const res = await GET(jsonReq("GET") as any, { params: Promise.resolve({ id: "col-absent" }) } as any);
      expect(res.status).toBe(404);
    });

    it("403s a non-member — and does not leak the collection's invitations", async () => {
      const collectionId = await seedBareCollection(ownerId);
      await seedInvitation(collectionId);
      const strangerId = await seedUserRow("stranger");
      mockGetSession.mockResolvedValue({ user: { id: strangerId } });

      const res = await GET(jsonReq("GET") as any, { params: Promise.resolve({ id: collectionId }) } as any);
      expect(res.status).toBe(403);
    });

    it("200s for the owner and lists ONLY this collection's invitations (scoping)", async () => {
      const collectionId = await seedBareCollection(ownerId);
      const otherCollectionId = await seedBareCollection(ownerId);
      const { id: mineId } = await seedInvitation(collectionId, "mine@adored.test");
      await seedInvitation(otherCollectionId, "other@adored.test");
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });

      const res = await GET(jsonReq("GET") as any, { params: Promise.resolve({ id: collectionId }) } as any);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveLength(1);
      expect(body[0].id).toBe(mineId);
      expect(body[0].collectionId).toBe(collectionId);
      expect(body[0].email).toBe("mine@adored.test");
    });

    it("403s a curator member (non-owner) reading invitations (invitations:read = owner)", async () => {
      const collectionId = await seedBareCollection(ownerId);
      await seedInvitation(collectionId);
      const memberId = await addMember(collectionId);
      mockGetSession.mockResolvedValue({ user: { id: memberId } });

      const res = await GET(jsonReq("GET") as any, { params: Promise.resolve({ id: collectionId }) } as any);
      expect(res.status).toBe(403);
    });
  });

  describe("POST", () => {
    it("401s an unauthenticated caller — and creates no invitation", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      mockGetSession.mockResolvedValue(null);

      const res = await POST(jsonReq("POST", { email: "x@adored.test" }) as any, {
        params: Promise.resolve({ id: collectionId }),
      } as any);
      expect(res.status).toBe(401);
      expect(await new InvitationRepository(db).findByCollection(collectionId)).toHaveLength(0);
    });

    it("404s an absent collection id — and creates no invitation", async () => {
      const { db } = getTestDb();
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const res = await POST(jsonReq("POST", { email: "x@adored.test" }) as any, {
        params: Promise.resolve({ id: "col-absent" }),
      } as any);
      expect(res.status).toBe(404);
      expect(await new InvitationRepository(db).findByCollection("col-absent")).toHaveLength(0);
    });

    it("403s a non-member — and creates no invitation", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const strangerId = await seedUserRow("stranger");
      mockGetSession.mockResolvedValue({ user: { id: strangerId } });

      const res = await POST(jsonReq("POST", { email: "x@adored.test" }) as any, {
        params: Promise.resolve({ id: collectionId }),
      } as any);
      expect(res.status).toBe(403);
      expect(await new InvitationRepository(db).findByCollection(collectionId)).toHaveLength(0);
    });

    it("400s on an unparseable JSON body — and creates no invitation", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });

      const req = new Request("http://localhost/api/collections/x/invitations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "not-json{{{",
      });
      const res = await POST(req as any, { params: Promise.resolve({ id: collectionId }) } as any);
      expect(res.status).toBe(400);
      const errBody = await res.json();
      expect(errBody.error).toMatch(/invalid json/i);
      expect(await new InvitationRepository(db).findByCollection(collectionId)).toHaveLength(0);
    });

    it("creates a real invitation row for the owner (happy path; read back via repo)", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });

      expect(await new InvitationRepository(db).findByCollection(collectionId)).toHaveLength(0);

      const res = await POST(
        jsonReq("POST", { email: "newinvitee@adored.test" }) as any,
        { params: Promise.resolve({ id: collectionId }) } as any,
      );
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(typeof body.token).toBe("string");
      expect(body.token.length).toBeGreaterThan(0);

      const persisted = await new InvitationRepository(db).findById(body.id);
      expect(persisted).not.toBeNull();
      expect(persisted!.collectionId).toBe(collectionId);
      expect(persisted!.email).toBe("newinvitee@adored.test");
      expect(persisted!.token).toBe(body.token);
      expect(persisted!.status).toBe("pending");
    });

    it("403s a curator member (non-owner) creating an invitation — no row created (4wj2-A)", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const memberId = await addMember(collectionId);
      mockGetSession.mockResolvedValue({ user: { id: memberId } });

      const res = await POST(jsonReq("POST", { email: "gap@adored.test" }) as any, {
        params: Promise.resolve({ id: collectionId }),
      } as any);
      expect(res.status).toBe(403);
      const created = await new InvitationRepository(db).findByCollection(collectionId);
      expect(created).toHaveLength(0);
    });

    it("403s a curator member (invitations:manage = owner, not member)", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      const memberId = await addMember(collectionId);
      mockGetSession.mockResolvedValue({ user: { id: memberId } });

      const res = await POST(jsonReq("POST", { email: "flagged@adored.test" }) as any, {
        params: Promise.resolve({ id: collectionId }),
      } as any);
      expect(res.status).toBe(403);
      expect(await new InvitationRepository(db).findByCollection(collectionId)).toHaveLength(0);
    });

    it("400s on a missing email and creates no invitation (purses-4wj2)", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });

      const res = await POST(jsonReq("POST", { canSort: true }) as any, {
        params: Promise.resolve({ id: collectionId }),
      } as any);
      expect(res.status).toBe(400);
      expect(await new InvitationRepository(db).findByCollection(collectionId)).toHaveLength(0);
    });

    it("400s on a malformed email and creates no invitation (purses-4wj2)", async () => {
      const { db } = getTestDb();
      const collectionId = await seedBareCollection(ownerId);
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });

      const res = await POST(jsonReq("POST", { email: "not-an-email" }) as any, {
        params: Promise.resolve({ id: collectionId }),
      } as any);
      expect(res.status).toBe(400);
      expect(await new InvitationRepository(db).findByCollection(collectionId)).toHaveLength(0);
    });
  });
});
