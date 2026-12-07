import { PgBoss } from "pg-boss";
import { GeminiKnowledgeExtractor } from "./ai/gemini-extractor.js";
import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { DrizzleChangeAnalysisRepository } from "./db/change-repository.js";
import { checkDatabaseHealth, createDatabaseClient } from "./db/client.js";
import { DrizzleDocumentRepository } from "./db/document-repository.js";
import { DrizzleExtractionRepository } from "./db/extraction-repository.js";
import { DrizzleKnowledgeRepository } from "./db/knowledge-repository.js";
import { PolicyChangeDetector } from "./impact/change-detector.js";
import { PgBossChangeAnalysisQueue } from "./jobs/change-queue.js";
import { PolicyChangeAnalysisWorker } from "./jobs/change-worker.js";
import { PgBossExtractQueue } from "./jobs/extract-queue.js";
import { DocumentExtractionWorker } from "./jobs/extract-worker.js";
import { PgBossParseQueue } from "./jobs/parse-queue.js";
import { DocumentParseWorker } from "./jobs/parse-worker.js";
import { KnowledgeEmbeddingService } from "./knowledge/embedding-service.js";
import { HttpDoclingClient } from "./parsing/docling-client.js";
import { ChangeAnalysisService } from "./services/change-service.js";
import { DocumentService } from "./services/document-service.js";
import { ExtractionService } from "./services/extraction-service.js";
import { KnowledgeService } from "./services/knowledge-service.js";
import { LocalFilesystemStorage } from "./storage/local-storage.js";

async function bootstrap(): Promise<void> {
  const env = loadEnv();
  const { pool, db } = createDatabaseClient(env.DATABASE_URL);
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
    onExtractionPublished: ({ documentId, runId }) =>
      knowledgeService.syncDocumentKnowledge({ documentId, extractionRunId: runId }),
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
    onAnalysisPublished: (event) => knowledgeRepository.materializeAnalysisKnowledge(event),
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
    onParsePublished: (documentId) => extractionService.triggerAfterParse(documentId),
  });
  await parseWorker.registerWithBoss(boss);

  const documentService = new DocumentService({
    repository,
    storage,
    parseQueue,
    maxUploadBytes: env.MAX_UPLOAD_BYTES,
  });

  const app = createApp({
    env,
    checkDatabase: () => checkDatabaseHealth(pool),
    documentService,
    extractionService,
    changeService,
    knowledgeService,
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
          pool
            .end()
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
