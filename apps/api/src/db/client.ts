import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema.js";

export type AppDatabase = NodePgDatabase<typeof schema>;

export interface DatabaseHealthStatus {
  connected: boolean;
  latencyMs: number;
  pgvector: {
    installed: boolean;
    version: string | null;
  };
}

export function createDatabaseClient(databaseUrl: string): {
  pool: Pool;
  db: AppDatabase;
} {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

  const db = drizzle(pool, { schema });
  return { pool, db };
}

export async function checkDatabaseHealth(pool: Pool): Promise<DatabaseHealthStatus> {
  const startedAt = performance.now();

  // Parameterized queries ensure safe execution and verify live DB + pgvector readiness
  await pool.query<{ ok: number }>("SELECT 1 AS ok");
  const extensionResult = await pool.query<{ extname: string; extversion: string }>(
    "SELECT extname, extversion FROM pg_extension WHERE extname = $1",
    ["vector"],
  );

  const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
  const vectorRow = extensionResult.rows[0];

  return {
    connected: true,
    latencyMs,
    pgvector: {
      installed: Boolean(vectorRow),
      version: vectorRow?.extversion ?? null,
    },
  };
}
