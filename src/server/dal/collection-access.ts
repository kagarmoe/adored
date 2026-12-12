import { NextResponse } from "next/server";
import type { Database } from "@/lib/db";
import type { Collection, Item, Invitation, SortResult } from "@/types";
import { CollectionRepository } from "@/server/repositories/implementations/CollectionRepository";
import { MembershipRepository } from "@/server/repositories/implementations/MembershipRepository";
import { ItemRepository } from "@/server/repositories/implementations/ItemRepository";
import { InvitationRepository } from "@/server/repositories/implementations/InvitationRepository";
import { SortResultRepository } from "@/server/repositories/implementations/SortResultRepository";
import {
  CAPABILITIES,
  resolveEffectiveRole,
  roleSatisfies,
} from "./capabilities";
import type { Operation } from "./capabilities";


export async function requireApiCapability(
  db: Database,
  collectionId: string,
  userId: string,
  op: Operation,
): Promise<Collection | NextResponse> {
  const collection = await new CollectionRepository(db).findById(collectionId);
  if (!collection) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const membership = await new MembershipRepository(db).findByUser(userId, collectionId);
  const role = resolveEffectiveRole(collection, membership, userId);
  if (!role) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const required = CAPABILITIES[op];
  if (!roleSatisfies(role, required)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  return collection;
}


export async function requireApiItemCapability(
  db: Database,
  itemId: string,
  userId: string,
  op: Operation,
  opts: { includeDeleted?: boolean } = {},
): Promise<Item | NextResponse> {
  const repo = new ItemRepository(db);
  const item = opts.includeDeleted
    ? await repo.findByIdIncludingDeleted(itemId)
    : await repo.findById(itemId);
  if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const access = await requireApiCapability(db, item.collectionId, userId, op);
  if (access instanceof NextResponse) return access;

  return item;
}

export async function requireApiInvitationCapability(
  db: Database,
  invitationId: string,
  userId: string,
  op: Operation,
): Promise<Invitation | NextResponse> {
  const invitation = await new InvitationRepository(db).findById(invitationId);
  if (!invitation) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const access = await requireApiCapability(db, invitation.collectionId, userId, op);
  if (access instanceof NextResponse) return access;

  return invitation;
}


export async function requireApiCollectionAccess(
  db: Database,
  collectionId: string,
  userId: string,
): Promise<Collection | NextResponse> {
  return requireApiCapability(db, collectionId, userId, "collection:read");
}

export async function requireApiCollectionOwner(
  db: Database,
  collectionId: string,
  userId: string,
): Promise<Collection | NextResponse> {
  return requireApiCapability(db, collectionId, userId, "collection:manage");
}

export async function requireApiResultAccess(
  db: Database,
  resultId: string,
  userId: string,
): Promise<SortResult | NextResponse> {
  const result = await new SortResultRepository(db).findById(resultId);
  if (!result) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const access = await requireApiCollectionAccess(db, result.collectionId, userId);
  if (access instanceof NextResponse) return access;
  if (result.curatorId !== userId) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  return result;
}
