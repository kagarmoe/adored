import { describe, expect, it } from "vitest";
import { deleteRefusal, findOrphans, type BlobEntry, type PhotoRow } from "./blob-orphans";

const HOST = "https://store.public.blob.vercel-storage.com";
const now = new Date("2026-07-11T12:00:00Z");
const old = new Date("2026-07-01T12:00:00Z");
const recent = new Date("2026-07-11T11:50:00Z");

const photos: PhotoRow[] = [
  { id: "photo-live", collectionId: "coll-1", blobKey: `${HOST}/photos/live.jpg` },
];

function blob(pathname: string, uploadedAt = old): BlobEntry {
  return { pathname, url: `${HOST}/${pathname}`, size: 100, uploadedAt };
}

describe("findOrphans", () => {
  it("classifies originals and variants against the live photo rows", () => {
    const orphans = findOrphans(
      [
        blob("photos/live.jpg"),
        blob("photos/gone.jpg"),
        blob("variants/coll-1/photo-live/w640-v1.webp"),
        blob("variants/coll-1/photo-purged/w640-v1.webp"),
      ],
      photos,
      now,
    );

    expect(orphans.map((b) => b.pathname).sort()).toEqual([
      "photos/gone.jpg",
      "variants/coll-1/photo-purged/w640-v1.webp",
    ]);
  });

  it("never flags a blob uploaded inside the grace window (an in-flight upload has no row yet)", () => {
    const inFlight = blob("photos/uploading.jpg", recent);

    expect(findOrphans([inFlight], photos, now)).toEqual([]);
  });

  it("does not let a photo id under the WRONG collection launder a variant", () => {
    const orphans = findOrphans([blob("variants/coll-2/photo-live/w640-v1.webp")], photos, now);

    expect(orphans.map((b) => b.pathname)).toEqual(["variants/coll-2/photo-live/w640-v1.webp"]);
  });
});

describe("deleteRefusal", () => {
  it("refuses to delete when the DB returned no photo rows at all", () => {
    expect(deleteRefusal({ blobs: 500, photos: 0, orphans: 500 }, false)).toMatch(/no photo rows/i);
  });

  it("refuses when the orphans are an implausible share of the store", () => {
    expect(deleteRefusal({ blobs: 100, photos: 3, orphans: 60 }, false)).toMatch(/60 of 100/);
  });

  it("allows a plausible sweep", () => {
    expect(deleteRefusal({ blobs: 100, photos: 90, orphans: 5 }, false)).toBeNull();
  });

  it("lets --force override both refusals", () => {
    expect(deleteRefusal({ blobs: 500, photos: 0, orphans: 500 }, true)).toBeNull();
  });
});
