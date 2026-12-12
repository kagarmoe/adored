import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { requireApiCollectionAccess } from "@/server/dal/collection-access";
import { SessionController } from "@/server/api/sessions";
import { errorResponse } from "@/server/api/http-errors";

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSession();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = getDb();
  const sortSession = await SessionController.fromDb(db).getSessionIncludingDeletedOrNull(id);
  if (!sortSession) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const access = await requireApiCollectionAccess(db, sortSession.collectionId, session.user.id);
  if (access instanceof NextResponse) return access;
  if (sortSession.curatorId !== session.user.id) {
    return NextResponse.json(
      { error: "You can only restore your own sorting session" },
      { status: 403 },
    );
  }
  try {
    const restored = await SessionController.fromDb(db).restoreSession(id);
    return NextResponse.json(restored);
  } catch (error) {
    return errorResponse(error);
  }
}
