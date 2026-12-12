
export const ROUND_COPY = {
  triage: { explainer: "One at a time — how do you feel about each?" },
  compare: { explainer: "Two side by side — which would you reach for first?" },
} as const;

export const COMPARE_SUBLINE = "Tap the one you'd reach for. Tie or skip whenever you like.";

export const WELCOME_ROUND_KICKER = "A sample sort";

export const BUCKET_LABELS = { top: "Love", high: "Like", medium: "Maybe", low: "Onward" } as const;

export type TriageResult = "top" | "high" | "medium" | "low";

export function triageDecisions(
  itemId: string,
): Array<{ label: string; decision: { itemId: string; result: TriageResult } }> {
  return (["top", "high", "medium", "low"] as const).map((result) => ({
    label: BUCKET_LABELS[result],
    decision: { itemId, result },
  }));
}
