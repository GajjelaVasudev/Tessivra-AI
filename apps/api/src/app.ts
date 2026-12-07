import cors from "cors";
import express, { type Express } from "express";
import { DEFAULT_MAX_UPLOAD_BYTES, type AppEnv } from "./config/env.js";
import type { DatabaseHealthStatus } from "./db/client.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { buildOpenApiDocument } from "./openapi/spec.js";
import { createChangesRouter, createImpactFindingsRouter } from "./routes/changes.js";
import { createClaimsRouter, createExtractionStatusRouter } from "./routes/claims.js";
import { createDocumentsRouter } from "./routes/documents.js";
import { createHealthRouter } from "./routes/health.js";
import { createKnowledgeRouter } from "./routes/knowledge.js";
import type { ChangeAnalysisService } from "./services/change-service.js";
import type { DocumentService } from "./services/document-service.js";
import type { ExtractionService } from "./services/extraction-service.js";
import type { KnowledgeService } from "./services/knowledge-service.js";

export const APP_VERSION = "0.1.0";

export interface CreateAppDependencies {
  env: Pick<AppEnv, "CORS_ORIGIN"> & { MAX_UPLOAD_BYTES?: number };
  checkDatabase: () => Promise<DatabaseHealthStatus>;
  documentService?: DocumentService;
  extractionService?: ExtractionService;
  changeService?: ChangeAnalysisService;
  knowledgeService?: KnowledgeService;
}

export function createApp({
  env,
  checkDatabase,
  documentService,
  extractionService,
  changeService,
  knowledgeService,
}: CreateAppDependencies): Express {
  const app = express();

  app.disable("x-powered-by");

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });

  app.use(
    cors({
      origin: env.CORS_ORIGIN,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      credentials: false,
    }),
  );

  app.use(express.json({ limit: "1mb" }));

  const openApiSpec = buildOpenApiDocument(APP_VERSION);

  app.get("/api/openapi.json", (_req, res) => {
    res.status(200).json(openApiSpec);
  });

  app.use("/api", createHealthRouter({ version: APP_VERSION, checkDatabase }));

  if (documentService) {
    app.use(
      "/api/documents",
      createDocumentsRouter({
        documentService,
        ...(extractionService ? { extractionService } : {}),
        maxUploadBytes: env.MAX_UPLOAD_BYTES ?? DEFAULT_MAX_UPLOAD_BYTES,
      }),
    );
  }

  if (extractionService) {
    app.use("/api/claims", createClaimsRouter({ extractionService }));
    app.use("/api/extraction", createExtractionStatusRouter({ extractionService }));
  }

  if (changeService) {
    app.use("/api/changes", createChangesRouter({ changeService }));
    app.use("/api/impact-findings", createImpactFindingsRouter({ changeService }));
  }

  if (knowledgeService) {
    app.use("/api/knowledge", createKnowledgeRouter({ knowledgeService }));
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
