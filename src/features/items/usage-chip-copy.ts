import type { UsageAnswer } from "@/lib/derive-usage";

export const IN_LIFE_CHIP = "In your life";
export const RESTING_CHIP = "Resting";

export function usageChipLabel(usage: UsageAnswer): string {
  return usage === "uses" ? IN_LIFE_CHIP : RESTING_CHIP;
}
