import { redirectRetired } from "@/lib/collections/retired-redirect";
import { isIdShaped } from "@/lib/id";
import { queryFrom } from "@/lib/searchParam";

type Param = string | string[] | undefined;

interface Props {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, Param>>;
}

export default async function ItemsListRedirect({ params, searchParams }: Props) {
  const { id } = await params;
  const sp = (await searchParams) ?? {};
  const keep = new URLSearchParams();
  if (sp.status === "archived") keep.set("status", "archived");
  if (sp.unnamed === "1") keep.set("unnamed", "1");
  const q = queryFrom(sp.q);
  if (q) keep.set("q", q);
  if (isIdShaped(sp.removed)) keep.set("removed", sp.removed);
  return redirectRetired(id, "", keep);
}
