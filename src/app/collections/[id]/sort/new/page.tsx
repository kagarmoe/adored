import { redirectRetired } from "@/lib/collections/retired-redirect";

export default async function RetiredSortNewPage({ params }: { params: Promise<{ id: string }> }) {
  return redirectRetired((await params).id, "sort");
}
