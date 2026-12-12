import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { requireApiCapability } from "@/server/dal/collection-access";
import { MemberController } from "@/server/api/members";

async function membershipBelongsToCollection(db: ReturnType<typeof getDb>, mid: string, collectionId: string) {
  return (await MemberController.fromDb(db).getByIdForCollection(mid, collectionId)) !== null;
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string; mid: string }> }) {
  const { id, mid } = await params;
  const session = await getSession();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = getDb();
  const access = await requireApiCapability(db, id, session.user.id, "members:read");
  if (access instanceof NextResponse) return access;
  if (!(await membershipBelongsToCollection(db, mid, id))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json(await MemberController.fromDb(db).getMember(mid));
}


export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string; mid: string }> }) {
  const { id, mid } = await params;
  const session = await getSession();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = getDb();
  if (!(await membershipBelongsToCollection(db, mid, id))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const access = await requireApiCapability(db, id, session.user.id, "members:manage");
  if (access instanceof NextResponse) return access;
  await MemberController.fromDb(db).removeMember(mid);
  return NextResponse.json({ message: "Member removed" });
}
