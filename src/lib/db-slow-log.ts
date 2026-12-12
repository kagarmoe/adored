import type { DbErrorContext } from "@/lib/db-error-log";


export const SLOW_OP_THRESHOLD_MS = 1000;

export function bucketMs(ms: number): string {
  if (ms < 2000) return "1s";
  if (ms < 5000) return "2s";
  if (ms < 10000) return "5s";
  if (ms < 20000) return "10s";
  if (ms < 30000) return "20s";
  return "30s+";
}

export function logDbSlow(op: string, ms: number, ctx: DbErrorContext): void {
  try {
    console.error("[db_slow]", JSON.stringify({ op, ms, ...ctx }));
  } catch {
  }
}
