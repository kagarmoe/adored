// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline, seedBareCollection, seedUserRow } from "../../../e2e/fixtures/seed";
import { mockAuth } from "../../../e2e/fixtures/mock-auth";
import { sessionsTable, itemsTable } from "@/lib/db/schema";
import { generateId } from "@/lib/id";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { SessionRepository } from "@/server/repositories/implementations/SessionRepository";
import { MembershipRepository } from "@/server/repositories/implementations/MembershipRepository";
import { DecisionEventRepository } from "@/server/repositories/implementations/DecisionEventRepository";
import { CollectionPreferenceItemRepository } from "@/server/repositories/implementations/CollectionPreferenceItemRepository";
import { ItemDispositionRepository } from "@/server/repositories/implementations/ItemDispositionRepository";
import { deriveUsage } from "@/lib/derive-usage";
import * as txMod from "@/lib/transactions";

const { mockGetSession } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
}));

vi.mock("@/lib/auth", () => mockAuth(mockGetSession));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

import { POST as postBatch } from "@/app/api/sessions/[id]/decisions/batch/route";
import { POST as postSingle } from "@/app/api/sessions/[id]/decisions/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

const ck = () => ulid().toLowerCase();

function batchReq(sessionId: string, body: unknown): Request {
  return new Request(`http://localhost/api/sessions/${sessionId}/decisions/batch`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function streamBatchReq(sessionId: string, totalBytes: number): Request {
  const chunk = new Uint8Array(8_192).fill(0x61);
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      controller.enqueue(chunk);
      sent += chunk.byteLength;
    },
  });
  return new Request(`http://localhost/api/sessions/${sessionId}/decisions/batch`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: stream,
    // @ts-expect-error -- duplex is required by undici for stream bodies but
    duplex: "half",
  });
}

const triage = (itemId: string, result: string, clientKey = ck()) => ({
  type: "triage",
  decision: { itemId, result },
  clientKey,
});

const usage = (itemId: string, result: "uses" | "not_uses", clientKey = ck()) => ({
  type: "usage",
  decision: { itemId, result },
  clientKey,
});

describeDb("decisions batch route (route -> controller -> repo -> DB)", () => {
  let ownerId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    ownerId = await seedBaseline();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await closeDb();
  });

  async function seedSession(itemCount = 1) {
    const { db } = getTestDb();
    const collectionId = await seedBareCollection(ownerId);
    const itemRepo = new ItemRepository(db);
    const items = [];
    for (let i = 0; i < itemCount; i++) {
      items.push(await itemRepo.create({ collectionId, name: `Bag ${i + 1}` }));
    }
    const sortSession = await new SessionRepository(db).create({ collectionId, curatorId: ownerId });
    return { db, collectionId, items, sortSession };
  }


  it("401 unauthenticated → nothing written", async () => {
    const { db, items, sortSession } = await seedSession();
    mockGetSession.mockResolvedValue(null);

    const res = await postBatch(
      batchReq(sortSession.id, { decisions: [triage(items[0].id, "top")] }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(401);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(0);
  });

  it("404 unknown session id → nothing written", async () => {
    const { db, items, sortSession } = await seedSession();
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const unknownSessionId = generateId("session");
    const res = await postBatch(
      batchReq(unknownSessionId, { decisions: [triage(items[0].id, "top")] }) as any,
      { params: Promise.resolve({ id: unknownSessionId }) } as any,
    );
    expect(res.status).toBe(404);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(0);
  });

  it("403 for a collection MEMBER who is not the session's curator → nothing written", async () => {
    const { db, items, sortSession, collectionId } = await seedSession();
    const memberId = await seedUserRow("batch-member");
    await new MembershipRepository(db).create({ collectionId, userId: memberId, role: "curator" });
    mockGetSession.mockResolvedValue({ user: { id: memberId } });

    const res = await postBatch(
      batchReq(sortSession.id, { decisions: [triage(items[0].id, "top")] }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(403);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(0);
  });

  it("409 on a completed (terminal) session → nothing written", async () => {
    const { db, items, sortSession } = await seedSession();
    await db
      .update(sessionsTable)
      .set({ status: "completed" })
      .where(eq(sessionsTable.id, sortSession.id));
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postBatch(
      batchReq(sortSession.id, { decisions: [triage(items[0].id, "top")] }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(409);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(0);
  });



  it("51 entries → whole-batch 400, nothing written", async () => {
    const { db, items, sortSession } = await seedSession();
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const decisions = Array.from({ length: 51 }, () => triage(items[0].id, "top"));
    const res = await postBatch(
      batchReq(sortSession.id, { decisions }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(400);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(0);
  });


  it("413 for a >64 KiB ReadableStream body with NO Content-Length, nothing written", async () => {
    const { db, sortSession } = await seedSession();
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postBatch(
      streamBatchReq(sortSession.id, 70_000) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(413);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(0);
  });


  it("valid 3-entry triage batch → 201, per-entry created, rows persisted, recompute ran", async () => {
    const { db, collectionId, items, sortSession } = await seedSession(3);
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const keys = [ck(), ck(), ck()];
    const res = await postBatch(
      batchReq(sortSession.id, {
        decisions: [
          triage(items[0].id, "top", keys[0]),
          triage(items[1].id, "high", keys[1]),
          triage(items[2].id, "medium", keys[2]),
        ],
      }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.results).toEqual(keys.map((clientKey) => ({ clientKey, status: "created" })));

    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(3);

    const prefs = await new CollectionPreferenceItemRepository(db).findByCollection(
      collectionId,
      ownerId,
    );
    expect(prefs.map((p) => p.itemId).sort()).toEqual(items.map((i) => i.id).sort());
  });


  async function prefsSnapshot(db: unknown, collectionId: string, curatorId: string) {
    const rows = await new CollectionPreferenceItemRepository(db as any).findByCollection(
      collectionId,
      curatorId,
    );
    return JSON.stringify(
      rows
        .map((r) => ({ id: r.id, itemId: r.itemId, rankBucket: r.rankBucket, updatedAt: r.updatedAt }))
        .sort((a, b) => (a.itemId < b.itemId ? -1 : 1)),
    );
  }

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("F2 in-batch dedupe: two entries with the same clientKey → 201, created then duplicate, exactly one row", async () => {
    const { db, items, sortSession } = await seedSession();
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const key = ck();
    const res = await postBatch(
      batchReq(sortSession.id, {
        decisions: [triage(items[0].id, "high", key), triage(items[0].id, "top", key)],
      }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.results).toEqual([
      { clientKey: key, status: "created" },
      { clientKey: key, status: "duplicate" },
    ]);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(1);
  });

  it("F2+F13 committed-batch replay → 200, all duplicate, zero rows, ZERO recomputes, no disposition-clear; a fresh entry advances the observable", async () => {
    const { db, collectionId, items, sortSession } = await seedSession(4);
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const unrelated = items[3];
    await new ItemDispositionRepository(db).upsert({
      collectionId,
      curatorId: ownerId,
      itemId: unrelated.id,
      disposition: "deferred",
    });

    const decisions = [
      triage(items[0].id, "top"),
      triage(items[1].id, "high"),
      triage(items[2].id, "low"),
    ];
    const first = await postBatch(
      batchReq(sortSession.id, { decisions }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(first.status).toBe(201);
    const snapshot = await prefsSnapshot(db, collectionId, ownerId);

    await sleep(5);
    const replay = await postBatch(
      batchReq(sortSession.id, { decisions }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(replay.status).toBe(200);
    const replayBody = await replay.json();
    expect(replayBody.results.map((r: { status: string }) => r.status)).toEqual([
      "duplicate",
      "duplicate",
      "duplicate",
    ]);
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(3);
    expect(await prefsSnapshot(db, collectionId, ownerId)).toBe(snapshot);
    expect(
      await new ItemDispositionRepository(db).findByItem(unrelated.id, ownerId),
    ).not.toBeNull();

    await sleep(5);
    const mixed = await postBatch(
      batchReq(sortSession.id, {
        decisions: [decisions[0], triage(items[3].id, "medium")],
      }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(mixed.status).toBe(201);
    const mixedBody = await mixed.json();
    expect(mixedBody.results.map((r: { status: string }) => r.status)).toEqual([
      "duplicate",
      "created",
    ]);
    expect(await prefsSnapshot(db, collectionId, ownerId)).not.toBe(snapshot);
  });

  it("semantic rejection: unknown/foreign items → rejected(unknown_item); valid entry created; rejected itemId's disposition survives", async () => {
    const { db, collectionId, items, sortSession } = await seedSession();
    const foreignCollectionId = await seedBareCollection(ownerId);
    const foreignItem = await new ItemRepository(db).create({
      collectionId: foreignCollectionId,
      name: "Foreign bag",
    });
    await new ItemDispositionRepository(db).upsert({
      collectionId: foreignCollectionId,
      curatorId: ownerId,
      itemId: foreignItem.id,
      disposition: "set_aside",
    });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const keys = [ck(), ck(), ck()];
    const res = await postBatch(
      batchReq(sortSession.id, {
        decisions: [
          triage(items[0].id, "top", keys[0]),
          triage(foreignItem.id, "high", keys[1]),
          {
            type: "pairwise_compare",
            decision: { itemAId: items[0].id, itemBId: generateId("item"), result: "item_a" },
            clientKey: keys[2],
          },
        ],
      }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.results).toEqual([
      { clientKey: keys[0], status: "created" },
      { clientKey: keys[1], status: "rejected", reason: "unknown_item" },
      { clientKey: keys[2], status: "rejected", reason: "unknown_item" },
    ]);
    const events = await new DecisionEventRepository(db).findBySession(sortSession.id);
    expect(events).toHaveLength(1);
    expect(
      await new ItemDispositionRepository(db).findByItem(foreignItem.id, ownerId),
    ).not.toBeNull();

    const snapshot = await prefsSnapshot(db, collectionId, ownerId);
    await sleep(5);
    const allRejected = await postBatch(
      batchReq(sortSession.id, { decisions: [triage(foreignItem.id, "top")] }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(allRejected.status).toBe(200);
    expect(await prefsSnapshot(db, collectionId, ownerId)).toBe(snapshot);
  });

  it("F3 cross-path latest-wins: single→batch resolves to the batch's result, batch→single to the single's", async () => {
    const { db, collectionId, items, sortSession } = await seedSession(2);
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    const prefRepo = new CollectionPreferenceItemRepository(db);
    const singleReq = (itemId: string, result: string) =>
      new Request(`http://localhost/api/sessions/${sortSession.id}/decisions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "triage", decision: { itemId, result }, clientKey: ck() }),
      });

    const itemA = items[0];
    expect(
      (
        await postSingle(singleReq(itemA.id, "low") as any, {
          params: Promise.resolve({ id: sortSession.id }),
        } as any)
      ).status,
    ).toBe(201);
    expect(
      (
        await postBatch(
          batchReq(sortSession.id, { decisions: [triage(itemA.id, "top")] }) as any,
          { params: Promise.resolve({ id: sortSession.id }) } as any,
        )
      ).status,
    ).toBe(201);
    let prefs = await prefRepo.findByCollection(collectionId, ownerId);
    expect(prefs.find((p) => p.itemId === itemA.id)?.rankBucket).toBe("top");

    const itemB = items[1];
    expect(
      (
        await postBatch(
          batchReq(sortSession.id, { decisions: [triage(itemB.id, "high")] }) as any,
          { params: Promise.resolve({ id: sortSession.id }) } as any,
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await postSingle(singleReq(itemB.id, "medium") as any, {
          params: Promise.resolve({ id: sortSession.id }),
        } as any)
      ).status,
    ).toBe(201);
    prefs = await prefRepo.findByCollection(collectionId, ownerId);
    expect(prefs.find((p) => p.itemId === itemB.id)?.rankBucket).toBe("medium");
  });

  it("shared batch timestamp: same item high→top in one batch → one createdAt, recompute resolves to the later entry", async () => {
    const { db, collectionId, items, sortSession } = await seedSession();
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const res = await postBatch(
      batchReq(sortSession.id, {
        decisions: [triage(items[0].id, "high"), triage(items[0].id, "top")],
      }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(201);

    const events = await new DecisionEventRepository(db).findBySession(sortSession.id);
    expect(events).toHaveLength(2);
    expect(events[0].createdAt.getTime()).toBe(events[1].createdAt.getTime());
    const prefs = await new CollectionPreferenceItemRepository(db).findByCollection(
      collectionId,
      ownerId,
    );
    expect(prefs.find((p) => p.itemId === items[0].id)?.rankBucket).toBe("top");
  });

  it("clientKey scope pinned: the same clientKey in two different sessions → created in both (index is per-session)", async () => {
    const { db, items, sortSession } = await seedSession();
    const otherCollectionId = await seedBareCollection(ownerId);
    const otherItem = await new ItemRepository(db).create({
      collectionId: otherCollectionId,
      name: "Other bag",
    });
    const otherSession = await new SessionRepository(db).create({
      collectionId: otherCollectionId,
      curatorId: ownerId,
    });
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const sharedKey = ck();
    const first = await postBatch(
      batchReq(sortSession.id, { decisions: [triage(items[0].id, "top", sharedKey)] }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    const second = await postBatch(
      batchReq(otherSession.id, { decisions: [triage(otherItem.id, "top", sharedKey)] }) as any,
      { params: Promise.resolve({ id: otherSession.id }) } as any,
    );
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect((await first.json()).results[0].status).toBe("created");
    expect((await second.json()).results[0].status).toBe("created");
    expect(await new DecisionEventRepository(db).findBySession(sortSession.id)).toHaveLength(1);
    expect(await new DecisionEventRepository(db).findBySession(otherSession.id)).toHaveLength(1);
  });

  it("advisory lock: the batch path takes the (collection,curator) lock inside its tx", async () => {
    const { collectionId, items, sortSession } = await seedSession();
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const lockSpy = vi.spyOn(txMod, "lockCollectionCurator");

    const res = await postBatch(
      batchReq(sortSession.id, { decisions: [triage(items[0].id, "top")] }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(201);
    expect(lockSpy).toHaveBeenCalledWith(expect.anything(), collectionId, ownerId);
  });


  async function scoreSnapshot(db: unknown, collectionId: string, curatorId: string) {
    const rows = await new CollectionPreferenceItemRepository(db as any).findByCollection(
      collectionId,
      curatorId,
    );
    return JSON.stringify(
      rows
        .map((r) => ({ score: r.score, orderRank: r.orderRank, rankBucket: r.rankBucket }))
        .sort((a, b) => (a.rankBucket < b.rankBucket ? -1 : a.rankBucket > b.rankBucket ? 1 : 0)),
    );
  }

  it("case 1 — usage-only batch → 201 all created, ZERO recomputes, ZERO bringBack (pre-seeded disposition survives)", async () => {
    const { db, collectionId, items, sortSession } = await seedSession(2);
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const seedRes = await postBatch(
      batchReq(sortSession.id, {
        decisions: [triage(items[0].id, "top"), triage(items[1].id, "low")],
      }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(seedRes.status).toBe(201);

    await new ItemDispositionRepository(db).upsert({
      collectionId,
      curatorId: ownerId,
      itemId: items[0].id,
      disposition: "deferred",
    });

    const snapshot = await prefsSnapshot(db, collectionId, ownerId);
    expect(snapshot).not.toBe("[]");

    await sleep(5);
    const keys = [ck(), ck()];
    const res = await postBatch(
      batchReq(sortSession.id, {
        decisions: [usage(items[0].id, "uses", keys[0]), usage(items[1].id, "not_uses", keys[1])],
      }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(201);
    expect((await res.json()).results).toEqual(keys.map((clientKey) => ({ clientKey, status: "created" })));

    expect(await prefsSnapshot(db, collectionId, ownerId)).toBe(snapshot);
    expect(await new ItemDispositionRepository(db).findByItem(items[0].id, ownerId)).not.toBeNull();

    const events = await new DecisionEventRepository(db).findBySession(sortSession.id);
    const derived = deriveUsage(events as any, new Set([items[0].id, items[1].id]));
    expect(derived.get(items[0].id)).toBe("uses");
    expect(derived.get(items[1].id)).toBe("not_uses");
  });

  it("case 2 — mixed usage+triage → exactly one recompute (observable advances), disposition cleared ONLY for the triaged item", async () => {
    const { db, collectionId, items, sortSession } = await seedSession(2);
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    const triagedItem = items[0];
    const usageItem = items[1];

    await postBatch(
      batchReq(sortSession.id, {
        decisions: [triage(triagedItem.id, "top"), triage(usageItem.id, "low")],
      }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );

    for (const itemId of [triagedItem.id, usageItem.id]) {
      await new ItemDispositionRepository(db).upsert({
        collectionId,
        curatorId: ownerId,
        itemId,
        disposition: "deferred",
      });
    }
    const snapshot = await prefsSnapshot(db, collectionId, ownerId);
    expect(snapshot).not.toBe("[]");

    await sleep(5);
    const res = await postBatch(
      batchReq(sortSession.id, {
        decisions: [triage(triagedItem.id, "high"), usage(usageItem.id, "uses")],
      }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(201);
    expect((await res.json()).results.map((r: { status: string }) => r.status)).toEqual([
      "created",
      "created",
    ]);

    expect(await prefsSnapshot(db, collectionId, ownerId)).not.toBe(snapshot);
    expect(await new ItemDispositionRepository(db).findByItem(triagedItem.id, ownerId)).toBeNull();
    expect(await new ItemDispositionRepository(db).findByItem(usageItem.id, ownerId)).not.toBeNull();

    const events = await new DecisionEventRepository(db).findBySession(sortSession.id);
    expect(deriveUsage(events as any, new Set([usageItem.id])).get(usageItem.id)).toBe("uses");
  });

  it("case 3 — triage-all-duplicate + usage-created batch → 201, ZERO recomputes (the duplicates already drove their recompute)", async () => {
    const { db, collectionId, items, sortSession } = await seedSession(2);
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const dupKey = ck();
    const firstRes = await postBatch(
      batchReq(sortSession.id, { decisions: [triage(items[0].id, "top", dupKey)] }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(firstRes.status).toBe(201);
    const snapshot = await prefsSnapshot(db, collectionId, ownerId);
    expect(snapshot).not.toBe("[]");

    await sleep(5);
    const usageKey = ck();
    const res = await postBatch(
      batchReq(sortSession.id, {
        decisions: [triage(items[0].id, "top", dupKey), usage(items[1].id, "uses", usageKey)],
      }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(201);
    expect((await res.json()).results).toEqual([
      { clientKey: dupKey, status: "duplicate" },
      { clientKey: usageKey, status: "created" },
    ]);

    expect(await prefsSnapshot(db, collectionId, ownerId)).toBe(snapshot);
  });

  it("case 4 — recompute-output invariance: usage never perturbs score/orderRank (the regression pin)", async () => {
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    async function runScoring(withUsage: boolean) {
      const { db, collectionId, items, sortSession } = await seedSession(3);
      for (const [i, item] of items.entries()) {
        await db
          .update(itemsTable)
          .set({ createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)) })
          .where(eq(itemsTable.id, item.id));
      }
      await postBatch(
        batchReq(sortSession.id, {
          decisions: [
            triage(items[0].id, "top"),
            triage(items[1].id, "high"),
            triage(items[2].id, "low"),
          ],
        }) as any,
        { params: Promise.resolve({ id: sortSession.id }) } as any,
      );
      if (withUsage) {
        await postBatch(
          batchReq(sortSession.id, {
            decisions: [
              usage(items[0].id, "uses"),
              usage(items[1].id, "not_uses"),
              usage(items[2].id, "uses"),
            ],
          }) as any,
          { params: Promise.resolve({ id: sortSession.id }) } as any,
        );
      }
      await postBatch(
        batchReq(sortSession.id, {
          decisions: [
            triage(items[0].id, "top"),
            triage(items[1].id, "high"),
            triage(items[2].id, "low"),
          ],
        }) as any,
        { params: Promise.resolve({ id: sortSession.id }) } as any,
      );
      return scoreSnapshot(db, collectionId, ownerId);
    }

    const control = await runScoring(false);
    const withUsage = await runScoring(true);
    expect(control).not.toBe("[]");
    expect(withUsage).toBe(control);
  });

  it("case 5 — disposed (live) item usage → created; unknown/foreign/deleted itemId → rejected(unknown_item), others written", async () => {
    const { db, collectionId, items, sortSession } = await seedSession(2);
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });
    const disposedItem = items[0];
    const deletedItem = items[1];

    await new ItemDispositionRepository(db).upsert({
      collectionId,
      curatorId: ownerId,
      itemId: disposedItem.id,
      disposition: "set_aside",
    });
    await db.update(itemsTable).set({ deletedAt: new Date() }).where(eq(itemsTable.id, deletedItem.id));
    const foreignCollectionId = await seedBareCollection(ownerId);
    const foreignItem = await new ItemRepository(db).create({
      collectionId: foreignCollectionId,
      name: "Foreign bag",
    });

    const keys = { disposed: ck(), unknown: ck(), foreign: ck(), deleted: ck() };
    const res = await postBatch(
      batchReq(sortSession.id, {
        decisions: [
          usage(disposedItem.id, "uses", keys.disposed),
          usage(generateId("item"), "uses", keys.unknown),
          usage(foreignItem.id, "not_uses", keys.foreign),
          usage(deletedItem.id, "uses", keys.deleted),
        ],
      }) as any,
      { params: Promise.resolve({ id: sortSession.id }) } as any,
    );
    expect(res.status).toBe(201);
    expect((await res.json()).results).toEqual([
      { clientKey: keys.disposed, status: "created" },
      { clientKey: keys.unknown, status: "rejected", reason: "unknown_item" },
      { clientKey: keys.foreign, status: "rejected", reason: "unknown_item" },
      { clientKey: keys.deleted, status: "rejected", reason: "unknown_item" },
    ]);

    const events = await new DecisionEventRepository(db).findBySession(sortSession.id);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("usage");
    expect((events[0].decision as { itemId: string }).itemId).toBe(disposedItem.id);
    expect(await new ItemDispositionRepository(db).findByItem(disposedItem.id, ownerId)).not.toBeNull();
  });

  it("case 6 — latest-wins via the shared comparator: in-batch monotonic-id tiebreak + cross-batch createdAt, asserted through deriveUsage", async () => {
    mockGetSession.mockResolvedValue({ user: { id: ownerId } });

    const A = await seedSession(1);
    const inBatch = await postBatch(
      batchReq(A.sortSession.id, {
        decisions: [usage(A.items[0].id, "uses"), usage(A.items[0].id, "not_uses")],
      }) as any,
      { params: Promise.resolve({ id: A.sortSession.id }) } as any,
    );
    expect(inBatch.status).toBe(201);
    const eventsA = await new DecisionEventRepository(A.db).findBySession(A.sortSession.id);
    expect(eventsA).toHaveLength(2);
    expect(eventsA[0].createdAt.getTime()).toBe(eventsA[1].createdAt.getTime());
    expect(deriveUsage(eventsA as any, new Set([A.items[0].id])).get(A.items[0].id)).toBe("not_uses");

    const B = await seedSession(1);
    await postBatch(
      batchReq(B.sortSession.id, { decisions: [usage(B.items[0].id, "not_uses")] }) as any,
      { params: Promise.resolve({ id: B.sortSession.id }) } as any,
    );
    await sleep(5);
    await postBatch(
      batchReq(B.sortSession.id, { decisions: [usage(B.items[0].id, "uses")] }) as any,
      { params: Promise.resolve({ id: B.sortSession.id }) } as any,
    );
    const eventsB = await new DecisionEventRepository(B.db).findBySession(B.sortSession.id);
    expect(eventsB).toHaveLength(2);
    expect(deriveUsage(eventsB as any, new Set([B.items[0].id])).get(B.items[0].id)).toBe("uses");
  });
});
