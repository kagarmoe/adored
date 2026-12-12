// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { closeDb, getTestDb, resetDb, TEST_DATABASE_URL } from "../../../e2e/fixtures/db";
import { seedBaseline, seedBareCollection, seedUserRow } from "../../../e2e/fixtures/seed";
import { mockAuth } from "../../../e2e/fixtures/mock-auth";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { MembershipRepository } from "@/server/repositories/implementations/MembershipRepository";
import { ItemPurgeService } from "@/server/services/ItemPurgeService";
import { CollectionPurgeService } from "@/server/services/CollectionPurgeService";
import { CollectionRepository } from "@/server/repositories/implementations/CollectionRepository";
import { AccountDeletionService } from "@/server/services/AccountDeletionService";
import { SortResultService } from "@/server/services/SortResultService";
import { SortResultRepository } from "@/server/repositories/implementations/SortResultRepository";

const { mockBlobDel, mockGetSession } = vi.hoisted(() => ({
  mockBlobDel: vi.fn(),
  mockGetSession: vi.fn(),
}));
vi.mock("@vercel/blob", () => ({ del: mockBlobDel }));
vi.mock("@/lib/photo-variants", () => ({
  deleteVariants: vi.fn().mockResolvedValue(undefined),
  variantPrefix: (id: string) => `variants/${id}/`,
}));
vi.mock("@/lib/auth", () => mockAuth(mockGetSession));
vi.mock("@/lib/db", () => ({ getDb: () => getTestDb().db }));

import { POST as postRecalculate } from "@/app/api/collections/[id]/preferences/recalculate/route";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

function extraClient() {
  return postgres(TEST_DATABASE_URL, { max: 1 });
}

describeDb("purge serializes against recompute on the writers' advisory lock — purses-7x7m", () => {
  let ownerId: string;
  let memberId: string;
  let collectionId: string;
  let holder: ReturnType<typeof postgres>;
  let probe: ReturnType<typeof postgres>;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    mockBlobDel.mockResolvedValue(undefined);
    ownerId = await seedBaseline();
    memberId = await seedUserRow("collaborator");
    collectionId = await seedBareCollection(ownerId);
    await new MembershipRepository(getTestDb().db).create({
      collectionId,
      userId: memberId,
      role: "curator",
    });
    holder = extraClient();
    probe = extraClient();
  });

  afterEach(async () => {
    await holder.end({ timeout: 5 });
    await probe.end({ timeout: 5 });
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await closeDb();
  });

  /** Hold the writer's real lock for the MEMBER curator, as an in-flight recompute does. */
  async function holdWriterLock(): Promise<void> {
    await holder.unsafe("BEGIN");
    await holder`select pg_advisory_xact_lock(hashtext(${collectionId}), hashtext(${memberId}))`;
  }

  async function itemCount(): Promise<number> {
    const rows = await probe<{ n: number }[]>`
      select count(*)::int as n from items where collection_id = ${collectionId}`;
    return rows[0].n;
  }

  it("ItemPurgeService.purge blocks while a curator's recompute holds the lock, then completes", async () => {
    const { db } = getTestDb();
    const item = await new ItemRepository(db).create({ collectionId, name: "Doomed bag" });

    await holdWriterLock();

    const purged = ItemPurgeService.fromDb(db)
      .purge(item, ownerId)
      .then(() => "done" as const);

    await new Promise((r) => setTimeout(r, 750));
    expect(await itemCount()).toBe(1);

    await holder.unsafe("COMMIT");
    await expect(purged).resolves.toBe("done");
    expect(await itemCount()).toBe(0);
  }, 20_000);

  it("CollectionPurgeService.purge blocks on the same lock, then completes", async () => {
    const { db } = getTestDb();
    await new ItemRepository(db).create({ collectionId, name: "Doomed bag" });
    const collection = await new CollectionRepository(db).findById(collectionId);

    await holdWriterLock();

    const purged = new CollectionPurgeService(db)
      .purge(collection!, ownerId)
      .then(() => "done" as const);

    await new Promise((r) => setTimeout(r, 750));
    expect(await itemCount()).toBe(1);

    await holder.unsafe("COMMIT");
    await expect(purged).resolves.toBe("done");
    expect(await itemCount()).toBe(0);
  }, 20_000);

  it("POST /collections/[id]/preferences/recalculate blocks on the purge's lock", async () => {
    mockGetSession.mockResolvedValue({ user: { id: memberId } });
    await new ItemRepository(getTestDb().db).create({ collectionId, name: "Contested bag" });

    await holdWriterLock();

    let settled = false;
    const res = postRecalculate(
      new Request(`http://localhost/api/collections/${collectionId}/preferences/recalculate`, {
        method: "POST",
      }) as never,
      { params: Promise.resolve({ id: collectionId }) },
    ).then((r) => {
      settled = true;
      return r;
    });

    await new Promise((r) => setTimeout(r, 750));
    expect(settled).toBe(false);

    await holder.unsafe("COMMIT");
    expect((await res).status).toBe(200);
  }, 20_000);
});

describeDb("account deletion and share creation serialize on the member's curator lock — purses-w7ss.18", () => {
  let ownerId: string;
  let memberId: string;
  let collectionIds: string[];
  let holder: ReturnType<typeof postgres>;
  let probe: ReturnType<typeof postgres>;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    mockBlobDel.mockResolvedValue(undefined);
    ownerId = await seedBaseline();
    memberId = await seedUserRow("collaborator");
    collectionIds = [await seedBareCollection(ownerId), await seedBareCollection(ownerId)];
    for (const collectionId of collectionIds) {
      await new MembershipRepository(getTestDb().db).create({ collectionId, userId: memberId, role: "curator" });
    }
    holder = extraClient();
    probe = extraClient();
  });

  afterEach(async () => {
    await holder.end({ timeout: 5 });
    await probe.end({ timeout: 5 });
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await closeDb();
  });

  /** The collection lockCuratorMemberships locks LAST (largest hashtext): holding it proves every membership is locked. */
  async function lastLockedCollection(): Promise<string> {
    const rows = await probe<{ id: string }[]>`
      select id from collections where id in ${probe(collectionIds)} order by hashtext(id) desc limit 1`;
    return rows[0].id;
  }

  /** Hold the writer's real lock for the MEMBER curator in one collection, as an in-flight pin does. */
  async function holdWriterLock(collectionId: string): Promise<void> {
    await holder.unsafe("BEGIN");
    await holder`select pg_advisory_xact_lock(hashtext(${collectionId}), hashtext(${memberId}))`;
  }

  async function membershipCount(): Promise<number> {
    const rows = await probe<{ n: number }[]>`
      select count(*)::int as n from memberships where user_id = ${memberId}`;
    return rows[0].n;
  }

  it("AccountDeletionService waits on the member's writer lock in every borrowed collection before erasing, then completes", async () => {
    const { db } = getTestDb();
    await holdWriterLock(await lastLockedCollection());

    const deleted = new AccountDeletionService(db)
      .deleteCurrentUser(memberId)
      .then(() => "done" as const);

    await new Promise((r) => setTimeout(r, 750));
    expect(await membershipCount()).toBe(2);

    await holder.unsafe("COMMIT");
    await expect(deleted).resolves.toBe("done");
    expect(await membershipCount()).toBe(0);
  }, 20_000);

  it("SortResultService.createShare waits on its result's curator lock, then inserts the share", async () => {
    const { db } = getTestDb();
    const [collectionId] = collectionIds;
    const result = await new SortResultRepository(db).insertWithNumber({
      collectionId, curatorId: memberId, name: "Spring sort", status: "finalized", number: 1,
    });
    await holdWriterLock(collectionId);

    const created = SortResultService.fromDb(db).createShare(result.id);

    await new Promise((r) => setTimeout(r, 750));
    const before = await probe<{ n: number }[]>`
      select count(*)::int as n from sort_result_shares where sort_result_id = ${result.id}`;
    expect(before[0].n).toBe(0);

    await holder.unsafe("COMMIT");
    const share = await created;
    expect(share?.sortResultId).toBe(result.id);
    expect(share?.shareToken).toMatch(/^[0-9a-f]{64}$/);
    const after = await probe<{ n: number }[]>`
      select count(*)::int as n from sort_result_shares where sort_result_id = ${result.id}`;
    expect(after[0].n).toBe(1);
  }, 20_000);
});
