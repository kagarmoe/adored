import { redirectRetired } from "@/lib/collections/retired-redirect";

export default async function RetiredSortSetAsidePage({ params }: { params: Promise<{ id: string }> }) {
  return redirectRetired((await params).id, "results");
}
