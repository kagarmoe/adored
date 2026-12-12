import type postgres from "postgres";

export async function ensureLockTimeout(
  sql: postgres.Sql,
  { direct }: { direct: boolean },
): Promise<"applied" | "applied-after-set"> {
  const read = async () => (await sql`select current_setting('lock_timeout') as lock_timeout`)[0]?.lock_timeout;
  if ((await read()) === "5s") return "applied";
  if (!direct) {
    throw new Error(
      "lock_timeout not applied through this pooled connection — run migrations against a direct endpoint (set POSTGRES_URL_NON_POOLING, or let the migrator derive it from a -pooler DATABASE_URL)",
    );
  }
  await sql`set lock_timeout = '5s'`;
  if ((await read()) === "5s") return "applied-after-set";
  throw new Error("lock_timeout not applied through this direct connection, even after a session SET");
}
