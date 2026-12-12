import { NextRequest, NextResponse } from "next/server";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { decisionEventsTable, itemsTable } from "@/lib/db/schema";
import { generateId } from "@/lib/id";
import { getSession } from "@/lib/auth";
import { withTransaction, lockCollectionCurator } from "@/lib/transactions";
import { requireApiCollectionAccess } from "@/server/dal/collection-access";
import { SessionController } from "@/server/api/sessions";
import { PreferenceController } from "@/server/api/preferences";
import { DispositionController } from "@/server/api/dispositions";
import {
  BatchRequestSchema,
  MAX_BATCH_BYTES,
  type BatchEntry,
  type BatchResult,
} from "@/lib/decision-batch-schema";
import { readJsonWithLimit, BodyTooLargeError } from "@/lib/read-json-with-limit";

export const runtime = "nodejs";
export const maxDuration = 30;

function referencesUnknownItem(entry: BatchEntry, liveItemIds: Set<string>): boolean {
  if (entry.type === "pairwise_compare") {
    return (
      !liveItemIds.has(entry.decision.itemAId) || !liveItemIds.has(entry.decision.itemBId)
    );
  }
  return !liveItemIds.has(entry.decision.itemId);
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSession();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const userId = session.user.id;

  const db = getDb();
  const sortSession = await SessionController.fromDb(db).getSessionOrNull(id);
  if (!sortSession) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const access = await requireApiCollectionAccess(db, sortSession.collectionId, userId);
  if (access instanceof NextResponse) return access;

  if (sortSession.curatorId !== userId) {
    return NextResponse.json(
      { error: "You can only record decisions in your own sorting session" },
      { status: 403 },
    );
  }

  if (sortSession.status !== "active" && sortSession.status !== "paused") {
    return NextResponse.json(
      { error: "This sorting session is no longer in progress" },
      { status: 409 },
    );
  }

  let raw: unknown;
  try {
    raw = await readJsonWithLimit(req, MAX_BATCH_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return NextResponse.json({ error: "Request body too large" }, { status: 413 });
    }
    if (error instanceof SyntaxError) {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    throw error;
  }

  const parsed = BatchRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  try {
    const results = await withTransaction(db, async (tx) => {
      await lockCollectionCurator(tx, sortSession.collectionId, userId);

      const entries = parsed.data.decisions;

      const liveRows = await tx
        .select({ id: itemsTable.id })
        .from(itemsTable)
        .where(
          and(
            eq(itemsTable.collectionId, sortSession.collectionId),
            isNull(itemsTable.deletedAt),
          ),
        );
      const liveItemIds = new Set(liveRows.map((r) => r.id));

      const existingRows = await tx
        .select({ clientKey: decisionEventsTable.clientKey })
        .from(decisionEventsTable)
        .where(
          and(
            eq(decisionEventsTable.sessionId, id),
            inArray(
              decisionEventsTable.clientKey,
              entries.map((e) => e.clientKey),
            ),
          ),
        );
      const committedKeys = new Set(existingRows.map((r) => r.clientKey));

      const seenKeys = new Set<string>();
      const insertedTriagedItemIds = new Set<string>();
      let insertedScoringCount = 0;
      const results: BatchResult[] = [];

      for (const entry of entries) {
        if (referencesUnknownItem(entry, liveItemIds)) {
          results.push({ clientKey: entry.clientKey, status: "rejected", reason: "unknown_item" });
          continue;
        }
        if (committedKeys.has(entry.clientKey) || seenKeys.has(entry.clientKey)) {
          results.push({ clientKey: entry.clientKey, status: "duplicate" });
          continue;
        }
        seenKeys.add(entry.clientKey);
        const inserted = await tx
          .insert(decisionEventsTable)
          .values({
            id: generateId("event"),
            sessionId: id,
            type: entry.type,
            decision: entry.decision,
            clientKey: entry.clientKey,
          })
          .onConflictDoNothing({
            target: [decisionEventsTable.sessionId, decisionEventsTable.clientKey],
            where: sql`${decisionEventsTable.clientKey} is not null`,
          })
          .returning({ id: decisionEventsTable.id });
        if (inserted.length === 0) {
          results.push({ clientKey: entry.clientKey, status: "duplicate" });
          continue;
        }
        if (entry.type !== "usage") insertedScoringCount++;
        if (entry.type === "triage") insertedTriagedItemIds.add(entry.decision.itemId);
        results.push({ clientKey: entry.clientKey, status: "created" });
      }

      if (insertedScoringCount > 0) {
        await PreferenceController.fromDb(tx).recalculatePreferences(
          sortSession.collectionId,
          userId,
        );

        for (const itemId of insertedTriagedItemIds) {
          await DispositionController.fromDb(tx).bringBack(itemId, userId);
        }
      }

      return results;
    }, {
      op: "record_decision_batch",
      ctx: { collectionId: sortSession.collectionId, curatorId: userId, sessionId: id },
    });

    const counts = { created: 0, duplicate: 0, rejected: 0 };
    for (const r of results) counts[r.status]++;

    return NextResponse.json({ results }, { status: counts.created > 0 ? 201 : 200 });
  } catch (error) {
    return NextResponse.json(
      { error: "Failed to record decisions" },
      { status: 500 },
    );
  }
}
