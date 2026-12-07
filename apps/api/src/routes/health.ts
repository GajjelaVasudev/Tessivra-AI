import { Router } from "express";
import type { DatabaseHealthStatus } from "../db/client.js";

export interface HealthRouterOptions {
  version: string;
  checkDatabase: () => Promise<DatabaseHealthStatus>;
}

export function createHealthRouter({ version, checkDatabase }: HealthRouterOptions): Router {
  const router = Router();

  router.get("/health", (_req, res) => {
    res.status(200).json({
      status: "ok",
      service: "tessivra-api",
      version,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime() * 100) / 100,
    });
  });

  router.get("/health/db", async (_req, res) => {
    try {
      const dbStatus = await checkDatabase();
      if (!dbStatus.pgvector.installed) {
        res.status(503).json({
          status: "degraded",
          database: "connected",
          latencyMs: dbStatus.latencyMs,
          pgvector: dbStatus.pgvector,
          timestamp: new Date().toISOString(),
          error: {
            code: "PGVECTOR_MISSING",
            message: "pgvector extension is not installed; run database migrations",
          },
        });
        return;
      }

      res.status(200).json({
        status: "ok",
        database: "connected",
        latencyMs: dbStatus.latencyMs,
        pgvector: dbStatus.pgvector,
        timestamp: new Date().toISOString(),
      });
    } catch {
      // Omit raw PostgreSQL connection error messages from public health responses
      res.status(503).json({
        status: "error",
        database: "unavailable",
        timestamp: new Date().toISOString(),
        error: {
          code: "DB_UNAVAILABLE",
          message: "Unable to verify database connectivity",
        },
      });
    }
  });

  return router;
}
