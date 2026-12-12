import { redirectRetired } from "@/lib/collections/retired-redirect";

export default async function RetiredFinalizePage({ params }: { params: Promise<{ id: string; resultNumber: string }> }) {
  return redirectRetired((await params).id, "results");
}
