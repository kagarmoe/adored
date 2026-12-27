import { after, NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { PhotoController } from "@/server/api/photos";
import { prepareVariants } from "@/lib/photo-serving";
import { ItemController } from "@/server/api/items";
import { requireApiCapability } from "@/server/dal/collection-access";
import { generateId } from "@/lib/id";
import { put } from "@vercel/blob";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_ERROR, POOL_ALLOWED_CONTENT_TYPES } from "@/lib/uploads";
import { errorResponse } from "@/server/api/http-errors";

export const MAX_SERVER_UPLOAD_BYTES = MAX_UPLOAD_BYTES;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; itemId: string }> }
) {
  const session = await getSession();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getDb();

  try {
    const { id, itemId } = await params;
    const access = await requireApiCapability(db, id, session.user.id, "photos:write");
    if (access instanceof NextResponse) return access;

    const item = await ItemController.fromDb(db).getItem(itemId);
    if (!item || item.collectionId !== id) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const formData = await req.formData();
    const file = formData.get("file") as File;

    if (!file) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }

    if (!(POOL_ALLOWED_CONTENT_TYPES as readonly string[]).includes(file.type)) {
      return NextResponse.json({ error: "File must be a supported raster image (JPEG, PNG, GIF, or WebP)" }, { status: 400 });
    }

    if (file.size > MAX_SERVER_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: MAX_UPLOAD_ERROR },
        { status: 413 }
      );
    }

    const buffer = await file.arrayBuffer();
    const blobPath = `items/${itemId}/${generateId("photo")}-${file.name}`;

    const blob = await put(blobPath, buffer, {
      access: "private",
      contentType: file.type,
    });

    const photo = await PhotoController.fromDb(db).create({
      itemId,
      collectionId: id,
      blobKey: blob.url,
      filename: file.name,
      mimeType: file.type,
      fileSize: buffer.byteLength,
      uploadedBy: session.user.id,
      isHero: false,
    });
    after(() => prepareVariants(photo));

    return NextResponse.json(photo, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
