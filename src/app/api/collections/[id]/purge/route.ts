import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { CollectionController } from "@/server/api/collections";
import { CollectionPurgeService } from "@/server/services/CollectionPurgeService";
import { errorResponse } from "@/server/api/http-errors";

const ConfirmSchema = z.object({ confirm: z.string() });

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const user = await requireAuth();
    const db = getDb();

    const collection = await CollectionController.fromDb(db).getIncludingDeleted(id);
    if (!collection) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    if (collection.ownerId !== user.id) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = ConfirmSchema.safeParse(body);
    if (!parsed.success || parsed.data.confirm !== collection.name) {
      return NextResponse.json(
        { error: "Type the collection name to confirm" },
        { status: 400 },
      );
    }

    await new CollectionPurgeService(db).purge(collection, user.id);
    return NextResponse.json({ message: "Collection purged" });
  } catch (error) {
    return errorResponse(error);
  }
}
