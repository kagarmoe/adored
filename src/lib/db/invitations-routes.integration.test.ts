// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline, seedBareCollection, seedUserRow, BASELINE_USER } from "../../../e2e/fixtures/seed";
import { mockAuth } from "../../../e2e/fixtures/mock-auth";
import { generateId } from "@/lib/id";
import { InvitationRepository } from "@/server/repositories/implementations/InvitationRepository";
import { MembershipRepository } from "@/server/repositories/implementations/MembershipRepository";

const { mockGetSession } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
}));

vi.mock("@/lib/auth", () => mockAuth(mockGetSession));

vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

import { GET as getInvitation, PATCH as patchInvitation, DELETE as deleteInvitation } from "@/app/api/invitations/[id]/route";
import { POST as resendInvitation } from "@/app/api/invitations/[id]/resend/route";
import { GET as acceptGet, POST as acceptPost } from "@/app/api/invitations/accept/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

function makeRequest(method: string, url: string, body?: unknown): Request {
  return new Request(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function makeNextRequest(method: string, url: string, body?: unknown): NextRequest {
  return new NextRequest(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

/** Seed a minimal invitation for the given collection. Returns {invitation, token}. */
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

describeDb("Invitation routes — real DB integration", () => {
  let ownerId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    ownerId = await seedBaseline();
  });

  afterAll(async () => {
    await closeDb();
  });

  describe("GET /api/invitations/[id]", () => {
    it("401 when unauthenticated", async () => {
      mockGetSession.mockResolvedValue(null);
      const collectionId = await seedBareCollection(ownerId);
      const { id } = await seedInvitation(collectionId);

      const res = await getInvitation(
        makeRequest("GET", `http://localhost/api/invitations/${id}`) as any,
        { params: Promise.resolve({ id }) },
      );
      expect(res.status).toBe(401);
    });

    it("happy path — owner can fetch their invitation", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const collectionId = await seedBareCollection(ownerId);
      const { id, token } = await seedInvitation(collectionId);

      const res = await getInvitation(
        makeRequest("GET", `http://localhost/api/invitations/${id}`) as any,
        { params: Promise.resolve({ id }) },
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.id).toBe(id);
      expect(body.token).toBe(token);
      expect(body.status).toBe("pending");
    });

    it("404 for absent invitation (resolve-then-authorize)", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const res = await getInvitation(
        makeRequest("GET", "http://localhost/api/invitations/inv-absent") as any,
        { params: Promise.resolve({ id: "inv-absent" }) },
      );
      expect(res.status).toBe(404);
    });

  });

  describe("PATCH /api/invitations/[id]", () => {
    it("401 when unauthenticated", async () => {
      mockGetSession.mockResolvedValue(null);
      const collectionId = await seedBareCollection(ownerId);
      const { id } = await seedInvitation(collectionId);

      const res = await patchInvitation(
        makeRequest("PATCH", `http://localhost/api/invitations/${id}`, { canSort: false }) as any,
        { params: Promise.resolve({ id }) },
      );
      expect(res.status).toBe(401);
    });

    it("400 on invalid JSON body", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const collectionId = await seedBareCollection(ownerId);
      const { id } = await seedInvitation(collectionId);

      const req = new Request(`http://localhost/api/invitations/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: "not-json{{{",
      });
      const res = await patchInvitation(req as any, { params: Promise.resolve({ id }) });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatch(/invalid json/i);
    });

    it("happy path — PATCH invitation returns 200; unknown fields are stripped (purses-pv9 T1, purses-us3d)", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const collectionId = await seedBareCollection(ownerId);
      const { id } = await seedInvitation(collectionId);

      const res = await patchInvitation(
        makeRequest("PATCH", `http://localhost/api/invitations/${id}`, {
          canSort: false,
          canDeletePhotos: true,
        }) as any,
        { params: Promise.resolve({ id }) },
      );
      expect(res.status).toBe(200);

      const { db } = getTestDb();
      const updated = await new InvitationRepository(db).findById(id);
      expect(updated).not.toBeNull();
      expect(updated!.status).toBe("pending");
    });

    it("403s a stranger patching another user's invitation — and does NOT mutate", async () => {
      const strangerId = await seedUserRow("stranger-patch");
      mockGetSession.mockResolvedValue({ user: { id: strangerId } });

      const collectionId = await seedBareCollection(ownerId);
      const { id } = await seedInvitation(collectionId);

      const res = await patchInvitation(
        makeRequest("PATCH", `http://localhost/api/invitations/${id}`, { canSort: false }) as any,
        { params: Promise.resolve({ id }) },
      );
      expect(res.status).toBe(403);

      const { db } = getTestDb();
      const inv = await new InvitationRepository(db).findById(id);
      expect(inv!.status).toBe("pending");
    });

    it("a flag in the PATCH body is stripped, not 400'd — symmetric with the member side (purses-8zcc F3b)", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const collectionId = await seedBareCollection(ownerId);
      const { id } = await seedInvitation(collectionId);

      const res = await patchInvitation(
        makeRequest("PATCH", `http://localhost/api/invitations/${id}`, { canSort: "nope" }) as any,
        { params: Promise.resolve({ id }) },
      );
      expect(res.status).toBe(200);

      const { db } = getTestDb();
      const inv = await new InvitationRepository(db).findById(id);
      expect(inv!.status).toBe("pending");
    });
  });

  describe("DELETE /api/invitations/[id]", () => {
    it("401 when unauthenticated", async () => {
      mockGetSession.mockResolvedValue(null);
      const collectionId = await seedBareCollection(ownerId);
      const { id } = await seedInvitation(collectionId);

      const res = await deleteInvitation(
        makeRequest("DELETE", `http://localhost/api/invitations/${id}`) as any,
        { params: Promise.resolve({ id }) },
      );
      expect(res.status).toBe(401);
    });

    it("happy path — revokes invitation; DB row status changes to 'revoked'", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const collectionId = await seedBareCollection(ownerId);
      const { id } = await seedInvitation(collectionId);

      const res = await deleteInvitation(
        makeRequest("DELETE", `http://localhost/api/invitations/${id}`) as any,
        { params: Promise.resolve({ id }) },
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.message).toMatch(/revoked/i);

      const { db } = getTestDb();
      const inv = await new InvitationRepository(db).findById(id);
      expect(inv).not.toBeNull();
      expect(inv!.status).toBe("revoked");
    });

    it("404 for absent invitation (resolve-then-authorize)", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const res = await deleteInvitation(
        makeRequest("DELETE", "http://localhost/api/invitations/inv-absent") as any,
        { params: Promise.resolve({ id: "inv-absent" }) },
      );
      expect(res.status).toBe(404);
    });

    it("403s a stranger revoking another user's invitation — and does NOT mutate", async () => {
      const strangerId = await seedUserRow("stranger-delete");
      mockGetSession.mockResolvedValue({ user: { id: strangerId } });

      const collectionId = await seedBareCollection(ownerId);
      const { id } = await seedInvitation(collectionId);

      const res = await deleteInvitation(
        makeRequest("DELETE", `http://localhost/api/invitations/${id}`) as any,
        { params: Promise.resolve({ id }) },
      );
      expect(res.status).toBe(403);

      const { db } = getTestDb();
      const inv = await new InvitationRepository(db).findById(id);
      expect(inv!.status).toBe("pending");
    });
  });

  describe("POST /api/invitations/[id]/resend", () => {
    it("401 when unauthenticated", async () => {
      mockGetSession.mockResolvedValue(null);
      const collectionId = await seedBareCollection(ownerId);
      const { id } = await seedInvitation(collectionId);

      const res = await resendInvitation(
        makeRequest("POST", `http://localhost/api/invitations/${id}/resend`) as any,
        { params: Promise.resolve({ id }) },
      );
      expect(res.status).toBe(401);
    });

    it("happy path — returns {message} for an existing invitation", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const collectionId = await seedBareCollection(ownerId);
      const { id } = await seedInvitation(collectionId);

      const res = await resendInvitation(
        makeRequest("POST", `http://localhost/api/invitations/${id}/resend`) as any,
        { params: Promise.resolve({ id }) },
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.message).toMatch(/resent/i);

      const { db } = getTestDb();
      const inv = await new InvitationRepository(db).findById(id);
      expect(inv).not.toBeNull();
      expect(inv!.status).toBe("pending");
    });

    it("404 for absent invitation (resolve-then-authorize)", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const res = await resendInvitation(
        makeRequest("POST", "http://localhost/api/invitations/inv-absent/resend") as any,
        { params: Promise.resolve({ id: "inv-absent" }) },
      );
      expect(res.status).toBe(404);
    });

  });

  describe("GET /api/invitations/accept", () => {
    it("400 when token query param is missing", async () => {
      const req = makeNextRequest("GET", "http://localhost/api/invitations/accept");
      const res = await acceptGet(req as any);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatch(/token is required/i);
    });

    it("404 for an unknown token", async () => {
      const req = makeNextRequest("GET", "http://localhost/api/invitations/accept?token=unknown-tok-123");
      const res = await acceptGet(req as any);
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toMatch(/not found|expired/i);
    });

    it("happy path — returns the shaped preview (collection + inviter join), not the raw row", async () => {
      const collectionId = await seedBareCollection(ownerId);
      const { token } = await seedInvitation(collectionId, "gettest@adored.test");

      const req = makeNextRequest("GET", `http://localhost/api/invitations/accept?token=${token}`);
      const res = await acceptGet(req as any);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({
        collectionName: "Test Collection",
        collectionDescription: null,
        inviterName: BASELINE_USER.name,
        invitedEmail: "gettest@adored.test",
        status: "pending",
      });
    });

    it("no auth required — works without a session (public endpoint)", async () => {
      mockGetSession.mockResolvedValue(null);
      const collectionId = await seedBareCollection(ownerId);
      const { token } = await seedInvitation(collectionId, "pubtest@adored.test");

      const req = makeNextRequest("GET", `http://localhost/api/invitations/accept?token=${token}`);
      const res = await acceptGet(req as any);
      expect(res.status).toBe(200);
    });
  });

  describe("POST /api/invitations/accept", () => {
    it("400 when token query param is missing", async () => {
      const req = makeNextRequest("POST", "http://localhost/api/invitations/accept");
      const res = await acceptPost(req as any);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatch(/token is required/i);
    });

    it("404 for an unknown token", async () => {
      mockGetSession.mockResolvedValue({ user: { id: ownerId } });
      const req = makeNextRequest("POST", "http://localhost/api/invitations/accept?token=unknown-tok-999");
      const res = await acceptPost(req as any);
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toMatch(/not found|expired/i);
    });

    it("happy path — marks invitation as 'accepted' and creates a membership row", async () => {
      const collectionId = await seedBareCollection(ownerId);
      const inviteeId = await seedUserRow("acceptee");
      const { db } = getTestDb();
      const token = generateId("tok");
      const inv = await new InvitationRepository(db).create({
        collectionId,
        email: `acceptee-${inviteeId}@adored.test`,
        token,
      });

      mockGetSession.mockResolvedValue({ user: { id: inviteeId } });

      const req = makeNextRequest("POST", `http://localhost/api/invitations/accept?token=${token}`);
      const res = await acceptPost(req as any);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.message).toMatch(/accepted/i);
      expect(body.collectionId).toBe(collectionId);

      const updated = await new InvitationRepository(db).findById(inv.id);
      expect(updated).not.toBeNull();
      expect(updated!.status).toBe("accepted");

      const memberships = await new MembershipRepository(db).findByCollection(collectionId);
      expect(memberships).toHaveLength(1);
      expect(memberships[0].userId).toBe(inviteeId);
      expect(memberships[0].role).toBe("curator");
    });

    it("401 when unauthenticated — POST accept now requires a session", async () => {
      mockGetSession.mockResolvedValue(null);
      const collectionId = await seedBareCollection(ownerId);
      const { token } = await seedInvitation(collectionId, "pubaccept@adored.test");

      const req = makeNextRequest("POST", `http://localhost/api/invitations/accept?token=${token}`);
      const res = await acceptPost(req as any);
      expect(res.status).toBe(401);
    });

    it("email mismatch — 403, no membership created", async () => {
      const collectionId = await seedBareCollection(ownerId);
      const inviteeId = await seedUserRow("email-mismatch-invitee");
      const wrongUserId = await seedUserRow("email-mismatch-wrong");
      const { db } = getTestDb();
      const token = generateId("tok");
      await new InvitationRepository(db).create({
        collectionId,
        email: `email-mismatch-invitee-${inviteeId}@adored.test`,
        token,
      });

      mockGetSession.mockResolvedValue({ user: { id: wrongUserId } });

      const req = makeNextRequest("POST", `http://localhost/api/invitations/accept?token=${token}`);
      const res = await acceptPost(req as any);
      expect(res.status).toBe(403);

      const memberships = await new MembershipRepository(db).findByCollection(collectionId);
      expect(memberships).toHaveLength(0);
    });

    it("double-accept idempotent — 200, exactly 1 membership", async () => {
      const collectionId = await seedBareCollection(ownerId);
      const inviteeId = await seedUserRow("double-accept");
      const { db } = getTestDb();
      const token = generateId("tok");
      await new InvitationRepository(db).create({
        collectionId,
        email: `double-accept-${inviteeId}@adored.test`,
        token,
      });

      mockGetSession.mockResolvedValue({ user: { id: inviteeId } });

      const req1 = makeNextRequest("POST", `http://localhost/api/invitations/accept?token=${token}`);
      const res1 = await acceptPost(req1 as any);
      expect(res1.status).toBe(200);

      const req2 = makeNextRequest("POST", `http://localhost/api/invitations/accept?token=${token}`);
      const res2 = await acceptPost(req2 as any);
      expect(res2.status).toBe(409);

      const memberships = await new MembershipRepository(db).findByCollection(collectionId);
      expect(memberships).toHaveLength(1);
    });

    it("conflict path — membership already exists on a still-pending invitation → 200, accepted, exactly 1 membership (no rollback)", async () => {
      const collectionId = await seedBareCollection(ownerId);
      const inviteeId = await seedUserRow("conflict-acceptee");
      const { db } = getTestDb();
      const token = generateId("tok");
      const inv = await new InvitationRepository(db).create({
        collectionId,
        email: `conflict-acceptee-${inviteeId}@adored.test`,
        token,
      });

      await new MembershipRepository(db).create({
        collectionId,
        userId: inviteeId,
        role: "curator",
      });

      mockGetSession.mockResolvedValue({ user: { id: inviteeId } });

      const req = makeNextRequest("POST", `http://localhost/api/invitations/accept?token=${token}`);
      const res = await acceptPost(req as any);
      expect(res.status).toBe(200);

      const updated = await new InvitationRepository(db).findById(inv.id);
      expect(updated!.status).toBe("accepted");
      expect(updated!.acceptedAt).not.toBeNull();

      const memberships = await new MembershipRepository(db).findByCollection(collectionId);
      expect(memberships).toHaveLength(1);
      expect(memberships[0].userId).toBe(inviteeId);
    });

    it("accepting an invitation creates a curator membership row for the invitee", async () => {
      const collectionId = await seedBareCollection(ownerId);
      const inviteeId = await seedUserRow("nogap");
      const { db } = getTestDb();
      const token2 = generateId("tok");
      await new InvitationRepository(db).create({
        collectionId,
        email: `nogap-${inviteeId}@adored.test`,
        token: token2,
      });

      mockGetSession.mockResolvedValue({ user: { id: inviteeId } });

      const req = makeNextRequest("POST", `http://localhost/api/invitations/accept?token=${token2}`);
      const res = await acceptPost(req as any);
      expect(res.status).toBe(200);

      const memberships = await new MembershipRepository(db).findByCollection(collectionId);
      expect(memberships).toHaveLength(1);
      expect(memberships[0].role).toBe("curator");
      expect(memberships[0].userId).toBe(inviteeId);
    });

    it("accepting a revoked invitation returns 409 — status stays revoked", async () => {
      const collectionId = await seedBareCollection(ownerId);
      const inviteeId = await seedUserRow("revoked-acceptee");
      const { db } = getTestDb();
      const token = generateId("tok");
      const inv = await new InvitationRepository(db).create({
        collectionId,
        email: `revoked-acceptee-${inviteeId}@adored.test`,
        token,
      });

      await new InvitationRepository(db).update(inv.id, { status: "revoked" });

      mockGetSession.mockResolvedValue({ user: { id: inviteeId } });

      const req = makeNextRequest("POST", `http://localhost/api/invitations/accept?token=${token}`);
      const res = await acceptPost(req as any);
      expect(res.status).toBe(409);

      const updated = await new InvitationRepository(db).findById(inv.id);
      expect(updated!.status).toBe("revoked");
    });
  });
});
