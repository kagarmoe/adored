import { NextRequest, NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { decisionEventsTable, itemsTable } from "@/lib/db/schema";
import { generateId } from "@/lib/id";
import { getSession } from "@/lib/auth";
import { withTransaction, lockCollectionCurator } from "@/lib/transactions";
import { requireApiCollectionAccess } from "@/server/dal/collection-access";
import { SessionController } from "@/server/api/sessions";
import { PreferenceController } from "@/server/api/preferences";
import { DispositionController } from "@/server/api/dispositions";

export const runtime = "nodejs";
export const maxDuration = 30;

const DecisionRequestSchema = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("triage"),
      decision: z.object({
        itemId: z.string().min(1),
        result: z.enum(["top", "high", "medium", "low"]),
      }),
    }),
    z.object({
      type: z.literal("pairwise_compare"),
      decision: z.object({
        itemAId: z.string().min(1),
        itemBId: z.string().min(1),
        result: z.enum(["item_a", "item_b", "tie", "skip"]),
      }),
    }),
    z.object({
      type: z.literal("bucket_assign"),
      decision: z.object({
        itemId: z.string().min(1),
        bucket: z.enum(["top", "high", "medium", "low"]),
      }),
    }),
    z.object({
      type: z.literal("usage"),
      decision: z.object({
        itemId: z.string().min(1),
        result: z.enum(["uses", "not_uses"]),
      }),
    }),
  ])
  .and(z.object({ clientKey: z.string().min(1).optional() }));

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
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = DecisionRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const body = parsed.data;
  const clientKey = body.clientKey;

  const liveRows = await db
    .select({ id: itemsTable.id })
    .from(itemsTable)
    .where(
      and(
        eq(itemsTable.collectionId, sortSession.collectionId),
        isNull(itemsTable.deletedAt),
      ),
    );
  const liveItemIds = new Set(liveRows.map((r) => r.id));
  const referencesUnknownItem =
    body.type === "pairwise_compare"
      ? !liveItemIds.has(body.decision.itemAId) || !liveItemIds.has(body.decision.itemBId)
      : !liveItemIds.has(body.decision.itemId);
  if (referencesUnknownItem) {
    return NextResponse.json(
      { error: "Decision references an item not in this collection" },
      { status: 400 },
    );
  }

  try {
    const { event, isNew } = await withTransaction(db, async (tx) => {
      await lockCollectionCurator(tx, sortSession.collectionId, userId);

      const findByClientKey = async () =>
        clientKey
          ? await tx
              .select()
              .from(decisionEventsTable)
              .where(
                and(
                  eq(decisionEventsTable.sessionId, id),
                  eq(decisionEventsTable.clientKey, clientKey),
                ),
              )
              .limit(1)
          : [];

      const existing = await findByClientKey();
      if (existing.length > 0) return { event: existing[0], isNew: false };

      const [inserted] = await tx.insert(decisionEventsTable).values({
        id: generateId("event"),
        sessionId: id,
        type: body.type,
        decision: body.decision,
        clientKey,
      }).returning();

      if (body.type !== "usage") {
        await PreferenceController.fromDb(tx).recalculatePreferences(sortSession.collectionId, userId);
      }

      if (body.type === "triage") {
        await DispositionController.fromDb(tx).bringBack(body.decision.itemId, userId);
      }

      return { event: inserted, isNew: true };
    }, {
      op: "record_decision",
      ctx: { collectionId: sortSession.collectionId, curatorId: userId, sessionId: id },
    });

    return NextResponse.json(event, { status: isNew ? 201 : 200 });
  } catch (error) {
    return NextResponse.json({ error: "Failed to record decision" }, { status: 500 });
  }
}
