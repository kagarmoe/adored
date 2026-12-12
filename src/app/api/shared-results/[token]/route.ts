import { NextRequest, NextResponse } from "next/server";
import { ShareController } from "@/server/api/shares";
import { getDb } from "@/lib/db";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await params;
    const db = getDb();
    const share = await ShareController.fromDb(db).viewSharedResult(token);
    return NextResponse.json(share);
  } catch (error) {
    console.error("shared-results view failed", error);
    return NextResponse.json(
      { error: "That shared result isn't available." },
      { status: 404 }
    );
  }
}
