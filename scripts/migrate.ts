import { migrate } from "drizzle-orm/postgres-js/migrator";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import path from "path";
import dotenv from "dotenv";
import { ensureLockTimeout } from "./lock-timeout";
import { pickMigrationUrl } from "./migration-url";

dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env.development.local" });

const { url: databaseUrl, kind: urlKind, host: urlHost, warning } = pickMigrationUrl({
  DATABASE_URL: process.env.DATABASE_URL,
  POSTGRES_URL_NON_POOLING: process.env.POSTGRES_URL_NON_POOLING,
});

const sql = postgres(databaseUrl, { max: 1, connection: { lock_timeout: 5_000 } });
const db = drizzle(sql);

const migrationsFolder = path.resolve(process.cwd(), "drizzle");

async function runMigrations() {
  console.log("Running migrations...");
  try {
    if (warning) console.warn(`migrate: WARNING ${warning}`);
    console.log(`migrate: using ${urlKind} connection (${urlHost})`);
    const direct = urlKind !== "DATABASE_URL" || !urlHost.includes("-pooler");
    console.log(`lock_timeout: ${await ensureLockTimeout(sql, { direct })}`);
    await migrate(db, { migrationsFolder });
    console.log("✅ Migrations completed successfully");
    process.exit(0);
  } catch (error) {
    console.error("❌ Migration failed:", error);
    process.exit(1);
  }
}

runMigrations();
