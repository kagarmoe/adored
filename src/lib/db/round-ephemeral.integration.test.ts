// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline } from "../../../e2e/fixtures/seed";
import { generateId } from "@/lib/id";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { SessionRepository } from "@/server/repositories/implementations/SessionRepository";
import { DecisionEventRepository } from "@/server/repositories/implementations/DecisionEventRepository";

const { mockGetSession } = vi.hoisted(() => ({ mockGetSession: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getSession: mockGetSession }));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

import { POST as createSession } from "@/app/api/sessions/route";
import { POST as postDecision } from "@/app/api/sessions/[id]/decisions/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

function sessionsReq(body: unknown): Request {
  return new Request("http://localhost/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
function decisionReq(body: unknown): Request {
  return new Request("http://localhost/api/sessions/x/decisions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describeDb("a round is ephemeral: it never spawns a 2nd session or strands a paused one (Epic 4c)", () => {
  let ownerId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    ownerId = await seedBaseline();
  });

  afterAll(async () => {
    await closeDb();
  });

  it("keeps exactly ONE session across a whole round of decisions — no 2nd row, no paused orphan", async () => {
    const { db } = getTestDb();
    const sessionRepo = new SessionRepository(db);

    const collectionId = generateId("col");
    await db.execute(sql`
      INSERT INTO collections (id, owner_id, name, status, created_at, updated_at)
      VALUES (${collectionId}, ${ownerId}, 'Round repro', 'active', now(), now())
    `);
    const itemRepo = new ItemRepository(db);
    const items = [await itemRepo.create({ collectionId }), await itemRepo.create({ collectionId })];

    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    const created = await createSession(sessionsReq({ collectionId }) as any);
    expect(created.status).toBe(201);
    const session = await created.json();

    const before = await sessionRepo.findByCollection(collectionId);
    expect(before).toHaveLength(1);
    expect(before[0].status).toBe("active");

    for (const item of items) {
      const res = await postDecision(
        decisionReq({ type: "triage", decision: { itemId: item.id, result: "top" } }) as any,
        { params: Promise.resolve({ id: session.id }) },
      );
      expect(res.status).toBe(201);
    }

    const after = await sessionRepo.findByCollection(collectionId);
    expect(after).toHaveLength(1);
    expect(after[0].id).toBe(session.id);
    expect(after[0].status).toBe("active");

    expect(await new DecisionEventRepository(db).findBySession(session.id)).toHaveLength(2);

    const second = await createSession(sessionsReq({ collectionId }) as any);
    expect(second.status).toBe(409);
    expect(await sessionRepo.findByCollection(collectionId)).toHaveLength(1);
  });
});
