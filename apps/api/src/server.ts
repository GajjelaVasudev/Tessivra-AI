import crypto from "node:crypto";
import { and, eq, inArray, isNotNull, lt, ne } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { GeminiKnowledgeExtractor } from "./ai/gemini-extractor.js";
import { createApp } from "./app.js";
import { createTessivraAuth } from "./auth/auth.js";
import { loadEnv } from "./config/env.js";
import { DrizzleChangeAnalysisRepository } from "./db/change-repository.js";
import { checkDatabaseHealth, createDatabaseClient } from "./db/client.js";
import { DrizzleDocumentRepository } from "./db/document-repository.js";
import { DrizzleExtractionRepository } from "./db/extraction-repository.js";
import { DrizzleIntegrationRepository } from "./db/integration-repository.js";
import { DrizzleKnowledgeRepository } from "./db/knowledge-repository.js";
import { DrizzleOrgIntelligenceRepository } from "./db/org-intelligence-repository.js";
import { DrizzleExecutionRepository } from "./execution/execution-repository.js";
import {
  EXECUTION_QUEUE_NAME,
  ExecutionService,
  PgBossExecutionQueue,
} from "./execution/execution-service.js";
import { HttpGitHubExecutionClient } from "./execution/github-execution-client.js";
import { GitHubExecutionWorker } from "./execution/github-execution-worker.js";
import type { ExecutionJobPayload } from "./execution/execution-types.js";
import { DrizzleRemediationRepository } from "./db/remediation-repository.js";
import { documents, integrationCheckpoints, integrationConnections } from "./db/schema.js";
import {
  createTenantAwareDatabaseProxy,
  runWithTenantScope,
  runWithTenantTransaction,
} from "./db/tenant-context.js";
import { PolicyChangeDetector } from "./impact/change-detector.js";
import { CredentialVault } from "./integrations/credentials.js";
import { NormalizedEventInboxService } from "./integrations/event-inbox.js";
import { GitHubAppAuthService } from "./integrations/github/app-auth.js";
import { HttpGitHubApiClient } from "./integrations/github/client.js";
import { GitHubConnector } from "./integrations/github/connector.js";
import { DriveV3GoogleClient } from "./integrations/google-drive/client.js";
import { GoogleDriveConnector } from "./integrations/google-drive/connector.js";
import { GoogleOAuthService } from "./integrations/google-drive/oauth.js";
import { ConnectorRegistry } from "./integrations/registry.js";
import {
  createIntegrationFailedDocumentRecoverer,
  createIntegrationResourceIngestor,
} from "./integrations/resource-ingestor.js";
import { PgBossChangeAnalysisQueue } from "./jobs/change-queue.js";
import { PolicyChangeAnalysisWorker } from "./jobs/change-worker.js";
import { PgBossExtractQueue } from "./jobs/extract-queue.js";
import { DocumentExtractionWorker } from "./jobs/extract-worker.js";
import { PgBossIntegrationQueue } from "./jobs/integration-queue.js";
import { IntegrationWorker } from "./jobs/integration-worker.js";
import { PgBossParseQueue } from "./jobs/parse-queue.js";
import {
  PgBossRemediationQueue,
  REMEDIATION_QUEUE_NAME,
  type RemediationJobPayload,
} from "./jobs/remediation-queue.js";
import { RemediationWorker } from "./jobs/remediation-worker.js";
import { DocumentParseWorker } from "./jobs/parse-worker.js";
import { RemediationProposalGenerator } from "./remediation/proposal-generator.js";
import { KnowledgeEmbeddingService } from "./knowledge/embedding-service.js";
import { createBetterAuthResolver, createDatabaseTenantRunner } from "./middleware/auth.js";
import { HttpDoclingClient } from "./parsing/docling-client.js";
import { ChangeAnalysisService } from "./services/change-service.js";
import { DashboardService } from "./services/dashboard-service.js";
import { DocumentService } from "./services/document-service.js";
import { ExtractionService } from "./services/extraction-service.js";
import { GitHubIntegrationService } from "./services/github-integration-service.js";
import { IntegrationService } from "./services/integration-service.js";
import { KnowledgeService } from "./services/knowledge-service.js";
import { OrgIntelligenceService } from "./services/org-intelligence-service.js";
import { RemediationService } from "./services/remediation-service.js";
import { LocalFilesystemStorage } from "./storage/local-storage.js";

async function bootstrap(): Promise<void> {
  const env = loadEnv();
  const { pool, db: systemDb } = createDatabaseClient(env.DATABASE_URL);
  const { pool: appPool, db: rawAppDb } = createDatabaseClient(
    env.DATABASE_APP_URL || env.DATABASE_URL,
  );
  const db = createTenantAwareDatabaseProxy(rawAppDb);

  const auth = createTessivraAuth({
    db: systemDb,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: [env.CORS_ORIGIN],
    isProduction: env.NODE_ENV === "production",
  });
  const authResolver = createBetterAuthResolver(auth, systemDb);
  const tenantRunner = createDatabaseTenantRunner(rawAppDb);

  const resolveWorkerOrgScope = async (
    input: { documentId: string; organizationId?: string },
    fn: () => Promise<void>,
  ): Promise<void> => {
    let orgId = input.organizationId?.trim();
    if (!orgId) {
      const rows = await systemDb
        .select({ organizationId: documents.organizationId })
        .from(documents)
        .where(eq(documents.id, input.documentId))
        .limit(1);
      orgId = rows[0]?.organizationId;
    }
    if (!orgId) {
      return;
    }
    await runWithTenantScope(rawAppDb, orgId, fn);
  };

  const repository = new DrizzleDocumentRepository(db);
  const extractionRepository = new DrizzleExtractionRepository(db);
  const changeRepository = new DrizzleChangeAnalysisRepository(db);
  const knowledgeRepository = new DrizzleKnowledgeRepository(db, extractionRepository);
  const embeddingService = new KnowledgeEmbeddingService({
    mode: env.GEMINI_MODE,
    apiKey: env.GEMINI_API_KEY,
    embeddingModel: env.GEMINI_EMBEDDING_MODEL,
    dimensions: env.GEMINI_EMBEDDING_DIMENSIONS,
    timeoutMs: env.GEMINI_TIMEOUT_MS,
  });
  const knowledgeService = new KnowledgeService({
    repository: knowledgeRepository,
    embeddingService,
  });
  const orgIntelligenceRepository = new DrizzleOrgIntelligenceRepository(db);
  const orgIntelligenceService = new OrgIntelligenceService(orgIntelligenceRepository);
  const dashboardService = new DashboardService(db);
  const storage = new LocalFilesystemStorage(env.RESOLVED_UPLOAD_STORAGE_DIR);

  const boss = new PgBoss(env.DATABASE_URL);
  boss.on("error", (err: unknown) => {
    const msg = err instanceof Error ? err.message : "Unknown pg-boss error";
    console.error(`[tessivra-api] pg-boss error: ${msg}`);
  });

  await boss.start();
  const parseQueue = new PgBossParseQueue(boss);
  await parseQueue.ensureQueue();

  const extractQueue = new PgBossExtractQueue(boss, env.GEMINI_MODE);
  await extractQueue.ensureQueue();

  const changeQueue = new PgBossChangeAnalysisQueue(boss);
  await changeQueue.ensureQueue();

  const remediationQueue = new PgBossRemediationQueue(boss);
  await remediationQueue.ensureQueue();
  const remediationRepository = new DrizzleRemediationRepository(db);
  const remediationGenerator = new RemediationProposalGenerator({
    mode: env.GEMINI_MODE,
    apiKey: env.GEMINI_API_KEY,
    modelName: env.GEMINI_MODEL,
    timeoutMs: env.GEMINI_TIMEOUT_MS,
  });
  const remediationService = new RemediationService({
    repository: remediationRepository,
    queue: remediationQueue,
    modelName: env.GEMINI_MODEL,
    aiMode: env.GEMINI_MODE,
    allowSelfApproval: false,
  });
  const remediationWorker = new RemediationWorker({
    repository: remediationRepository,
    generator: remediationGenerator,
    runInOrgScope: (orgId, fn) => runWithTenantScope(rawAppDb, orgId, fn),
  });
  await boss.work<RemediationJobPayload>(REMEDIATION_QUEUE_NAME, async (jobs) => {
    for (const job of jobs) {
      await remediationWorker.processJob(job.data);
    }
  });

  const integrationQueue = new PgBossIntegrationQueue(boss);
  await integrationQueue.ensureQueue();

  const geminiExtractor = new GeminiKnowledgeExtractor({
    mode: env.GEMINI_MODE,
    apiKey: env.GEMINI_API_KEY,
    modelName: env.GEMINI_MODEL,
    timeoutMs: env.GEMINI_TIMEOUT_MS,
    maxInputTokens: env.GEMINI_MAX_INPUT_TOKENS,
    maxOutputTokens: env.GEMINI_MAX_OUTPUT_TOKENS,
    pricingOverrides: env.GEMINI_PRICING_OVERRIDES,
  });

  const extractionService = new ExtractionService({
    repository: extractionRepository,
    extractQueue,
    aiMode: env.GEMINI_MODE,
    modelName: env.GEMINI_MODEL,
    maxInputTokens: env.GEMINI_MAX_INPUT_TOKENS,
    maxOutputTokens: env.GEMINI_MAX_OUTPUT_TOKENS,
    apiKeyConfigured: env.GEMINI_API_KEY.trim().length >= 10,
  });

  const extractWorker = new DocumentExtractionWorker({
    repository: extractionRepository,
    extractor: geminiExtractor,
    runInOrgScope: resolveWorkerOrgScope,
    onExtractionPublished: async ({ documentId, runId }) => {
      const docRow = await db.transaction(async (tx) => {
        const docRows = await tx
          .select({
            organizationId: documents.organizationId,
            previousVersionId: documents.previousVersionId,
          })
          .from(documents)
          .where(eq(documents.id, documentId))
          .limit(1);
        return docRows[0];
      });
      if (!docRow) return;
      await runWithTenantTransaction(rawAppDb, docRow.organizationId, () =>
        knowledgeService.syncDocumentKnowledge({ documentId, extractionRunId: runId }),
      );
      if (docRow.previousVersionId) {
        try {
          await changeService.triggerComparison({
            organizationId: docRow.organizationId,
            previousDocumentId: docRow.previousVersionId,
            newDocumentId: documentId,
            runInOrgScope: (fn) => runWithTenantTransaction(rawAppDb, docRow.organizationId, fn),
          });
        } catch (cmpErr: unknown) {
          const msg = cmpErr instanceof Error ? cmpErr.message : "Auto-comparison skipped";
          console.warn(
            `[tessivra-api] Automatic v1->v2 change detection skipped for ${documentId}: ${msg}`,
          );
        }
      }
    },
  });
  await extractWorker.registerWithBoss(boss);

  const changeDetector = new PolicyChangeDetector({
    mode: env.GEMINI_MODE,
    apiKey: env.GEMINI_API_KEY,
    modelName: env.GEMINI_MODEL,
    timeoutMs: env.GEMINI_TIMEOUT_MS,
    maxOutputTokens: env.GEMINI_MAX_OUTPUT_TOKENS,
    pricingOverrides: env.GEMINI_PRICING_OVERRIDES,
  });

  const changeService = new ChangeAnalysisService({
    repository: changeRepository,
    changeQueue,
    aiMode: env.GEMINI_MODE,
    modelName: env.GEMINI_MODEL,
  });

  const changeWorker = new PolicyChangeAnalysisWorker({
    repository: changeRepository,
    changeDetector,
    runInOrgScope: resolveWorkerOrgScope,
    onAnalysisPublished: (event) =>
      runWithTenantTransaction(rawAppDb, event.organizationId, () =>
        knowledgeRepository.materializeAnalysisKnowledge(event),
      ),
  });
  await changeWorker.registerWithBoss(boss);

  const doclingClient = new HttpDoclingClient({
    baseUrl: env.DOCLING_BASE_URL,
    internalToken: env.DOCLING_INTERNAL_TOKEN,
    timeoutMs: env.DOCLING_TIMEOUT_MS,
  });

  const parseWorker = new DocumentParseWorker({
    repository,
    storage,
    doclingClient,
    runInOrgScope: resolveWorkerOrgScope,
    onParsePublished: async (documentId) => {
      const orgId = await db.transaction(async (tx) => {
        const docRows = await tx
          .select({ organizationId: documents.organizationId })
          .from(documents)
          .where(eq(documents.id, documentId))
          .limit(1);
        return docRows[0]?.organizationId;
      });
      if (!orgId) return;
      await runWithTenantTransaction(rawAppDb, orgId, () =>
        extractionService.triggerAfterParse(documentId),
      );
    },
  });
  await parseWorker.registerWithBoss(boss);

  const documentService = new DocumentService({
    repository,
    storage,
    parseQueue,
    maxUploadBytes: env.MAX_UPLOAD_BYTES,
  });

  const integrationRepository = new DrizzleIntegrationRepository(db);
  const credentialVault = new CredentialVault({
    activeKeyId: env.INTEGRATION_ACTIVE_KEY_ID,
    primaryKey: env.INTEGRATION_ENCRYPTION_KEY,
    additionalKeysJson: env.INTEGRATION_ENCRYPTION_KEYS_JSON,
  });

  const derivedStateSecret =
    env.GOOGLE_OAUTH_STATE_SECRET ||
    crypto.createHmac("sha256", env.BETTER_AUTH_SECRET).update("google-oauth-state").digest("hex");
  const googleOAuthService = new GoogleOAuthService({
    config: {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      redirectUri: env.GOOGLE_OAUTH_REDIRECT_URI,
      stateSecret: derivedStateSecret,
      allowedRedirectOrigins: [new URL(env.BETTER_AUTH_URL).origin],
    },
  });
  const googleDriveClient = new DriveV3GoogleClient();
  const inboxService = new NormalizedEventInboxService({ repository: integrationRepository });

  const githubAuthService = new GitHubAppAuthService({
    appId: env.GITHUB_APP_ID,
    appSlug: env.GITHUB_APP_SLUG,
    privateKeyPem: env.GITHUB_APP_PRIVATE_KEY,
    callbackUrl: env.GITHUB_APP_CALLBACK_URL,
    stateSecret: env.GITHUB_STATE_SECRET || derivedStateSecret,
    apiBaseUrl: env.GITHUB_API_BASE_URL,
  });
  const githubApiClient = new HttpGitHubApiClient({
    auth: githubAuthService,
    apiBaseUrl: env.GITHUB_API_BASE_URL,
  });

  const executionQueue = new PgBossExecutionQueue(boss);
  await executionQueue.ensureQueue();
  const executionRepository = new DrizzleExecutionRepository(db);
  const githubExecutionClient = new HttpGitHubExecutionClient({
    auth: githubAuthService,
    apiBaseUrl: env.GITHUB_API_BASE_URL,
  });
  const executionService = new ExecutionService({
    db,
    repository: executionRepository,
    githubClient: githubExecutionClient,
    queue: executionQueue,
  });
  const executionWorker = new GitHubExecutionWorker({
    repository: executionRepository,
    githubClient: githubExecutionClient,
    runInOrgScope: (orgId, fn) => runWithTenantScope(rawAppDb, orgId, fn),
  });
  await boss.work<ExecutionJobPayload>(EXECUTION_QUEUE_NAME, async (jobs) => {
    for (const job of jobs) {
      await executionWorker.processJob(job.data);
    }
  });
  const githubConnector = new GitHubConnector({
    auth: githubAuthService,
    client: githubApiClient,
    maxSyncItems: env.GITHUB_MAX_SYNC_ITEMS,
    maxFileBytes: env.GITHUB_MAX_FILE_BYTES,
  });

  const connectorRegistry = new ConnectorRegistry();
  connectorRegistry.register(githubConnector);
  connectorRegistry.register(
    new GoogleDriveConnector({
      driveClient: googleDriveClient,
      oauthService: googleOAuthService,
      maxUploadBytes: env.MAX_UPLOAD_BYTES,
      maxSyncFiles: env.GOOGLE_DRIVE_MAX_SYNC_FILES,
      webhookBaseUrl: env.GOOGLE_WEBHOOK_BASE_URL,
    }),
  );

  const integrationWorker = new IntegrationWorker({
    repository: integrationRepository,
    registry: connectorRegistry,
    vault: credentialVault,
    runInOrgScope: (organizationId, fn) => runWithTenantScope(rawAppDb, organizationId, fn),
    onIngestResource: createIntegrationResourceIngestor({
      documentService,
      documentRepository: repository,
    }),
    onRecoverFailedDocuments: createIntegrationFailedDocumentRecoverer({
      integrationRepository,
      documentRepository: repository,
      documentService,
      storage,
    }),
  });
  await integrationWorker.registerWithBoss(boss);

  const githubIntegrationService = new GitHubIntegrationService({
    db: rawAppDb,
    repository: integrationRepository,
    inboxService,
    queue: integrationQueue,
    auth: githubAuthService,
    client: githubApiClient,
    connector: githubConnector,
    webhookSecret: env.GITHUB_WEBHOOK_SECRET,
    countFailedDocuments: async (documentIds, organizationId) => {
      if (documentIds.length === 0) return 0;
      const failedRows = await db
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(
            eq(documents.organizationId, organizationId),
            eq(documents.status, "failed"),
            inArray(documents.id, documentIds),
          ),
        );
      return failedRows.length;
    },
    resolveInstallationOwner: async (installationId) => {
      const rows = await systemDb
        .select({
          organizationId: integrationConnections.organizationId,
          connectionId: integrationConnections.id,
        })
        .from(integrationConnections)
        .where(
          and(
            eq(integrationConnections.connectorType, "github"),
            eq(integrationConnections.externalAccountId, installationId),
            ne(integrationConnections.status, "disconnected"),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    },
  });

  const integrationService = new IntegrationService({
    repository: integrationRepository,
    registry: connectorRegistry,
    vault: credentialVault,
    queue: integrationQueue,
    googleOAuthService,
    googleDriveClient,
    inboxService,
    resolveWebhookChannel: async (channelId) => {
      const rows = await systemDb
        .select({
          organizationId: integrationCheckpoints.organizationId,
          connectionId: integrationCheckpoints.connectionId,
          webhookTokenHash: integrationCheckpoints.webhookTokenHash,
        })
        .from(integrationCheckpoints)
        .where(
          and(
            eq(integrationCheckpoints.channelId, channelId),
            eq(integrationCheckpoints.checkpointType, "channel_watch"),
          ),
        )
        .limit(1);
      const match = rows[0];
      if (!match?.webhookTokenHash) {
        return null;
      }
      return {
        organizationId: match.organizationId,
        connectionId: match.connectionId,
        webhookTokenHash: match.webhookTokenHash,
      };
    },
    listExpiringWatchTargets: async (beforeDate) => {
      const rows = await systemDb
        .select({
          organizationId: integrationCheckpoints.organizationId,
          connectionId: integrationCheckpoints.connectionId,
          scopeKey: integrationCheckpoints.scopeKey,
        })
        .from(integrationCheckpoints)
        .where(
          and(
            eq(integrationCheckpoints.checkpointType, "channel_watch"),
            isNotNull(integrationCheckpoints.channelExpiresAt),
            lt(integrationCheckpoints.channelExpiresAt, beforeDate),
          ),
        );
      return rows;
    },
    runInOrgTransaction: (organizationId, fn) =>
      runWithTenantTransaction(rawAppDb, organizationId, fn),
  });

  // Periodic watch channel renewal (every 12 hours) before Google Drive's 7-day expiry
  const watchRenewalTimer = setInterval(
    () => {
      void integrationService.renewExpiringWatchChannels().catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : "Watch renewal check failed";
        console.error(`[tessivra-api] Watch channel renewal error: ${msg}`);
      });
    },
    12 * 60 * 60 * 1000,
  );
  watchRenewalTimer.unref();

  const app = createApp({
    env,
    checkDatabase: () => checkDatabaseHealth(pool),
    auth,
    systemDb,
    authResolver,
    tenantRunner,
    dashboardService,
    documentService,
    extractionService,
    changeService,
    knowledgeService,
    orgIntelligenceService,
    remediationService,
    executionService,
    integrationService,
    githubIntegrationService,
  });

  const server = app.listen(env.PORT, () => {
    console.info(
      `[tessivra-api] Listening on http://localhost:${String(env.PORT)} (env=${env.NODE_ENV}, corsOrigin=${env.CORS_ORIGIN}, geminiMode=${env.GEMINI_MODE}, geminiModel=${env.GEMINI_MODEL})`,
    );
  });

  let shuttingDown = false;

  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(watchRenewalTimer);

    console.info(`[tessivra-api] Received ${signal}. Shutting down gracefully...`);

    const forceTimer = setTimeout(() => {
      console.error("[tessivra-api] Forced shutdown after timeout.");
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    server.close((serverErr) => {
      if (serverErr) {
        console.error(`[tessivra-api] HTTP close error: ${serverErr.message}`);
      }
      boss
        .stop({ graceful: true, timeout: 5000 })
        .catch((bossErr: unknown) => {
          const msg = bossErr instanceof Error ? bossErr.message : "Unknown pg-boss shutdown error";
          console.error(`[tessivra-api] pg-boss stop error: ${msg}`);
        })
        .finally(() => {
          Promise.all([pool.end(), appPool.end()])
            .then(() => {
              clearTimeout(forceTimer);
              console.info("[tessivra-api] Database pool closed. Exiting cleanly.");
              process.exit(serverErr ? 1 : 0);
            })
            .catch((poolErr: unknown) => {
              clearTimeout(forceTimer);
              const msg =
                poolErr instanceof Error ? poolErr.message : "Unknown pool shutdown error";
              console.error(`[tessivra-api] Pool close error: ${msg}`);
              process.exit(1);
            });
        });
    });
  };

  process.on("SIGINT", () => {
    shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    shutdown("SIGTERM");
  });
}

bootstrap().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : "Fatal bootstrap error";
  console.error(`[tessivra-api] Startup failed: ${msg}`);
  process.exit(1);
});
