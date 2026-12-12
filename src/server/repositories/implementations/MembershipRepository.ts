import { eq, and } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { membershipsTable, user } from "@/lib/db/schema";
import type { CollectionMembership, MembershipRole } from "@/types";
import { generateId } from "@/lib/id";

export class MembershipRepository {
  constructor(private db: Database) {}

  async create(data: {
    id?: string;
    collectionId: string;
    userId: string;
    role?: "owner" | "curator";
  }): Promise<CollectionMembership> {
    const [mem] = await this.db
      .insert(membershipsTable)
      .values(this.toInsertValues(data))
      .returning();
    return this.mapToMembership(mem);
  }

  async createIfAbsent(data: {
    id?: string;
    collectionId: string;
    userId: string;
    role?: "owner" | "curator";
  }): Promise<CollectionMembership | null> {
    const [mem] = await this.db
      .insert(membershipsTable)
      .values(this.toInsertValues(data))
      .onConflictDoNothing({
        target: [membershipsTable.collectionId, membershipsTable.userId],
      })
      .returning();
    return mem ? this.mapToMembership(mem) : null;
  }

  private toInsertValues(data: {
    id?: string;
    collectionId: string;
    userId: string;
    role?: "owner" | "curator";
  }) {
    return {
      id: data.id || generateId("mem"),
      collectionId: data.collectionId,
      userId: data.userId,
      role: data.role ?? "curator",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }

  async findById(id: string): Promise<CollectionMembership | null> {
    const [mem] = await this.db
      .select()
      .from(membershipsTable)
      .where(eq(membershipsTable.id, id));
    return mem ? this.mapToMembership(mem) : null;
  }

  async findByUser(userId: string, collectionId: string): Promise<CollectionMembership | null> {
    const [mem] = await this.db
      .select()
      .from(membershipsTable)
      .where(
        and(
          eq(membershipsTable.userId, userId),
          eq(membershipsTable.collectionId, collectionId),
        ),
      );
    return mem ? this.mapToMembership(mem) : null;
  }

  async findByCollection(collectionId: string): Promise<CollectionMembership[]> {
    const rows = await this.db
      .select({
        membership: membershipsTable,
        name: user.name,
        email: user.email,
      })
      .from(membershipsTable)
      .leftJoin(user, eq(membershipsTable.userId, user.id))
      .where(eq(membershipsTable.collectionId, collectionId));
    return rows.map((r) => ({
      ...this.mapToMembership(r.membership),
      name: r.name ?? undefined,
      email: r.email ?? undefined,
    }));
  }

  async update(id: string, _data: Partial<CollectionMembership>): Promise<CollectionMembership> {
    const [mem] = await this.db
      .update(membershipsTable)
      .set({ updatedAt: new Date() })
      .where(eq(membershipsTable.id, id))
      .returning();
    return this.mapToMembership(mem);
  }

  async delete(id: string): Promise<void> {
    await this.db.delete(membershipsTable).where(eq(membershipsTable.id, id));
  }

  async deleteByCollection(collectionId: string): Promise<void> {
    await this.db.delete(membershipsTable).where(eq(membershipsTable.collectionId, collectionId));
  }

  async deleteByUser(userId: string): Promise<void> {
    await this.db.delete(membershipsTable).where(eq(membershipsTable.userId, userId));
  }

  private mapToMembership(row: typeof membershipsTable.$inferSelect): CollectionMembership {
    return {
      id: row.id,
      collectionId: row.collectionId,
      userId: row.userId,
      role: row.role as MembershipRole,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
