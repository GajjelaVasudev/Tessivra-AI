import { toNodeHandler } from "better-auth/node";
import cors from "cors";
import express, { type Express } from "express";
import type { TessivraAuth } from "./auth/auth.js";
import { DEFAULT_MAX_UPLOAD_BYTES, type AppEnv } from "./config/env.js";
import type { AppDatabase, DatabaseHealthStatus } from "./db/client.js";
import {
  requireAuth,
  type AuthContextResolver,
  type TenantTransactionRunner,
} from "./middleware/auth.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { buildOpenApiDocument } from "./openapi/spec.js";
import { createSessionContextRouter } from "./routes/auth.js";
import { createChangesRouter, createImpactFindingsRouter } from "./routes/changes.js";
import { createClaimsRouter, createExtractionStatusRouter } from "./routes/claims.js";
import { createDocumentsRouter } from "./routes/documents.js";
import {
  createGitHubInstallCallbackRouter,
  createGitHubIntegrationsRouter,
  createGitHubWebhookRouter,
} from "./routes/github-integrations.js";
import { createHealthRouter } from "./routes/health.js";
import { createGoogleDriveWebhookRouter, createIntegrationsRouter } from "./routes/integrations.js";
import { createKnowledgeRouter } from "./routes/knowledge.js";
import type { ChangeAnalysisService } from "./services/change-service.js";
import type { DocumentService } from "./services/document-service.js";
import type { ExtractionService } from "./services/extraction-service.js";
import type { GitHubIntegrationService } from "./services/github-integration-service.js";
import type { IntegrationService } from "./services/integration-service.js";
import type { KnowledgeService } from "./services/knowledge-service.js";

export const APP_VERSION = "0.1.0";

export interface CreateAppDependencies {
  env: Pick<AppEnv, "CORS_ORIGIN"> & { MAX_UPLOAD_BYTES?: number };
  checkDatabase: () => Promise<DatabaseHealthStatus>;
  auth?: TessivraAuth;
  systemDb?: AppDatabase;
  authResolver?: AuthContextResolver;
  tenantRunner?: TenantTransactionRunner;
  documentService?: DocumentService;
  extractionService?: ExtractionService;
  changeService?: ChangeAnalysisService;
  knowledgeService?: KnowledgeService;
  integrationService?: IntegrationService;
  githubIntegrationService?: GitHubIntegrationService;
}

export function createApp({
  env,
  checkDatabase,
  auth,
  systemDb,
  authResolver,
  tenantRunner,
  documentService,
  extractionService,
  changeService,
  knowledgeService,
  integrationService,
  githubIntegrationService,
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
      allowedHeaders: ["Content-Type", "Authorization", "X-Organization-Id"],
      credentials: true,
    }),
  );

  // Better Auth requires mounting BEFORE express.json() so it handles raw request streams cleanly
  if (auth) {
    app.all("/api/auth/*splat", toNodeHandler(auth));
  }

  // GitHub webhook receiver must mount BEFORE express.json() so HMAC-SHA256 verifies exact raw bytes
  if (githubIntegrationService) {
    app.use(
      "/api/integrations/github/webhook",
      createGitHubWebhookRouter({
        githubService: githubIntegrationService,
        ...(tenantRunner ? { tenantRunner } : {}),
      }),
    );
  }

  app.use(express.json({ limit: "1mb" }));

  const openApiSpec = buildOpenApiDocument(APP_VERSION);

  app.get("/api/openapi.json", (_req, res) => {
    res.status(200).json(openApiSpec);
  });

  app.use("/api", createHealthRouter({ version: APP_VERSION, checkDatabase }));
  app.use(
    "/api/session",
    createSessionContextRouter({
      ...(auth ? { auth } : {}),
      ...(systemDb ? { systemDb } : {}),
      ...(authResolver ? { authResolver } : {}),
    }),
  );

  const authGate = requireAuth(authResolver);

  if (documentService) {
    app.use(
      "/api/documents",
      authGate,
      createDocumentsRouter({
        documentService,
        ...(extractionService ? { extractionService } : {}),
        maxUploadBytes: env.MAX_UPLOAD_BYTES ?? DEFAULT_MAX_UPLOAD_BYTES,
        ...(tenantRunner ? { tenantRunner } : {}),
      }),
    );
  }

  if (extractionService) {
    app.use(
      "/api/claims",
      authGate,
      createClaimsRouter({
        extractionService,
        ...(tenantRunner ? { tenantRunner } : {}),
      }),
    );
    app.use(
      "/api/extraction",
      authGate,
      createExtractionStatusRouter({
        extractionService,
        ...(tenantRunner ? { tenantRunner } : {}),
      }),
    );
  }

  if (changeService) {
    app.use(
      "/api/changes",
      authGate,
      createChangesRouter({
        changeService,
        ...(tenantRunner ? { tenantRunner } : {}),
      }),
    );
    app.use(
      "/api/impact-findings",
      authGate,
      createImpactFindingsRouter({
        changeService,
        ...(tenantRunner ? { tenantRunner } : {}),
      }),
    );
  }

  if (knowledgeService) {
    app.use(
      "/api/knowledge",
      authGate,
      createKnowledgeRouter({
        knowledgeService,
        ...(tenantRunner ? { tenantRunner } : {}),
      }),
    );
  }

  if (githubIntegrationService) {
    // Public install callback verified strictly by HMAC-signed state token
    app.use(
      "/api/integrations/github/install/callback",
      createGitHubInstallCallbackRouter({
        githubService: githubIntegrationService,
        ...(tenantRunner ? { tenantRunner } : {}),
        frontendBaseUrl: env.CORS_ORIGIN,
      }),
    );
    app.use(
      "/api/integrations/github",
      authGate,
      createGitHubIntegrationsRouter({
        githubService: githubIntegrationService,
        ...(tenantRunner ? { tenantRunner } : {}),
      }),
    );
  }

  if (integrationService) {
    // Public Drive push-notification ping receiver verified cryptographically by channelId + token hash
    app.use(
      "/api/integrations/google-drive/webhook",
      createGoogleDriveWebhookRouter({ integrationService }),
    );
    app.use(
      "/api/integrations",
      authGate,
      createIntegrationsRouter({
        integrationService,
        ...(tenantRunner ? { tenantRunner } : {}),
        corsOrigin: env.CORS_ORIGIN,
      }),
    );
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
