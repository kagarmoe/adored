import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { requireApiCollectionAccess } from "@/server/dal/collection-access";
import { SessionController } from "@/server/api/sessions";
import { errorResponse } from "@/server/api/http-errors";

async function authorizeSession(db: ReturnType<typeof getDb>, sessionId: string, userId: string) {
  const sortSession = await SessionController.fromDb(db).getSessionOrNull(sessionId);
  if (!sortSession) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const access = await requireApiCollectionAccess(db, sortSession.collectionId, userId);
  if (access instanceof NextResponse) return access;
  if (sortSession.curatorId !== userId) {
    return NextResponse.json(
      { error: "You can only access your own sorting session" },
      { status: 403 },
    );
  }
  return { sortSession };
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSession();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = getDb();
  const guard = await authorizeSession(db, id, session.user.id);
  if (guard instanceof NextResponse) return guard;
  return NextResponse.json(guard.sortSession);
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSession();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const db = getDb();
  const guard = await authorizeSession(db, id, session.user.id);
  if (guard instanceof NextResponse) return guard;
  try {
    const result = await SessionController.fromDb(db).updateSession(id, body);
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSession();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = getDb();
  const guard = await authorizeSession(db, id, session.user.id);
  if (guard instanceof NextResponse) return guard;
  await SessionController.fromDb(db).deleteSession(id);
  return NextResponse.json({ message: "Session deleted" });
}
