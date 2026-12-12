"use client";

import { useRouter } from "next/navigation";
import { AsyncActionButton } from "@/features/sorting/AsyncActionButton";
import { patchSessionStatus } from "@/features/sorting/sessionStatusPatch";

interface KeepSortingButtonProps {
  /** ULID collection.id (the sessions API never takes the slug). */
  collectionId: string;
  curatorId: string;
  sortHref: string;
  session: { id: string; status: "active" | "paused" } | null;
  /** Full width on phone, so the one primary action is never the smallest thing there. */
  fullWidth?: boolean;
}

export function KeepSortingButton({ collectionId, curatorId, sortHref, session, fullWidth }: KeepSortingButtonProps) {
  const router = useRouter();
  return (
    <AsyncActionButton
      fullWidth={fullWidth}
      label={session ? "Keep sorting" : "Start sorting"}
      variant="primary"
      action={async () => {
        if (session?.status === "paused") {
          const res = await patchSessionStatus({ curatorId, sessionId: session.id }, "active");
          if (!res.ok) throw new Error("resume");
        } else if (session === null) {
          const res = await fetch("/api/sessions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ collectionId }),
          });
          if (!res.ok && res.status !== 409) throw new Error("start");
        }
        router.push(sortHref);
        router.refresh();
      }}
    />
  );
}
