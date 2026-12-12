import { getSession } from "@/lib/auth";
import { redirect, permanentRedirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { requireCollectionAccess } from "@/lib/collection-access";

interface Props {
  params: Promise<{ id: string; itemNumber: string }>;
}

export default async function ItemPhotosRedirect({ params }: Props) {
  const { id, itemNumber } = await params;
  const session = await getSession();
  if (!session?.user) {
    redirect("/login");
  }
  const collection = await requireCollectionAccess(getDb(), id, session.user.id);
  const home = `/collections/${collection.slug ?? collection.id}`;
  permanentRedirect(/^\d+$/.test(itemNumber) ? `${home}/items/${itemNumber}` : home);
}
