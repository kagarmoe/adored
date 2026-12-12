"use client";

import { useEffect } from "react";
import { patchSessionStatus } from "./sessionStatusPatch";

export function ResumeOnLoad({ curatorId, sessionId }: { curatorId: string; sessionId: string }) {
  useEffect(() => {
    patchSessionStatus({ curatorId, sessionId }, "active").catch(() => undefined);
  }, [curatorId, sessionId]);
  return null;
}
