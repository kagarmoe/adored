import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { closeDb, getTestDb, resetDb } from "../../../e2e/fixtures/db";
import { seedBaseline, seedUserRow } from "../../../e2e/fixtures/seed";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { PhotoRepository } from "@/server/repositories/implementations/PhotoRepository";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

describeDb("collection-list pool cue (repo -> DB)", () => {
  let userA: string;
  let userB: string;

  function photoRepo() {
    const { db } = getTestDb();
    return new PhotoRepository(db);
  }

  function itemRepo() {
    const { db } = getTestDb();
    return new ItemRepository(db);
  }

  async function seedCollection(id: string, ownerId: string) {
    const { db } = getTestDb();
    await db.execute(sql`
      INSERT INTO collections (id, owner_id, name, status, created_at, updated_at)
      VALUES (${id}, ${ownerId}, ${`Collection ${id}`}, 'active', now(), now())
    `);
    return id;
  }

  async function seedPhoto(opts: {
    collectionId: string;
    itemId?: string | null;
    blobKey: string;
    deleted?: boolean;
  }) {
    const photo = await photoRepo().create({
      itemId: opts.itemId ?? null,
      collectionId: opts.collectionId,
      blobKey: opts.blobKey,
      filename: `${opts.blobKey}.jpg`,
      mimeType: "image/jpeg",
      fileSize: 1,
      uploadedBy: userA,
      isHero: false,
    });
    if (opts.deleted) await photoRepo().softDelete(photo.id);
    return photo;
  }

  beforeEach(async () => {
    await resetDb();
    userA = await seedBaseline();
    userB = await seedUserRow("pool-cue-other");
  });

  afterAll(async () => {
    await closeDb();
  });

  it("returns a bounded Set of collection ids (aggregate signal, not photo rows)", async () => {
    const colWithPool = await seedCollection("col_cue_pool", userA);
    const colEmpty = await seedCollection("col_cue_empty", userA);
    for (let i = 0; i < 7; i++) {
      await seedPhoto({ collectionId: colWithPool, blobKey: `pool-${i}` });
    }

    const result = await photoRepo().findCollectionIdsWithPooledPhotos([
      colWithPool,
      colEmpty,
    ]);

    expect(result).toBeInstanceOf(Set);
    expect([...result]).toEqual([colWithPool]);
    expect(result.size).toBeLessThanOrEqual(2);
    for (const entry of result) expect(typeof entry).toBe("string");
  });

  it("never reflects another user's pool state, even when that user has pooled photos", async () => {
    const colA = await seedCollection("col_cue_a", userA);
    const colB = await seedCollection("col_cue_b", userB);
    for (let i = 0; i < 5; i++) {
      await seedPhoto({ collectionId: colB, blobKey: `b-pool-${i}` });
    }

    const result = await photoRepo().findCollectionIdsWithPooledPhotos([colA]);

    expect(result.has(colA)).toBe(false);
    expect(result.has(colB)).toBe(false);
    expect(result.size).toBe(0);
  });

  it("only returns ids that were passed in (foreign ids are never surfaced)", async () => {
    const colA = await seedCollection("col_cue_scoped_a", userA);
    const colB = await seedCollection("col_cue_scoped_b", userB);
    await seedPhoto({ collectionId: colA, blobKey: "a-pool" });
    await seedPhoto({ collectionId: colB, blobKey: "b-pool" });

    const result = await photoRepo().findCollectionIdsWithPooledPhotos([colA]);

    expect([...result]).toEqual([colA]);
    expect(result.has(colB)).toBe(false);
  });

  it("excludes a collection whose only pooled photo is soft-deleted", async () => {
    const col = await seedCollection("col_cue_deleted", userA);
    await seedPhoto({ collectionId: col, blobKey: "gone", deleted: true });

    const result = await photoRepo().findCollectionIdsWithPooledPhotos([col]);

    expect(result.has(col)).toBe(false);
  });

  it("excludes a collection whose only photo is assigned to an item (not pooled)", async () => {
    const col = await seedCollection("col_cue_assigned", userA);
    const item = await itemRepo().create({ collectionId: col });
    await seedPhoto({ collectionId: col, itemId: item.id, blobKey: "assigned" });

    const result = await photoRepo().findCollectionIdsWithPooledPhotos([col]);

    expect(result.has(col)).toBe(false);
  });

  it("returns only the pooled-bearing subset across a mixed batch", async () => {
    const pooled = await seedCollection("col_cue_mix_pooled", userA);
    const assignedOnly = await seedCollection("col_cue_mix_assigned", userA);
    const deletedOnly = await seedCollection("col_cue_mix_deleted", userA);
    const empty = await seedCollection("col_cue_mix_empty", userA);

    await seedPhoto({ collectionId: pooled, blobKey: "mix-pool" });
    const item = await itemRepo().create({ collectionId: assignedOnly });
    await seedPhoto({ collectionId: assignedOnly, itemId: item.id, blobKey: "mix-assigned" });
    await seedPhoto({ collectionId: deletedOnly, blobKey: "mix-deleted", deleted: true });

    const result = await photoRepo().findCollectionIdsWithPooledPhotos([
      pooled,
      assignedOnly,
      deletedOnly,
      empty,
    ]);

    expect([...result].sort()).toEqual([pooled]);
  });

  it("returns an empty Set for empty input (no query needed)", async () => {
    const result = await photoRepo().findCollectionIdsWithPooledPhotos([]);
    expect(result).toBeInstanceOf(Set);
    expect(result.size).toBe(0);
  });
});
