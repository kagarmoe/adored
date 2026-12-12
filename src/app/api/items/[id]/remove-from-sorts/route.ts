import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { requireApiItemCapability } from "@/server/dal/collection-access";
import { SortResultService } from "@/server/services/SortResultService";
import { errorResponse } from "@/server/api/http-errors";

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const user = await requireAuth();
    const db = getDb();

    const item = await requireApiItemCapability(db, id, user.id, "items:purge", { includeDeleted: true });
    if (item instanceof NextResponse) return item;

    const service = SortResultService.fromDb(db);
    const { removed, remainingInFinalized } =
      await service.removeItemFromDraftResults(item.collectionId, item.id);

    return NextResponse.json({ removed, remainingInFinalized });
  } catch (error) {
    return errorResponse(error);
  }
}
