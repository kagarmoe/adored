// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { getTestDb, resetDb, closeDb } from "@/../e2e/fixtures/db";
import { seedBaseline, seedBareCollection, seedFullCollection } from "@/../e2e/fixtures/seed";
import { mockAuth } from "@/../e2e/fixtures/mock-auth";
import { generateId } from "@/lib/id";
import type { Database } from "@/lib/db";
import type { PairwiseResult, TriageResult } from "@/types";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { SessionRepository } from "@/server/repositories/implementations/SessionRepository";
import { CollectionPreferenceItemRepository } from "@/server/repositories/implementations/CollectionPreferenceItemRepository";
import { PreferenceController } from "@/server/api/preferences";

const { mockGetSession } = vi.hoisted(() => ({ mockGetSession: vi.fn() }));
vi.mock("@/lib/auth", () => mockAuth(mockGetSession));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

import { POST as postDecisionRoute } from "@/app/api/sessions/[id]/decisions/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

function decisionReq(sessionId: string, body: unknown): Request {
  return new Request(`http://localhost/api/sessions/${sessionId}/decisions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function postDecision(sessionId: string, body: unknown): Promise<Response> {
  return (await postDecisionRoute(
    decisionReq(sessionId, body) as never,
    { params: Promise.resolve({ id: sessionId }) } as never,
  )) as unknown as Response;
}

/** Run `fn` and return the Postgres error `code` it throws (e.g. "23505"), or
 *  null if it didn't throw. Asserting on the code — not message text — is the
 *  repo convention for unique-violation tests (see session-*-conflict specs). */
async function pgErrorCode(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (err) {
    return (err as { code?: string } & { cause?: { code?: string } }).code
      ?? (err as { cause?: { code?: string } }).cause?.code
      ?? null;
  }
}

describeDb("binary-insertion ranking — schema", () => {
  beforeAll(async () => { await resetDb(); });
  afterAll(async () => { await closeDb(); });

  it("preferences has a nullable order_rank column", async () => {
    const { db } = getTestDb();
    const rows = await db.execute(sql`
      select column_name, is_nullable from information_schema.columns
      where table_name = 'preferences' and column_name = 'order_rank'`);
    expect(rows.length).toBe(1);
    expect((rows[0] as { is_nullable: string }).is_nullable).toBe("YES");
  });

  it("decision_events has a nullable client_key column", async () => {
    const { db } = getTestDb();
    const rows = await db.execute(sql`
      select column_name, is_nullable from information_schema.columns
      where table_name = 'decision_events' and column_name = 'client_key'`);
    expect(rows.length).toBe(1);
    expect((rows[0] as { is_nullable: string }).is_nullable).toBe("YES");
  });

  it("enforces the partial unique index on (session_id, client_key)", async () => {
    const { db } = getTestDb();
    const rows = await db.execute(sql`
      select indexname from pg_indexes
      where tablename = 'decision_events' and indexname = 'decision_events_client_key_unique'`);
    expect(rows.length).toBe(1);
  });

  it("decision_events_client_key_unique is PARTIAL on client_key IS NOT NULL", async () => {
    const { db } = getTestDb();
    const rows = await db.execute(sql`
      select indexdef from pg_indexes where indexname = 'decision_events_client_key_unique'`);
    expect(rows.length).toBe(1);
    expect((rows[0] as { indexdef: string }).indexdef).toContain("client_key IS NOT NULL");
  });

  it("preferences_order_rank_unique is PARTIAL on order_rank IS NOT NULL", async () => {
    const { db } = getTestDb();
    const rows = await db.execute(sql`
      select indexdef from pg_indexes where indexname = 'preferences_order_rank_unique'`);
    expect(rows.length).toBe(1);
    expect((rows[0] as { indexdef: string }).indexdef).toContain("order_rank IS NOT NULL");
  });

  it("sessions_active_unique is PARTIAL on deleted_at IS NULL AND status IN (active,paused)", async () => {
    const { db } = getTestDb();
    const rows = await db.execute(sql`
      select indexdef from pg_indexes where indexname = 'sessions_active_unique'`);
    expect(rows.length).toBe(1);
    const { indexdef } = rows[0] as { indexdef: string };
    expect(indexdef).toContain("deleted_at IS NULL");
    expect(indexdef).toContain("status = ANY");
  });
});

describeDb("decision_events partial unique — (session_id, client_key) WHERE client_key IS NOT NULL", () => {
  let sessionId: string;

  beforeAll(async () => {
    await resetDb();
    const ownerId = await seedBaseline();
    const collectionId = await seedBareCollection(ownerId);
    const session = await new SessionRepository(getTestDb().db).create({
      collectionId,
      curatorId: ownerId,
    });
    sessionId = session.id;
  });
  afterAll(async () => { await closeDb(); });

  async function insertEvent(clientKey: string | null): Promise<void> {
    const { db } = getTestDb();
    await db.execute(sql`
      INSERT INTO decision_events (id, session_id, type, decision, client_key, created_at)
      VALUES (${generateId("dec")}, ${sessionId}, 'triage', ${sql.raw("'{}'::jsonb")}, ${clientKey}, now())`);
  }

  it("allows TWO events in the same session with client_key = NULL (partial index exempts NULLs)", async () => {
    await insertEvent(null);
    expect(await pgErrorCode(() => insertEvent(null))).toBeNull();
  });

  it("REJECTS a second event with the same (session_id, client_key='k1') on 23505", async () => {
    await insertEvent("k1");
    expect(await pgErrorCode(() => insertEvent("k1"))).toBe("23505");
  });
});

describeDb("preferences partial unique — (collection_id, curator_id, order_rank) WHERE order_rank IS NOT NULL", () => {
  let collectionId: string;
  let curatorId: string;

  beforeAll(async () => {
    await resetDb();
    curatorId = await seedBaseline();
    collectionId = await seedBareCollection(curatorId);
  });
  afterAll(async () => { await closeDb(); });

  async function insertPreference(orderRank: number | null): Promise<void> {
    const { db } = getTestDb();
    const itemId = await new ItemRepository(db).create({ collectionId }).then((i) => i.id);
    await db.execute(sql`
      INSERT INTO preferences
        (id, collection_id, curator_id, item_id, score, confidence, rank_bucket, comparison_count, order_rank, last_seen, created_at, updated_at)
      VALUES
        (${generateId("pref")}, ${collectionId}, ${curatorId}, ${itemId}, 0.5, 1, 'medium', 0, ${orderRank}, now(), now(), now())`);
  }

  it("allows TWO rows (same collection+curator, different items) with order_rank = NULL", async () => {
    await insertPreference(null);
    expect(await pgErrorCode(() => insertPreference(null))).toBeNull();
  });

  it("REJECTS two rows (different items) with the SAME non-null order_rank = 0 on 23505", async () => {
    await insertPreference(0);
    expect(await pgErrorCode(() => insertPreference(0))).toBe("23505");
  });
});

describeDb("preference orderRank persistence", () => {
  beforeAll(async () => { await resetDb(); });
  afterAll(async () => { await closeDb(); });

  it("round-trips orderRank and clears it in bulk", async () => {
    const { db } = getTestDb();
    const curatorId = await seedBaseline();
    const { collectionId, itemAId } = await seedFullCollection(curatorId);
    const repo = new CollectionPreferenceItemRepository(db);

    await repo.create({
      collectionId,
      curatorId,
      itemId: itemAId,
      score: 0.9,
      confidence: 0.5,
      rankBucket: "top",
      comparisonCount: 1,
      orderRank: 0,
    });
    const one = await repo.findByItem(itemAId, curatorId);
    expect(one?.orderRank).toBe(0);

    await repo.clearOrderRanks(collectionId, curatorId);
    const cleared = await repo.findByItem(itemAId, curatorId);
    expect(cleared?.orderRank).toBeNull();
  });
});

async function recordTriage(
  db: Database,
  sessionId: string,
  itemId: string,
  result: TriageResult,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO decision_events (id, session_id, type, decision, created_at)
    VALUES (
      ${generateId("evt")}, ${sessionId}, 'triage',
      ${JSON.stringify({ itemId, result })}::jsonb, now()
    )`);
}

async function recordPairwise(
  db: Database,
  sessionId: string,
  itemAId: string,
  itemBId: string,
  result: PairwiseResult,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO decision_events (id, session_id, type, decision, created_at)
    VALUES (
      ${generateId("evt")}, ${sessionId}, 'pairwise_compare',
      ${JSON.stringify({ itemAId, itemBId, result })}::jsonb, now()
    )`);
}

describeDb("recalculate assigns orderRank via insertion", () => {
  beforeAll(async () => { await resetDb(); });
  afterAll(async () => { await closeDb(); });

  it("orders two loved items by their pairwise comparison", async () => {
    const { db } = getTestDb();
    const ownerId = await seedBaseline();
    const collectionId = await seedBareCollection(ownerId);

    const itemRepo = new ItemRepository(db);
    const a = await itemRepo.create({ collectionId });
    const b = await itemRepo.create({ collectionId });
    const session = await new SessionRepository(db).create({ collectionId, curatorId: ownerId });

    await recordTriage(db, session.id, a.id, "top");
    await recordTriage(db, session.id, b.id, "top");
    await recordPairwise(db, session.id, a.id, b.id, "item_b");

    await PreferenceController.fromDb(db).recalculatePreferences(collectionId, ownerId);

    const prefs = await new CollectionPreferenceItemRepository(db).findByCollection(
      collectionId,
      ownerId,
    );
    const rankOf = (id: string) => prefs.find((p) => p.itemId === id)!.orderRank;

    expect(rankOf(b.id)).toBe(0);
    expect(rankOf(a.id)).toBe(1);
  });
});

describeDb("decisions route — idempotency on clientKey (route -> repo -> DB)", () => {
  let ownerId: string;
  let sessionId: string;
  let itemId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    ownerId = await seedBaseline();
    const collectionId = await seedBareCollection(ownerId);
    itemId = (await new ItemRepository(getTestDb().db).create({ collectionId, name: "Bag" })).id;
    sessionId = (await new SessionRepository(getTestDb().db).create({ collectionId, curatorId: ownerId })).id;
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
  });

  afterAll(async () => { await closeDb(); });

  it("is idempotent on a repeated clientKey (retry → same event, one row, <300)", async () => {
    const first = await postDecision(sessionId, {
      type: "triage",
      decision: { itemId, result: "top" },
      clientKey: "k1",
    });
    const second = await postDecision(sessionId, {
      type: "triage",
      decision: { itemId, result: "top" },
      clientKey: "k1",
    });

    expect(first.status).toBe(201);
    expect(second.status).toBeLessThan(300);

    const body1 = (await first.json()) as { id: string };
    const body2 = (await second.json()) as { id: string };
    expect(body2.id).toBe(body1.id);

    const { db } = getTestDb();
    const rows = await db.execute(
      sql`select count(*)::int as n from decision_events where session_id = ${sessionId}`,
    );
    expect((rows[0] as { n: number }).n).toBe(1);
  });

  it("a decision WITHOUT a clientKey still inserts normally (NULL exempt from the unique index)", async () => {
    const a = await postDecision(sessionId, { type: "triage", decision: { itemId, result: "top" } });
    const b = await postDecision(sessionId, { type: "triage", decision: { itemId, result: "top" } });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);

    const { db } = getTestDb();
    const rows = await db.execute(
      sql`select count(*)::int as n from decision_events where session_id = ${sessionId}`,
    );
    expect((rows[0] as { n: number }).n).toBe(2);
  });

  it("pairwise-only Compare on untriaged pieces assigns NO orderRank (comparable set = Love + Like)", async () => {
    const { db } = getTestDb();
    const collRow = await db.execute(
      sql`select collection_id from sessions where id = ${sessionId}`,
    );
    const collectionId = (collRow[0] as { collection_id: string }).collection_id;
    const itemB = (await new ItemRepository(db).create({ collectionId, name: "Bag B" })).id;

    const res = await postDecision(sessionId, {
      type: "pairwise_compare",
      decision: { itemAId: itemId, itemBId: itemB, result: "item_b" },
      clientKey: "cmp-only",
    });

    expect(res.status).toBe(201);
    const prefs = await new CollectionPreferenceItemRepository(db).findByCollection(collectionId, ownerId);
    const a = prefs.find((p) => p.itemId === itemId);
    const b = prefs.find((p) => p.itemId === itemB);

    expect(a?.rankBucket).toBe("medium");
    expect(b?.rankBucket).toBe("medium");
    expect(a?.orderRank).toBeNull();
    expect(b?.orderRank).toBeNull();
  });

  it("is idempotent on a repeated clientKey for pairwise_compare (no double-counted comparison)", async () => {
    const { db } = getTestDb();
    const collRow = await db.execute(
      sql`select collection_id from sessions where id = ${sessionId}`,
    );
    const collectionId = (collRow[0] as { collection_id: string }).collection_id;
    const itemB = (await new ItemRepository(db).create({ collectionId, name: "Bag B" })).id;

    await postDecision(sessionId, { type: "triage", decision: { itemId, result: "top" }, clientKey: "t-a" });
    await postDecision(sessionId, { type: "triage", decision: { itemId: itemB, result: "top" }, clientKey: "t-b" });

    const first = await postDecision(sessionId, {
      type: "pairwise_compare",
      decision: { itemAId: itemId, itemBId: itemB, result: "item_a" },
      clientKey: "cmp1",
    });
    const retry = await postDecision(sessionId, {
      type: "pairwise_compare",
      decision: { itemAId: itemId, itemBId: itemB, result: "item_a" },
      clientKey: "cmp1",
    });

    expect(first.status).toBe(201);
    expect(retry.status).toBeLessThan(300);
    const b1 = (await first.json()) as { id: string };
    const b2 = (await retry.json()) as { id: string };
    expect(b2.id).toBe(b1.id);

    const evtRows = await db.execute(
      sql`select count(*)::int as n from decision_events
          where session_id = ${sessionId} and type = 'pairwise_compare'`,
    );
    expect((evtRows[0] as { n: number }).n).toBe(1);

    const prefs = await new CollectionPreferenceItemRepository(db).findByCollection(collectionId, ownerId);
    expect(prefs.find((p) => p.itemId === itemId)!.comparisonCount).toBe(2);
    expect(prefs.find((p) => p.itemId === itemB)!.comparisonCount).toBe(2);
  });
});
