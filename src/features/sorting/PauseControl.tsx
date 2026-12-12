"use client";

import { useRouter } from "next/navigation";
import { AsyncActionButton } from "./AsyncActionButton";
import { patchSessionStatus } from "./sessionStatusPatch";

export function PauseControl({
  curatorId,
  sessionId,
  collectionHref,
}: {
  curatorId: string;
  sessionId: string;
  collectionHref: string;
}) {
  const router = useRouter();
  return (
    <AsyncActionButton
      label="Pause"
      align="end"
      ariaLabel="Pause — your place is kept"
      action={async () => {
        const res = await patchSessionStatus({ curatorId, sessionId }, "paused");
        if (!res.ok) throw new Error("pause failed");
        router.push(collectionHref);
      }}
    />
  );
}
