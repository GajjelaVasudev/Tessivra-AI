import path from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { loadEnv } from "../config/env.js";
import { createDatabaseClient } from "./client.js";

async function runMigrations(): Promise<void> {
  const env = loadEnv();
  const { pool, db } = createDatabaseClient(env.DATABASE_URL);
  const migrationsFolder = path.resolve(import.meta.dirname, "../../drizzle");

  try {
    console.info("[tessivra-api] Running Drizzle PostgreSQL migrations...");
    await migrate(db, { migrationsFolder });
    console.info("[tessivra-api] Migrations applied successfully.");
  } finally {
    await pool.end();
  }
}

runMigrations().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : "Unknown migration failure";
  // Never dump DATABASE_URL or full raw error objects into logs
  console.error(`[tessivra-api] Migration failed: ${message}`);
  process.exit(1);
});
