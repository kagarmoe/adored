import type { Database } from "@/lib/db";
import type { Photo } from "@/types";
import { photosTable } from "@/lib/db/schema";
import { eq, and, isNull, isNotNull, asc, desc, inArray, sql } from "drizzle-orm";
import { generateId } from "@/lib/id";

export class PhotoRepository {
  constructor(private db: Database) {}

  async create(
    data: Omit<Photo, "id" | "createdAt" | "updatedAt" | "deletedAt" | "rotation"> & {
      rotation?: number;
    }
  ): Promise<Photo> {
    const id = generateId("photo");
    const now = new Date();

    const [photo] = await this.db
      .insert(photosTable)
      .values({
        id,
        itemId: data.itemId,
        collectionId: data.collectionId,
        blobKey: data.blobKey,
        filename: data.filename,
        mimeType: data.mimeType,
        fileSize: data.fileSize,
        uploadedBy: data.uploadedBy,
        isHero: data.isHero,
        rotation: data.rotation ?? 0,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      })
      .returning();

    return this.mapToPhoto(photo);
  }

  async findById(id: string): Promise<Photo | null> {
    const photos = await this.db
      .select()
      .from(photosTable)
      .where(and(eq(photosTable.id, id), isNull(photosTable.deletedAt)));

    return photos.length > 0 ? this.mapToPhoto(photos[0]) : null;
  }

  async findByIds(collectionId: string, photoIds: string[]): Promise<Photo[]> {
    if (photoIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(photosTable)
      .where(
        and(
          eq(photosTable.collectionId, collectionId),
          inArray(photosTable.id, photoIds),
          isNull(photosTable.deletedAt),
        ),
      );
    return rows.map((r) => this.mapToPhoto(r));
  }

  async findByItem(itemId: string): Promise<Photo[]> {
    const photos = await this.db
      .select()
      .from(photosTable)
      .where(and(eq(photosTable.itemId, itemId), isNull(photosTable.deletedAt)));

    return photos.map((p) => this.mapToPhoto(p));
  }

  async findCoverPhotosByItemIds(itemIds: string[]): Promise<Map<string, Photo>> {
    if (itemIds.length === 0) return new Map();
    const rows = await this.db
      .selectDistinctOn([photosTable.itemId])
      .from(photosTable)
      .where(and(inArray(photosTable.itemId, itemIds), isNull(photosTable.deletedAt)))
      .orderBy(photosTable.itemId, desc(photosTable.isHero), asc(photosTable.createdAt), asc(photosTable.id));
    return new Map(rows.map((r) => [r.itemId as string, this.mapToPhoto(r)]));
  }

  async findCoverPhotosByCollectionIds(collectionIds: string[]): Promise<Map<string, Photo>> {
    if (collectionIds.length === 0) return new Map();
    const rows = await this.db
      .selectDistinctOn([photosTable.collectionId])
      .from(photosTable)
      .where(
        and(
          inArray(photosTable.collectionId, collectionIds),
          isNotNull(photosTable.itemId),
          isNull(photosTable.deletedAt),
        ),
      )
      .orderBy(photosTable.collectionId, desc(photosTable.isHero), asc(photosTable.createdAt), asc(photosTable.id));
    return new Map(rows.map((r) => [r.collectionId, this.mapToPhoto(r)]));
  }

  async findCollectionIdsWithPooledPhotos(collectionIds: string[]): Promise<Set<string>> {
    if (collectionIds.length === 0) return new Set();
    const rows = await this.db
      .selectDistinct({ collectionId: photosTable.collectionId })
      .from(photosTable)
      .where(
        and(
          inArray(photosTable.collectionId, collectionIds),
          isNull(photosTable.itemId),
          isNull(photosTable.deletedAt),
        ),
      );
    return new Set(rows.map((r) => r.collectionId));
  }

  async findPoolByCollection(collectionId: string, limit?: number): Promise<Photo[]> {
    const base = this.db
      .select()
      .from(photosTable)
      .where(
        and(
          eq(photosTable.collectionId, collectionId),
          isNull(photosTable.itemId),
          isNull(photosTable.deletedAt),
        ),
      )
      .orderBy(asc(photosTable.createdAt), asc(photosTable.id));
    const photos = limit === undefined ? await base : await base.limit(limit);
    return photos.map((p) => this.mapToPhoto(p));
  }

  async update(id: string, data: Partial<Omit<Photo, "id" | "createdAt">>): Promise<Photo> {
    const now = new Date();

    const [photo] = await this.db
      .update(photosTable)
      .set({
        ...data,
        updatedAt: now,
      })
      .where(and(eq(photosTable.id, id), isNull(photosTable.deletedAt)))
      .returning();

    return this.mapToPhoto(photo);
  }

  async softDelete(id: string): Promise<Photo> {
    const now = new Date();
    const [photo] = await this.db
      .update(photosTable)
      .set({
        deletedAt: now,
        updatedAt: now,
      })
      .where(eq(photosTable.id, id))
      .returning();

    return this.mapToPhoto(photo);
  }

  async clearHeroPhotos(itemId: string): Promise<void> {
    const now = new Date();
    await this.db
      .update(photosTable)
      .set({
        isHero: false,
        updatedAt: now,
      })
      .where(and(eq(photosTable.itemId, itemId), eq(photosTable.isHero, true)));
  }

  async delete(id: string): Promise<void> {
    await this.softDelete(id);
  }

  async setHero(photoId: string, itemId: string): Promise<Photo> {
    await this.clearHeroPhotos(itemId);
    return this.update(photoId, { isHero: true });
  }

  async assignPooledPhotosToItem(
    collectionId: string,
    photoIds: string[],
    itemId: string,
    heroPhotoId: string,
  ): Promise<number> {
    if (photoIds.length === 0) return 0;
    const now = new Date();
    const rows = await this.db
      .update(photosTable)
      .set({
        itemId,
        isHero: sql<boolean>`(${photosTable.id} = ${heroPhotoId})`,
        updatedAt: now,
      })
      .where(
        and(
          eq(photosTable.collectionId, collectionId),
          inArray(photosTable.id, photoIds),
          isNull(photosTable.itemId),
          isNull(photosTable.deletedAt),
        ),
      )
      .returning({ id: photosTable.id });
    return rows.length;
  }

  async countAvailablePooled(collectionId: string, photoIds: string[]): Promise<number> {
    if (photoIds.length === 0) return 0;
    const rows = await this.db
      .select({ id: photosTable.id })
      .from(photosTable)
      .where(
        and(
          eq(photosTable.collectionId, collectionId),
          inArray(photosTable.id, photoIds),
          isNull(photosTable.itemId),
          isNull(photosTable.deletedAt),
        ),
      );
    return rows.length;
  }

  async reassignPhotos(
    collectionId: string,
    photoIds: string[],
    targetItemId: string | null,
    heroPhotoId: string | null,
  ): Promise<number> {
    if (photoIds.length === 0) return 0;
    const rows = await this.db
      .update(photosTable)
      .set({
        itemId: targetItemId,
        isHero: heroPhotoId
          ? sql<boolean>`(${photosTable.id} = ${heroPhotoId})`
          : sql<boolean>`false`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(photosTable.collectionId, collectionId),
          inArray(photosTable.id, photoIds),
          isNull(photosTable.deletedAt),
        ),
      )
      .returning({ id: photosTable.id });
    return rows.length;
  }

  async unassignAllFromItem(itemId: string): Promise<number> {
    const rows = await this.db
      .update(photosTable)
      .set({ itemId: null, isHero: false, updatedAt: new Date() })
      .where(and(eq(photosTable.itemId, itemId), isNull(photosTable.deletedAt)))
      .returning({ id: photosTable.id });
    return rows.length;
  }

  async hardDeleteByItem(itemId: string): Promise<{ id: string; blobKey: string }[]> {
    return this.db
      .delete(photosTable)
      .where(eq(photosTable.itemId, itemId))
      .returning({ id: photosTable.id, blobKey: photosTable.blobKey });
  }

  async hardDeleteByCollection(collectionId: string): Promise<string[]> {
    const rows = await this.db
      .delete(photosTable)
      .where(eq(photosTable.collectionId, collectionId))
      .returning({ blobKey: photosTable.blobKey });
    return rows.map((r) => r.blobKey);
  }

  async scrubUploader(userId: string, tombstone: string): Promise<number> {
    const rows = await this.db
      .update(photosTable)
      .set({ uploadedBy: tombstone, updatedAt: new Date() })
      .where(eq(photosTable.uploadedBy, userId))
      .returning({ id: photosTable.id });
    return rows.length;
  }

  private mapToPhoto(row: typeof photosTable.$inferSelect): Photo {
    return {
      id: row.id,
      itemId: row.itemId,
      collectionId: row.collectionId,
      blobKey: row.blobKey,
      filename: row.filename,
      mimeType: row.mimeType,
      fileSize: row.fileSize,
      uploadedBy: row.uploadedBy,
      isHero: row.isHero,
      rotation: row.rotation,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deletedAt: row.deletedAt,
    };
  }
}
