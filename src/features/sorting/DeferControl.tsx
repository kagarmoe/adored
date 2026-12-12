"use client";

import { Button } from "@/components/ui";

const LABEL = "Not yet";
const TITLE = "Keeps it for later";
const ARIA_LABEL = "Not yet — keeps it for later";

export function DeferControl({ onDecision }: { onDecision: () => void }) {
  return (
    <Button type="button" variant="ghost" title={TITLE} aria-label={ARIA_LABEL} onClick={onDecision}>
      {LABEL}
    </Button>
  );
}
