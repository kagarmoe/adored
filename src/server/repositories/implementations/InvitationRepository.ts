import { eq, and } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { invitationsTable } from "@/lib/db/schema";
import type { Invitation, InvitationStatus } from "@/types";
import { generateId } from "@/lib/id";

export class InvitationRepository {
  constructor(private db: Database) {}

  async create(data: {
    id?: string;
    collectionId: string;
    email: string;
    token: string;
  }): Promise<Invitation> {
    const id = data.id || generateId("inv");
    const [inv] = await this.db
      .insert(invitationsTable)
      .values({
        id,
        collectionId: data.collectionId,
        email: data.email,
        token: data.token,
        status: "pending",
        createdAt: new Date(),
        updatedAt: new Date(),
        acceptedAt: null,
      })
      .returning();
    return this.mapToInvitation(inv);
  }

  async findById(id: string): Promise<Invitation | null> {
    const [inv] = await this.db
      .select()
      .from(invitationsTable)
      .where(eq(invitationsTable.id, id));
    return inv ? this.mapToInvitation(inv) : null;
  }

  async findByToken(token: string): Promise<Invitation | null> {
    const [inv] = await this.db
      .select()
      .from(invitationsTable)
      .where(eq(invitationsTable.token, token));
    return inv ? this.mapToInvitation(inv) : null;
  }

  async findByCollection(collectionId: string): Promise<Invitation[]> {
    const invs = await this.db
      .select()
      .from(invitationsTable)
      .where(eq(invitationsTable.collectionId, collectionId));
    return invs.map((i) => this.mapToInvitation(i));
  }

  async findByEmail(email: string, collectionId: string): Promise<Invitation | null> {
    const [inv] = await this.db
      .select()
      .from(invitationsTable)
      .where(
        and(eq(invitationsTable.email, email), eq(invitationsTable.collectionId, collectionId)),
      );
    return inv ? this.mapToInvitation(inv) : null;
  }

  async update(id: string, data: Partial<Invitation>): Promise<Invitation> {
    const [inv] = await this.db
      .update(invitationsTable)
      .set({
        ...(data.status !== undefined && { status: data.status }),
        ...(data.acceptedAt !== undefined && { acceptedAt: data.acceptedAt }),
        updatedAt: new Date(),
      })
      .where(eq(invitationsTable.id, id))
      .returning();
    return this.mapToInvitation(inv);
  }

  async delete(id: string): Promise<void> {
    await this.db.delete(invitationsTable).where(eq(invitationsTable.id, id));
  }

  async deleteByCollection(collectionId: string): Promise<void> {
    await this.db.delete(invitationsTable).where(eq(invitationsTable.collectionId, collectionId));
  }

  async scrubEmail(oldEmail: string, tombstone: string): Promise<number> {
    const rows = await this.db
      .update(invitationsTable)
      .set({ email: tombstone, updatedAt: new Date() })
      .where(eq(invitationsTable.email, oldEmail))
      .returning({ id: invitationsTable.id });
    return rows.length;
  }

  private mapToInvitation(row: typeof invitationsTable.$inferSelect): Invitation {
    return {
      id: row.id,
      collectionId: row.collectionId,
      email: row.email,
      token: row.token,
      status: row.status as InvitationStatus,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      acceptedAt: row.acceptedAt,
    };
  }
}
