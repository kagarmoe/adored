import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import { logDbError, type DbErrorContext } from "@/lib/db-error-log";
import { logDbSlow, SLOW_OP_THRESHOLD_MS } from "@/lib/db-slow-log";

export async function lockCollectionCurator(
  tx: Database,
  collectionId: string,
  curatorId: string,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${collectionId}), hashtext(${curatorId}))`,
  );
}

export async function lockSaveKey(tx: Database, curatorId: string, saveKey: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${curatorId} || ':' || ${saveKey}, 0))`,
  );
}

export interface TransactionOptions {
  op?: string;
  ctx?: DbErrorContext;
}

export async function withTransaction<T>(
  db: Database,
  callback: (tx: Database) => Promise<T>,
  opts?: TransactionOptions,
): Promise<T> {
  const op = opts?.op ?? "transaction";
  const ctx = opts?.ctx ?? {};
  const start = performance.now();
  try {
    const result = await db.transaction(async (tx: Database) => {
      return callback(tx);
    });
    const ms = performance.now() - start;
    if (ms > SLOW_OP_THRESHOLD_MS) logDbSlow(op, ms, ctx);
    return result;
  } catch (err) {
    logDbError(op, ctx, err);
    throw err;
  }
}
