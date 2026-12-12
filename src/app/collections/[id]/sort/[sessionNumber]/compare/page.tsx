import { redirectRetired } from "@/lib/collections/retired-redirect";

export default async function RetiredComparePage({ params }: { params: Promise<{ id: string; sessionNumber: string }> }) {
  return redirectRetired((await params).id, "sort");
}
