"use client";

import { useRouter } from "next/navigation";
import { AsyncActionButton } from "./AsyncActionButton";

export function BringBackControl({
  collectionId,
  itemId,
  itemName,
  focusAfterLastId,
}: {
  collectionId: string;
  itemId: string;
  itemName: string;
  /** Where focus goes when this was the last row (its list leaves with it). */
  focusAfterLastId?: string;
}) {
  const router = useRouter();

  return (
    <AsyncActionButton
      label="Bring back"
      ariaLabel={`Bring back ${itemName}`}
      action={async () => {
        const row = document.activeElement?.closest("li");
        const res = await fetch(`/api/collections/${collectionId}/dispositions/${itemId}`, {
          method: "DELETE",
        });
        if (!res.ok) throw new Error("bring back failed");
        const neighbour = row?.nextElementSibling ?? row?.previousElementSibling;
        const target = neighbour?.querySelector("button") ?? (focusAfterLastId ? document.getElementById(focusAfterLastId) : null);
        target?.focus();
        router.refresh();
      }}
    />
  );
}
