import { eq, isNull, and, or, ne, exists, asc, desc } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { collectionsTable, membershipsTable } from "@/lib/db/schema";
import type { Collection, CollectionStatus } from "@/types";
import { slugifyName, RESERVED_COLLECTION_SLUGS } from "@/lib/collections/slug";
import { allocateWithRetry } from "../allocateWithRetry";
import { isUniqueViolation } from "../pg-conflict";

export class CollectionRepository {
  constructor(private db: Database) {}

  async create(data: {
    id: string;
    ownerId: string;
    name: string;
    description?: string;
  }): Promise<Collection> {
    return allocateWithRetry(async () => {
      const slug = await this.generateUniqueSlug(data.name);
      const [collection] = await this.db
        .insert(collectionsTable)
        .values({
          id: data.id,
          ownerId: data.ownerId,
          name: data.name,
          slug,
          description: data.description || null,
          status: "active",
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        })
        .returning();
      return this.mapToCollection(collection);
    }, isSlugConflict);
  }

  async findById(id: string): Promise<Collection | null> {
    const [collection] = await this.db
      .select()
      .from(collectionsTable)
      .where(and(eq(collectionsTable.id, id), isNull(collectionsTable.deletedAt)));
    return collection ? this.mapToCollection(collection) : null;
  }

  async findBySlug(slug: string): Promise<Collection | null> {
    const [collection] = await this.db
      .select()
      .from(collectionsTable)
      .where(and(eq(collectionsTable.slug, slug), isNull(collectionsTable.deletedAt)));
    return collection ? this.mapToCollection(collection) : null;
  }

  async findByOwner(ownerId: string): Promise<Collection[]> {
    const collections = await this.db
      .select()
      .from(collectionsTable)
      .where(and(eq(collectionsTable.ownerId, ownerId), isNull(collectionsTable.deletedAt)));
    return collections.map((c) => this.mapToCollection(c));
  }

  async findByOwnerOrMember(userId: string): Promise<Collection[]> {
    const rows = await this.db
      .select()
      .from(collectionsTable)
      .where(
        and(
          isNull(collectionsTable.deletedAt),
          or(
            eq(collectionsTable.ownerId, userId),
            exists(
              this.db
                .select({ one: membershipsTable.id })
                .from(membershipsTable)
                .where(
                  and(
                    eq(membershipsTable.collectionId, collectionsTable.id),
                    eq(membershipsTable.userId, userId),
                  ),
                ),
            ),
          ),
        ),
      )
      .orderBy(desc(collectionsTable.createdAt), asc(collectionsTable.id));
    const byId = new Map<string, Collection>();
    for (const row of rows) {
      if (!byId.has(row.id)) byId.set(row.id, this.mapToCollection(row));
    }
    return [...byId.values()];
  }

  async findByOwnerIncludingDeleted(ownerId: string): Promise<Collection[]> {
    const collections = await this.db
      .select()
      .from(collectionsTable)
      .where(eq(collectionsTable.ownerId, ownerId));
    return collections.map((c) => this.mapToCollection(c));
  }

  async update(
    id: string,
    data: Partial<Omit<Collection, "id" | "createdAt" | "slug">>,
  ): Promise<Collection> {
    const renaming = data.name !== undefined;
    return allocateWithRetry(
      async () => {
        const newSlug = renaming ? await this.generateUniqueSlug(data.name!, id) : undefined;
        const [collection] = await this.db
          .update(collectionsTable)
          .set({
            ...data,
            ...(newSlug !== undefined ? { slug: newSlug } : {}),
            updatedAt: new Date(),
          })
          .where(eq(collectionsTable.id, id))
          .returning();
        return this.mapToCollection(collection);
      },
      (error) => renaming && isSlugConflict(error),
    );
  }

  async softDelete(id: string): Promise<Collection> {
    const [collection] = await this.db
      .update(collectionsTable)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(collectionsTable.id, id))
      .returning();
    return this.mapToCollection(collection);
  }

  async findByIdIncludingDeleted(id: string): Promise<Collection | null> {
    const [collection] = await this.db
      .select()
      .from(collectionsTable)
      .where(eq(collectionsTable.id, id));
    return collection ? this.mapToCollection(collection) : null;
  }

  async hardDelete(id: string): Promise<void> {
    await this.db.delete(collectionsTable).where(eq(collectionsTable.id, id));
  }

  /**
   * First free value among `base`, `base-2`, `base-3`, … where "free" means not
   * reserved and not present in ANY row (incl. soft-deleted, which still hold
   * their slug in the unique index) other than `excludeId` (the row being
   * renamed). Empty-slugifiable names get a random fallback base.
   */
  private async generateUniqueSlug(name: string, excludeId?: string): Promise<string> {
    const base = slugifyName(name) || randomSlug();
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? base : `${base}-${n}`;
      if (RESERVED_COLLECTION_SLUGS.has(candidate)) continue;
      const where = excludeId
        ? and(eq(collectionsTable.slug, candidate), ne(collectionsTable.id, excludeId))
        : eq(collectionsTable.slug, candidate);
      const [row] = await this.db
        .select({ id: collectionsTable.id })
        .from(collectionsTable)
        .where(where);
      if (!row) return candidate;
    }
  }

  private mapToCollection(row: typeof collectionsTable.$inferSelect): Collection {
    return {
      id: row.id,
      ownerId: row.ownerId,
      name: row.name,
      slug: row.slug,
      description: row.description,
      status: row.status as CollectionStatus,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deletedAt: row.deletedAt,
    };
  }
}

/** Crockford-base32 (no I/L/O/U), lowercased, 6 chars. */
function randomSlug(): string {
  const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

function isSlugConflict(error: unknown): boolean {
  return isUniqueViolation(error, "collections_slug_unique");
}
