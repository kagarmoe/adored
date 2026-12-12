import { drizzle, type PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import type { PgDatabase } from "drizzle-orm/pg-core";
import postgres from "postgres";
import * as schema from "./db/schema";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL environment variable is not set");
}

const client = postgres(connectionString, {
  connection: { statement_timeout: 25_000 },
});
const db = drizzle(client, { schema, logger: process.env.DB_QUERY_LOG === "1" });

export type Database = PgDatabase<PostgresJsQueryResultHKT, typeof schema>;

export function getDb(): Database {
  return db;
}
