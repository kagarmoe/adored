import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline } from "../../../e2e/fixtures/seed";
import { generateId } from "@/lib/id";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { SessionRepository } from "@/server/repositories/implementations/SessionRepository";
import { MembershipRepository } from "@/server/repositories/implementations/MembershipRepository";
import { CollectionPreferenceItemRepository } from "@/server/repositories/implementations/CollectionPreferenceItemRepository";
import { DecisionEventRepository } from "@/server/repositories/implementations/DecisionEventRepository";

const { mockGetSession } = vi.hoisted(() => ({ mockGetSession: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getSession: mockGetSession }));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

import { POST } from "@/app/api/sessions/[id]/decisions/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

/** Build a POST request whose JSON body the route reads via req.json(). */
function decisionReq(body: unknown): Request {
  return new Request("http://localhost/api/sessions/x/decisions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * Mirror of the triage page's "current item" predicate (the
 * `items.find(i => !preferencesByItemId.has(i.id))` line in triage/page.tsx):
 * an item is still untriaged for `userId` iff no preferences row exists for
 * (item, userId). Returns the untriaged item ids for the collection+user.
 */
async function untriagedItemIds(collectionId: string, userId: string): Promise<string[]> {
  const { db } = getTestDb();
  const items = await new ItemRepository(db).findByCollection(collectionId);
  const prefs = await new CollectionPreferenceItemRepository(db).findByCollection(
    collectionId,
    userId,
  );
  const triaged = new Set(prefs.map((p) => p.itemId));
  return items.filter((i) => !triaged.has(i.id)).map((i) => i.id);
}

describeDb("triage decision flow (route -> DB) — purses-t9l", () => {
  let ownerId: string;

  beforeEach(async () => {
    await resetDb();
    ownerId = await seedBaseline();
  });

  afterAll(async () => {
    await closeDb();
  });

  /**
   * Seed a collection + one item + an active session whose curator is `curatorId`.
   * Returns the ids the scenario needs.
   */
  async function seedCollectionItemSession(curatorId: string) {
    const { db } = getTestDb();
    const collectionId = generateId("col");
    await db.execute(sql`
      INSERT INTO collections (id, owner_id, name, status, created_at, updated_at)
      VALUES (${collectionId}, ${ownerId}, 'Triage repro', 'active', now(), now())
    `);
    const item = await new ItemRepository(db).create({ collectionId });
    const session = await new SessionRepository(db).create({ collectionId, curatorId });
    return { collectionId, itemId: item.id, sessionId: session.id };
  }

  it("A) OWNER triages own session: decision persists, preference is created, item advances", async () => {
    const { db } = getTestDb();
    const { collectionId, itemId, sessionId } = await seedCollectionItemSession(ownerId);

    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    const res = await POST(decisionReq({ type: "triage", decision: { itemId, result: "top" } }) as any, {
      params: Promise.resolve({ id: sessionId }),
    });

    expect(res.status).toBe(201);

    const events = await new DecisionEventRepository(db).findBySession(sessionId);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("triage");

    const pref = await new CollectionPreferenceItemRepository(db).findByItem(itemId, ownerId);
    expect(pref).not.toBeNull();
    expect(pref!.rankBucket).toBe("top");

    const untriaged = await untriagedItemIds(collectionId, ownerId);
    expect(untriaged).not.toContain(itemId);
    expect(untriaged).toHaveLength(0);
  });

  /** Add a distinct member user with full sort access to `collectionId`. */
  async function addMember(collectionId: string): Promise<string> {
    const { db } = getTestDb();
    const memberId = generateId("user");
    await db.insert((await import("@/lib/db/schema")).user).values({
      id: memberId,
      email: `member-${memberId}@adored.test`,
      name: "Member Curator",
    });
    await new MembershipRepository(db).create({
      collectionId,
      userId: memberId,
      role: "curator",
    });
    return memberId;
  }

  it("B) MEMBER triages an OWNER-created session: BLOCKED (403), nothing written", async () => {
    const { db } = getTestDb();
    const { collectionId, itemId, sessionId } = await seedCollectionItemSession(ownerId);
    const memberId = await addMember(collectionId);

    mockGetSession.mockResolvedValue({ user: { id: memberId } });
    const res = await POST(decisionReq({ type: "triage", decision: { itemId, result: "top" } }) as any, {
      params: Promise.resolve({ id: sessionId }),
    });

    expect(res.status).toBe(403);

    const events = await new DecisionEventRepository(db).findBySession(sessionId);
    expect(events).toHaveLength(0);
    expect(await new CollectionPreferenceItemRepository(db).findByItem(itemId, memberId)).toBeNull();
    expect(await new CollectionPreferenceItemRepository(db).findByItem(itemId, ownerId)).toBeNull();
  });

  it("C) MEMBER triages their OWN session: independent sort works (preference created, item advances)", async () => {
    const { db } = getTestDb();
    const { collectionId, itemId } = await seedCollectionItemSession(ownerId);
    const memberId = await addMember(collectionId);
    const memberSession = await new SessionRepository(db).create({ collectionId, curatorId: memberId });

    mockGetSession.mockResolvedValue({ user: { id: memberId } });
    const res = await POST(decisionReq({ type: "triage", decision: { itemId, result: "high" } }) as any, {
      params: Promise.resolve({ id: memberSession.id }),
    });

    expect(res.status).toBe(201);
    const events = await new DecisionEventRepository(db).findBySession(memberSession.id);
    expect(events).toHaveLength(1);

    const memberPref = await new CollectionPreferenceItemRepository(db).findByItem(itemId, memberId);
    expect(memberPref).not.toBeNull();
    expect(memberPref!.rankBucket).toBe("high");
    expect(await untriagedItemIds(collectionId, memberId)).not.toContain(itemId);
    expect(await new CollectionPreferenceItemRepository(db).findByItem(itemId, ownerId)).toBeNull();
  });


  it("D) 401s an unauthenticated caller — and writes no decision", async () => {
    const { db } = getTestDb();
    const { itemId, sessionId } = await seedCollectionItemSession(ownerId);
    mockGetSession.mockResolvedValue(null);

    const res = await POST(decisionReq({ type: "triage", decision: { itemId, result: "top" } }) as any, {
      params: Promise.resolve({ id: sessionId }),
    });
    expect(res.status).toBe(401);

    expect(await new DecisionEventRepository(db).findBySession(sessionId)).toHaveLength(0);
  });

  it("E) 404s an absent session id — and writes nothing", async () => {
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    const res = await POST(decisionReq({ type: "triage", decision: { foo: "bar" } }) as any, {
      params: Promise.resolve({ id: "sess-absent" }),
    });
    expect(res.status).toBe(404);
  });

  it("F) 400s when the decision payload is missing — boundary validation, not a mid-write 500 (sxfo) — author is curator", async () => {
    const { db } = getTestDb();
    const { sessionId } = await seedCollectionItemSession(ownerId);
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await POST(decisionReq({ type: "triage" }) as any, { params: Promise.resolve({ id: sessionId }) });
    expect(res.status).toBe(400);

    expect(await new DecisionEventRepository(db).findBySession(sessionId)).toHaveLength(0);
  });
});
