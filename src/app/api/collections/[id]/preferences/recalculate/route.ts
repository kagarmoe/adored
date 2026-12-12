import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { PreferenceController } from "@/server/api/preferences";
import { requireApiCollectionAccess } from "@/server/dal/collection-access";
import { getDb } from "@/lib/db";
import { lockCollectionCurator, withTransaction } from "@/lib/transactions";
import { errorResponse } from "@/server/api/http-errors";

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const user = await requireAuth();
    const db = getDb();
    const access = await requireApiCollectionAccess(db, id, user.id);
    if (access instanceof NextResponse) return access;

    const prefs = await withTransaction(db, async (tx) => {
      await lockCollectionCurator(tx, id, user.id);
      return PreferenceController.fromDb(tx).recalculatePreferences(id, user.id);
    });
    return NextResponse.json({ message: "Preferences recalculated", preferences: prefs });
  } catch (error) {
    return errorResponse(error);
  }
}
