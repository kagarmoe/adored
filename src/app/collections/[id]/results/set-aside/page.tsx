import { redirectRetired } from "@/lib/collections/retired-redirect";

export default async function RetiredSetAsidePage({ params }: { params: Promise<{ id: string }> }) {
  return redirectRetired((await params).id, "results");
}
