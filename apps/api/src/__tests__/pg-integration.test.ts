import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { config as loadDotenv } from "dotenv";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { GeminiKnowledgeExtractor } from "../ai/gemini-extractor.js";
import { checkDatabaseHealth, createDatabaseClient } from "../db/client.js";
import { DrizzleChangeAnalysisRepository } from "../db/change-repository.js";
import { DrizzleDocumentRepository } from "../db/document-repository.js";
import { DrizzleExtractionRepository } from "../db/extraction-repository.js";
import { DrizzleKnowledgeRepository } from "../db/knowledge-repository.js";
import { verifyAndGroundClaims } from "../extraction/evidence-validator.js";
import { PolicyChangeDetector } from "../impact/change-detector.js";
import { PolicyChangeAnalysisWorker } from "../jobs/change-worker.js";
import { DocumentExtractionWorker } from "../jobs/extract-worker.js";
import { DocumentParseWorker } from "../jobs/parse-worker.js";
import { KnowledgeEmbeddingService } from "../knowledge/embedding-service.js";
import { DoclingParseError, type DoclingParserClient } from "../parsing/docling-client.js";
import { ChangeAnalysisService } from "../services/change-service.js";
import { DocumentService } from "../services/document-service.js";
import { ExtractionService } from "../services/extraction-service.js";
import { KnowledgeService } from "../services/knowledge-service.js";
import { LocalFilesystemStorage } from "../storage/local-storage.js";

loadDotenv({ path: path.resolve(import.meta.dirname, "../../../../.env"), quiet: true });

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_PG_TESTS = Boolean(DATABASE_URL && process.env.TESSIVRA_RUN_PG_TESTS === "1");

describe.skipIf(!RUN_PG_TESTS)("PostgreSQL + Drizzle parsing integration", () => {
  const createdDocIds: string[] = [];
  let tmpDir: string;
  let dbClient: ReturnType<typeof createDatabaseClient>;
  let repository: DrizzleDocumentRepository;
  let storage: LocalFilesystemStorage;

  beforeAll(async () => {
    if (!DATABASE_URL) {
      throw new Error("DATABASE_URL is required for PostgreSQL integration tests");
    }
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tessivra-pg-int-"));
    dbClient = createDatabaseClient(DATABASE_URL);
    repository = new DrizzleDocumentRepository(dbClient.db);
    storage = new LocalFilesystemStorage(tmpDir);
  });

  afterAll(async () => {
    for (const id of createdDocIds) {
      await repository
        .deleteWithStorageRollback(id, (key) => storage.delete(key))
        .catch(() => undefined);
    }
    await dbClient.pool.end();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("persists parsed sections in PostgreSQL and preserves prior results when re-parse fails", async () => {
    const fakeQueue = {
      enqueued: [] as Array<{ documentId: string; attemptId: string; jobGeneration: number }>,
      enqueue(payload: { documentId: string; attemptId: string; jobGeneration: number }) {
        this.enqueued.push(payload);
        return Promise.resolve(`job-${payload.attemptId}`);
      },
    };

    const service = new DocumentService({
      repository,
      storage,
      parseQueue: fakeQueue,
      maxUploadBytes: 1024 * 1024,
    });

    const uniquePayload = Buffer.from(
      `# Refund Policy\n\nIntegration test ${crypto.randomUUID()} allowing 7-day refunds.\n`,
      "utf-8",
    );

    const uploaded = await service.uploadDocument({
      organizationId: `pg-test-org-${crypto.randomUUID().slice(0, 8)}`,
      originalFilename: "pg-refund-policy.txt",
      declaredMimeType: "text/plain",
      buffer: uniquePayload,
    });
    createdDocIds.push(uploaded.id);
    expect(uploaded.status).toBe("queued");
    expect(uploaded.parseGeneration).toBe(1);

    const job1 = fakeQueue.enqueued[0];
    if (!job1) {
      throw new Error("Expected job1 to be enqueued");
    }
    const doclingClient: DoclingParserClient = {
      parseDocument: () =>
        Promise.resolve({
          parserVersion: "docling-2.156.0",
          doclingStatus: "success",
          pageCount: null,
          warnings: [],
          sections: [
            {
              ordinal: 0,
              heading: "Refund Policy",
              headingLevel: 1,
              sectionPath: ["Refund Policy"],
              content: "Allowing 7-day refunds.",
              pageNo: null,
              anchor: {
                kind: "structured_node",
                sectionPath: ["Refund Policy"],
                itemType: "text_section",
                doclingItemRef: "#/txt/sections/0",
              },
            },
          ],
        }),
    };

    const worker1 = new DocumentParseWorker({ repository, storage, doclingClient });
    await worker1.processJob({ jobId: "pg-job-1", rawPayload: job1, retryCount: 0 });

    // Duplicate delivery for same completed attempt must remain idempotent
    await worker1.processJob({ jobId: "pg-job-1", rawPayload: job1, retryCount: 1 });

    const parsedDetail = await service.getDocumentById(uploaded.id);
    expect(parsedDetail.status).toBe("parsed");
    expect(parsedDetail.sections).toHaveLength(1);
    expect(parsedDetail.sections[0]?.content).toBe("Allowing 7-day refunds.");

    // Trigger manual re-parse (generation 2), then simulate non-retryable Docling failure
    const reparsed = await service.reparseDocument(uploaded.id);
    expect(reparsed.parseGeneration).toBe(2);
    const job2 = fakeQueue.enqueued[1];
    if (!job2) {
      throw new Error("Expected job2 to be enqueued");
    }

    const failingWorker = new DocumentParseWorker({
      repository,
      storage,
      doclingClient: {
        parseDocument: () =>
          Promise.reject(
            new DoclingParseError({
              code: "DOCLING_PARSE_FAILED",
              message: "Simulated Docling crash on generation 2",
              retryable: false,
            }),
          ),
      },
    });
    await failingWorker.processJob({ jobId: "pg-job-2", rawPayload: job2, retryCount: 0 });

    const failedDetail = await service.getDocumentById(uploaded.id);
    expect(failedDetail.status).toBe("failed");
    expect(failedDetail.latestParseAttempt?.errorCode).toBe("DOCLING_PARSE_FAILED");
    // Prior successful attempt and sections remain intact
    expect(failedDetail.publishedParseAttempt?.id).toBe(job1.attemptId);
    expect(failedDetail.sections).toHaveLength(1);
    expect(failedDetail.sections[0]?.content).toBe("Allowing 7-day refunds.");

    // Extraction works against published attempt #1, persists claims/evidence/usage, and supports review decisions
    const extractionRepo = new DrizzleExtractionRepository(dbClient.db);
    const mockExtractor = new GeminiKnowledgeExtractor({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-2.5-flash",
      timeoutMs: 5000,
      maxInputTokens: 32000,
      maxOutputTokens: 2048,
    });
    const extractWorker = new DocumentExtractionWorker({
      repository: extractionRepo,
      extractor: mockExtractor,
    });
    const extractionService = new ExtractionService({
      repository: extractionRepo,
      extractQueue: {
        enqueue: async (payload) => {
          await extractWorker.processJob({
            jobId: `pg-ext-${payload.runId}`,
            rawPayload: payload,
            retryCount: 0,
          });
          return `pg-ext-${payload.runId}`;
        },
      },
      aiMode: "mock",
      modelName: "gemini-2.5-flash",
      maxInputTokens: 32000,
      maxOutputTokens: 2048,
      apiKeyConfigured: false,
    });

    const firstExtract = await extractionService.triggerExtraction(uploaded.id, { force: false });
    expect(firstExtract.skipped).toBe(false);

    // Unchanged sections must skip unnecessary re-extraction
    const secondExtract = await extractionService.triggerExtraction(uploaded.id, { force: false });
    expect(secondExtract.skipped).toBe(true);

    const extractedClaims = await extractionService.listClaims({ documentId: uploaded.id });
    expect(extractedClaims).toHaveLength(1);
    const firstExtracted = extractedClaims[0];
    if (!firstExtracted) {
      throw new Error("Expected extracted claim row");
    }
    expect(firstExtracted.reviewStatus).toBe("proposed");
    expect(firstExtracted.evidence[0]?.verbatimQuote).toContain("Allowing 7-day refunds");

    const approved = await extractionService.reviewClaim({
      claimId: firstExtracted.id,
      decision: "approved",
      reviewerIdentity: "pg-test-reviewer",
      decisionNote: "Verified quote in PostgreSQL",
    });
    expect(approved.reviewStatus).toBe("approved");
    expect(approved.decisions).toHaveLength(1);

    const status = await extractionService.getStatusAndUsage({ documentId: uploaded.id });
    expect(status.usageRecords).toHaveLength(1);
    expect(status.usageRecords[0]?.usageSource).toBe("estimated");
  });

  it("links policy versions, detects 7 -> 14 day change, computes grounded impact findings, and preserves review decisions in PostgreSQL", async () => {
    const docContents = new Map<string, { heading: string; text: string }>();

    const parseQueue = {
      enqueue: async (payload: {
        documentId: string;
        attemptId: string;
        jobGeneration: number;
      }) => {
        const entry = docContents.get(payload.documentId);
        if (!entry) return `pg-parse-${payload.attemptId}`;
        const worker = new DocumentParseWorker({
          repository,
          storage,
          doclingClient: {
            parseDocument: () =>
              Promise.resolve({
                parserVersion: "docling-2.156.0",
                doclingStatus: "success",
                pageCount: 1,
                warnings: [],
                sections: [
                  {
                    ordinal: 0,
                    heading: entry.heading,
                    headingLevel: 1,
                    sectionPath: [entry.heading],
                    content: entry.text,
                    pageNo: 1,
                    anchor: {
                      kind: "structured_node",
                      sectionPath: [entry.heading],
                      itemType: "text_section",
                      doclingItemRef: "#/txt/sections/0",
                    },
                  },
                ],
              }),
          },
        });
        await worker.processJob({
          jobId: `pg-parse-${payload.attemptId}`,
          rawPayload: payload,
          retryCount: 0,
        });
        return `pg-parse-${payload.attemptId}`;
      },
    };

    const docService = new DocumentService({
      repository,
      storage,
      parseQueue,
      maxUploadBytes: 1024 * 1024,
    });

    const extractionRepo = new DrizzleExtractionRepository(dbClient.db);
    const extractWorker = new DocumentExtractionWorker({
      repository: extractionRepo,
      extractor: new GeminiKnowledgeExtractor({
        mode: "mock",
        apiKey: "",
        modelName: "gemini-2.5-flash",
        timeoutMs: 5000,
        maxInputTokens: 32000,
        maxOutputTokens: 2048,
      }),
    });
    const extractionService = new ExtractionService({
      repository: extractionRepo,
      extractQueue: {
        enqueue: async (payload) => {
          await extractWorker.processJob({
            jobId: `pg-ext-${payload.runId}`,
            rawPayload: payload,
            retryCount: 0,
          });
          return `pg-ext-${payload.runId}`;
        },
      },
      aiMode: "mock",
      modelName: "gemini-2.5-flash",
      maxInputTokens: 32000,
      maxOutputTokens: 2048,
      apiKeyConfigured: false,
    });

    const nonce = crypto.randomUUID().slice(0, 8);
    const uploadAndPrepare = async (
      filename: string,
      heading: string,
      text: string,
      opts?: { previousDocumentId?: string; logicalTitle?: string },
    ) => {
      const uploaded = await docService.uploadDocument({
        organizationId: `pg-change-org-${nonce}`,
        originalFilename: filename,
        declaredMimeType: "text/plain",
        buffer: Buffer.from(`# ${heading} (${nonce})\n\n${text}\n`, "utf-8"),
        ...(opts?.previousDocumentId ? { previousDocumentId: opts.previousDocumentId } : {}),
        ...(opts?.logicalTitle ? { logicalTitle: opts.logicalTitle } : {}),
      });
      createdDocIds.push(uploaded.id);
      docContents.set(uploaded.id, { heading, text });
      // Manually run parse via reparse-like invocation? uploadDocument already called enqueue BEFORE docContents.set;
      // so trigger a parse explicitly using repository claim OR call worker directly:
      const detail = await docService.getDocumentById(uploaded.id);
      const attemptId = detail.latestParseAttempt?.id;
      if (!attemptId) throw new Error("Expected attemptId");
      await parseQueue.enqueue({
        documentId: uploaded.id,
        attemptId,
        jobGeneration: uploaded.parseGeneration,
      });
      await extractionService.triggerExtraction(uploaded.id, { force: false });
      return uploaded.id;
    };

    const v1Id = await uploadAndPrepare(
      `pg-refund-v1-${nonce}.txt`,
      "Refund Eligibility",
      "Customers can request refunds within 7 calendar days of receiving an order.",
    );
    const v2Id = await uploadAndPrepare(
      `pg-refund-v2-${nonce}.txt`,
      "Refund Eligibility",
      "Customers can request refunds within 14 calendar days of receiving an order.",
      { previousDocumentId: v1Id, logicalTitle: `PG Refund Policy ${nonce}` },
    );
    const sopId = await uploadAndPrepare(
      `pg-sop-${nonce}.txt`,
      "Support Refund Procedure",
      "Customer Support agents must decline refund requests after 7 calendar days during refund processing.",
    );
    const expenseId = await uploadAndPrepare(
      `pg-expense-${nonce}.txt`,
      "Travel Expense Reimbursement",
      "Employees must submit travel expense receipts within 7 calendar days of trip completion.",
    );

    const changeRepo = new DrizzleChangeAnalysisRepository(dbClient.db);
    const changeWorker = new PolicyChangeAnalysisWorker({
      repository: changeRepo,
      changeDetector: new PolicyChangeDetector({
        mode: "mock",
        apiKey: "",
        modelName: "gemini-2.5-flash",
        timeoutMs: 5000,
        maxOutputTokens: 2048,
      }),
    });
    const changeService = new ChangeAnalysisService({
      repository: changeRepo,
      changeQueue: {
        enqueue: async (payload) => {
          await changeWorker.processJob({
            jobId: `pg-chg-${payload.analysisId}`,
            rawPayload: payload,
            retryCount: 0,
          });
          return `pg-chg-${payload.analysisId}`;
        },
      },
      aiMode: "mock",
      modelName: "gemini-2.5-flash",
    });

    const triggered = await changeService.triggerComparison({
      previousDocumentId: v1Id,
      newDocumentId: v2Id,
      force: false,
    });
    expect(triggered.skipped).toBe(false);

    const detail = await changeService.getAnalysisById(triggered.analysis.id);
    expect(detail.executionStatus).toBe("succeeded");
    expect(detail.changes.length).toBeGreaterThanOrEqual(1);
    const refundDiff = detail.changes.find(
      (c) => c.previousValue?.includes("7") && c.newValue?.includes("14"),
    );
    expect(refundDiff).toBeDefined();

    const sopFinding = detail.findings.find((f) => f.affectedDocumentId === sopId);
    expect(sopFinding).toBeDefined();
    expect(sopFinding?.impactClassification).toBe("confirmed_outdated");
    expect(sopFinding?.affectedTeams).toContain("Customer Support");
    expect(detail.findings.find((f) => f.affectedDocumentId === expenseId)).toBeUndefined();

    if (!sopFinding) throw new Error("Expected SOP finding");
    const approved = await changeService.reviewFinding({
      findingId: sopFinding.id,
      decision: "approved",
      reviewerIdentity: "pg-compliance-lead",
      decisionNote: "Create ticket to update Support SOP to 14 days",
    });
    expect(approved.reviewStatus).toBe("approved");
    expect(approved.decisions).toHaveLength(1);
    expect(approved.decisions[0]?.decisionNote).toContain("14 days");
  });

  it("persists pageCoverage, extractionSectionOutcomes, and enforces mode claim fencing in PostgreSQL", async () => {
    const docRepo = new DrizzleDocumentRepository(dbClient.db);
    const extractionRepo = new DrizzleExtractionRepository(dbClient.db);

    const doc = await docRepo.createAndQueueParse({
      organizationId: `pg-cov-org-${crypto.randomUUID().slice(0, 8)}`,
      filename: "coverage-pg-test.pdf",
      mimeType: "application/pdf",
      sizeBytes: 256,
      contentHash: crypto
        .createHash("sha256")
        .update(`coverage-pg-test-${crypto.randomUUID()}`)
        .digest("hex"),
      storageKey: `${crypto.randomUUID()}.pdf`,
    });
    createdDocIds.push(doc.document.id);

    const claimParse = await docRepo.claimParseAttempt({
      documentId: doc.document.id,
      attemptId: doc.parseAttempt.id,
      jobGeneration: doc.parseAttempt.jobGeneration,
      pgBossJobId: "boss-parse-cov-1",
    });
    expect(claimParse.claimed).toBe(true);

    const normalized = [
      {
        ordinal: 0,
        heading: "Scope",
        headingLevel: 1,
        sectionPath: ["Scope"],
        content: "Platforms shall not use false urgency dark patterns against buyers.",
        contentHash: crypto
          .createHash("sha256")
          .update("Platforms shall not use false urgency dark patterns against buyers.")
          .digest("hex"),
        pageNo: 1,
        pageEnd: 1,
        anchor: {
          kind: "pdf_bbox" as const,
          pageNo: 1,
          bbox: null,
          charspan: null,
          doclingItemRef: "#/texts/0",
          sectionPath: ["Scope"],
        },
      },
    ];

    const completedParse = await docRepo.completeParseSuccess({
      documentId: doc.document.id,
      attemptId: doc.parseAttempt.id,
      jobGeneration: doc.parseAttempt.jobGeneration,
      parserVersion: "docling-2.156.0",
      doclingStatus: "success",
      pageCount: 2,
      pageCoverage: {
        totalPages: 2,
        parsedPages: [1],
        failedPages: [2],
        coverageRatio: 0.5,
      },
      sections: normalized,
    });
    expect(completedParse.published).toBe(true);

    const docDetail = await docRepo.findById(doc.document.id);
    expect(docDetail?.publishedAttempt?.doclingStatus).toBe("partial_success");
    expect(docDetail?.publishedAttempt?.parsedPagesCount).toBe(1);
    expect(docDetail?.publishedAttempt?.failedPagesCount).toBe(1);
    expect(docDetail?.sections[0]?.pageEnd).toBe(1);

    // Queue a live run and prove a mock worker is fenced out
    const reqRun = await extractionRepo.requestExtractionRun({
      documentId: doc.document.id,
      aiMode: "live",
      modelName: "gemini-3.5-flash-lite",
      force: true,
    });
    expect(reqRun).not.toBeNull();
    if (!reqRun) throw new Error("Expected extraction run");

    const blockedMockClaim = await extractionRepo.claimExtractionRun({
      documentId: doc.document.id,
      runId: reqRun.run.id,
      jobGeneration: reqRun.run.jobGeneration,
      pgBossJobId: "rogue-mock-job",
      expectedAiMode: "mock",
    });
    expect(blockedMockClaim.claimed).toBe(false);
    if (!blockedMockClaim.claimed) {
      expect(blockedMockClaim.reason).toBe("ai_mode_mismatch");
    }

    const allowedLiveClaim = await extractionRepo.claimExtractionRun({
      documentId: doc.document.id,
      runId: reqRun.run.id,
      jobGeneration: reqRun.run.jobGeneration,
      pgBossJobId: "live-job-1",
      expectedAiMode: "live",
    });
    expect(allowedLiveClaim.claimed).toBe(true);
    if (!allowedLiveClaim.claimed) throw new Error("Expected live claim");

    const sec = allowedLiveClaim.sections[0];
    if (!sec) throw new Error("Expected section");
    const secId = sec.id;
    await extractionRepo.completeExtractionSuccess({
      documentId: doc.document.id,
      runId: reqRun.run.id,
      jobGeneration: reqRun.run.jobGeneration,
      verifiedClaims: [],
      flaggedCount: 0,
      rejectedCount: 1,
      rejectedCandidates: [
        {
          sectionId: secId,
          chunkIndex: 0,
          category: "requirement",
          claimStatement: "Hallucinated claim rejected cleanly",
          subject: "Platform",
          predicate: "must comply",
          objectValue: "fake obligation",
          candidatePayload: { claimStatement: "Hallucinated claim rejected cleanly" },
          rejectionStage: "evidence_verification",
          reason: "Verbatim quotation not found in section",
          rejectionReason: "Verbatim quotation not found in section",
          validationIssues: [],
          evidenceVerificationResult: [
            {
              sectionId: secId,
              verbatimQuote: "nonexistent quote",
              matched: false,
              reason: "Verbatim quotation not found in section",
            },
          ],
        },
      ],
      usageRecords: [],
      sectionCounts: {
        totalSectionsCount: 1,
        evaluatedSectionsCount: 1,
        failedSectionsCount: 0,
        skippedSectionsCount: 0,
      },
      sectionOutcomes: [
        {
          sectionId: secId,
          chunkIndex: 0,
          chunkCount: 1,
          sectionHeading: "Scope",
          pageStart: 1,
          pageEnd: 1,
          outcome: "no_relevant_claims",
          aiMode: "live",
          modelName: "gemini-3.5-flash-lite",
          claimCount: 0,
          inputTokens: 150,
          outputTokens: 30,
          totalTokens: 180,
          failureReason: null,
        },
      ],
    });

    const statusSummary = await extractionRepo.getStatusAndUsage({ documentId: doc.document.id });
    expect(statusSummary.sectionOutcomes).toHaveLength(1);
    expect(statusSummary.sectionOutcomes[0]?.outcome).toBe("no_relevant_claims");
    expect(statusSummary.runs[0]?.evaluatedSectionsCount).toBe(1);

    const activeClaims = await extractionRepo.listClaims({
      documentId: doc.document.id,
      includeHistorical: true,
    });
    expect(activeClaims).toHaveLength(0);

    const rejected = await extractionRepo.listRejectedCandidates({
      documentId: doc.document.id,
    });
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.rejectionStage).toBe("evidence_verification");
    expect(rejected[0]?.aiMode).toBe("live");

    // Retrying or replaying the terminal run must be strictly fenced and never duplicate outcomes/claims
    const replayClaim = await extractionRepo.claimExtractionRun({
      documentId: doc.document.id,
      runId: reqRun.run.id,
      jobGeneration: reqRun.run.jobGeneration,
      pgBossJobId: "live-job-replay",
      expectedAiMode: "live",
    });
    expect(replayClaim.claimed).toBe(false);
    if (!replayClaim.claimed) {
      expect(replayClaim.reason).toBe("terminal_succeeded");
    }

    // Also test genuine retry-wait transition (attempt 0 transient failure -> attempt 1 success)
    const retryReq = await extractionRepo.requestExtractionRun({
      documentId: doc.document.id,
      aiMode: "live",
      modelName: "gemini-3.5-flash-lite",
      force: true,
    });
    expect(retryReq).not.toBeNull();
    if (!retryReq) throw new Error("Expected retry extraction run");

    const firstClaim = await extractionRepo.claimExtractionRun({
      documentId: doc.document.id,
      runId: retryReq.run.id,
      jobGeneration: retryReq.run.jobGeneration,
      pgBossJobId: "live-job-attempt-0",
      expectedAiMode: "live",
    });
    expect(firstClaim.claimed).toBe(true);

    await extractionRepo.completeExtractionRetryWait({
      documentId: doc.document.id,
      runId: retryReq.run.id,
      jobGeneration: retryReq.run.jobGeneration,
      errorCode: "GEMINI_TIMEOUT",
      errorCategory: "network",
      errorMessage: "Transient timeout on attempt 0",
      usageRecords: [],
    });

    const secondClaim = await extractionRepo.claimExtractionRun({
      documentId: doc.document.id,
      runId: retryReq.run.id,
      jobGeneration: retryReq.run.jobGeneration,
      pgBossJobId: "live-job-attempt-1",
      expectedAiMode: "live",
    });
    expect(secondClaim.claimed).toBe(true);

    const claimOutcomeInputs = [
      {
        sectionId: secId,
        chunkIndex: 0,
        chunkCount: 1,
        sectionHeading: "Scope",
        pageStart: 1,
        pageEnd: 1,
        outcome: "extracted_claims" as const,
        aiMode: "live" as const,
        modelName: "gemini-3.5-flash-lite",
        claimCount: 1,
        inputTokens: 120,
        outputTokens: 60,
        totalTokens: 180,
        failureReason: null,
      },
    ];
    const retryVerified = verifyAndGroundClaims(
      [
        {
          category: "prohibition",
          claimStatement: "Platforms shall not use false urgency dark patterns against buyers.",
          subject: "Platforms",
          predicate: "shall not use",
          objectValue: "false urgency dark patterns against buyers",
          conditions: [],
          evidence: [
            {
              sectionId: secId,
              verbatimQuote: "Platforms shall not use false urgency dark patterns against buyers.",
            },
          ],
        },
      ],
      [sec],
    );
    await extractionRepo.completeExtractionSuccess({
      documentId: doc.document.id,
      runId: retryReq.run.id,
      jobGeneration: retryReq.run.jobGeneration,
      verifiedClaims: retryVerified.verifiedClaims,
      flaggedCount: retryVerified.flaggedCount,
      rejectedCount: retryVerified.rejectedClaims.length,
      usageRecords: [],
      sectionCounts: {
        totalSectionsCount: 1,
        evaluatedSectionsCount: 1,
        failedSectionsCount: 0,
        skippedSectionsCount: 0,
      },
      sectionOutcomes: claimOutcomeInputs,
    });

    const afterRetryStatus = await extractionRepo.getStatusAndUsage({
      documentId: doc.document.id,
    });
    const latestRetryRunOutcomes = afterRetryStatus.sectionOutcomes.filter(
      (o) => o.extractionRunId === retryReq.run.id,
    );
    expect(latestRetryRunOutcomes).toHaveLength(1);
    const claimsAfterRetry = await extractionRepo.listClaims({ documentId: doc.document.id });
    expect(claimsAfterRetry).toHaveLength(1);
  });

  it("Sprint 1 end-to-end: resolves entities, syncs halfvec/tsvector hybrid search, supersedes v1 -> v2, detects cross-doc contradictions, and exposes /api/knowledge", async () => {
    const extractionRepo = new DrizzleExtractionRepository(dbClient.db);
    const knowledgeRepo = new DrizzleKnowledgeRepository(dbClient.db, extractionRepo);
    const embeddingService = new KnowledgeEmbeddingService({
      mode: "mock",
      apiKey: "",
      embeddingModel: "gemini-embedding-001",
      dimensions: 1536,
      timeoutMs: 5000,
    });
    const knowledgeService = new KnowledgeService({
      repository: knowledgeRepo,
      embeddingService,
    });

    const docContents = new Map<string, { heading: string; text: string }>();
    const parseQueue = {
      enqueue: async (payload: {
        documentId: string;
        attemptId: string;
        jobGeneration: number;
      }) => {
        const entry = docContents.get(payload.documentId);
        if (!entry) return `pg-s1-parse-${payload.attemptId}`;
        const worker = new DocumentParseWorker({
          repository,
          storage,
          doclingClient: {
            parseDocument: () =>
              Promise.resolve({
                parserVersion: "docling-2.156.0",
                doclingStatus: "success",
                pageCount: 1,
                warnings: [],
                sections: [
                  {
                    ordinal: 0,
                    heading: entry.heading,
                    headingLevel: 1,
                    sectionPath: [entry.heading],
                    content: entry.text,
                    pageNo: 1,
                    anchor: {
                      kind: "structured_node",
                      sectionPath: [entry.heading],
                      itemType: "text_section",
                      doclingItemRef: "#/txt/sections/0",
                    },
                  },
                ],
              }),
          },
        });
        await worker.processJob({
          jobId: `pg-s1-parse-${payload.attemptId}`,
          rawPayload: payload,
          retryCount: 0,
        });
        return `pg-s1-parse-${payload.attemptId}`;
      },
    };

    const docService = new DocumentService({
      repository,
      storage,
      parseQueue,
      maxUploadBytes: 1024 * 1024,
    });

    const extractWorker = new DocumentExtractionWorker({
      repository: extractionRepo,
      extractor: new GeminiKnowledgeExtractor({
        mode: "mock",
        apiKey: "",
        modelName: "gemini-2.5-flash",
        timeoutMs: 5000,
        maxInputTokens: 32000,
        maxOutputTokens: 2048,
      }),
      onExtractionPublished: ({ documentId, runId }) =>
        knowledgeService.syncDocumentKnowledge({ documentId, extractionRunId: runId }),
    });
    const extractionService = new ExtractionService({
      repository: extractionRepo,
      extractQueue: {
        enqueue: async (payload) => {
          await extractWorker.processJob({
            jobId: `pg-s1-ext-${payload.runId}`,
            rawPayload: payload,
            retryCount: 0,
          });
          return `pg-s1-ext-${payload.runId}`;
        },
      },
      aiMode: "mock",
      modelName: "gemini-2.5-flash",
      maxInputTokens: 32000,
      maxOutputTokens: 2048,
      apiKeyConfigured: false,
    });

    const changeRepo = new DrizzleChangeAnalysisRepository(dbClient.db);
    const changeWorker = new PolicyChangeAnalysisWorker({
      repository: changeRepo,
      changeDetector: new PolicyChangeDetector({
        mode: "mock",
        apiKey: "",
        modelName: "gemini-2.5-flash",
        timeoutMs: 5000,
        maxOutputTokens: 2048,
      }),
      onAnalysisPublished: (ev) => knowledgeRepo.materializeAnalysisKnowledge(ev),
    });
    const changeService = new ChangeAnalysisService({
      repository: changeRepo,
      changeQueue: {
        enqueue: async (payload) => {
          await changeWorker.processJob({
            jobId: `pg-s1-chg-${payload.analysisId}`,
            rawPayload: payload,
            retryCount: 0,
          });
          return `pg-s1-chg-${payload.analysisId}`;
        },
      },
      aiMode: "mock",
      modelName: "gemini-2.5-flash",
    });

    const nonce = crypto.randomUUID().slice(0, 8);
    const ingestDoc = async (
      filename: string,
      heading: string,
      text: string,
      opts?: { previousDocumentId?: string; logicalTitle?: string },
    ) => {
      const uploaded = await docService.uploadDocument({
        organizationId: "default",
        originalFilename: filename,
        declaredMimeType: "text/plain",
        buffer: Buffer.from(`# ${heading} (${nonce})\n\n${text}\n`, "utf-8"),
        ...(opts?.previousDocumentId ? { previousDocumentId: opts.previousDocumentId } : {}),
        ...(opts?.logicalTitle ? { logicalTitle: opts.logicalTitle } : {}),
      });
      createdDocIds.push(uploaded.id);
      docContents.set(uploaded.id, { heading, text });
      const detail = await docService.getDocumentById(uploaded.id);
      const attemptId = detail.latestParseAttempt?.id;
      if (!attemptId) throw new Error("Expected attemptId");
      await parseQueue.enqueue({
        documentId: uploaded.id,
        attemptId,
        jobGeneration: uploaded.parseGeneration,
      });
      await extractionService.triggerExtraction(uploaded.id, { force: false });
      return uploaded.id;
    };

    const v1Id = await ingestDoc(
      `sprint1-refund-v1-${nonce}.txt`,
      "Refund Eligibility",
      "Customers may request refunds within 7 calendar days of receiving an order.",
    );
    const sopId = await ingestDoc(
      `sprint1-sop-${nonce}.txt`,
      "Refund SOP",
      "Customer Support agents must decline refund requests submitted after 7 calendar days during refund processing.",
    );
    const faqId = await ingestDoc(
      `sprint1-faq-${nonce}.txt`,
      "Customer FAQ",
      "Refunds must be requested within 7 calendar days of delivery.",
    );
    const templateId = await ingestDoc(
      `sprint1-template-${nonce}.txt`,
      "Customer Support Template",
      "Customer Support agents inform customers that refunds are restricted to 7 calendar days from receipt.",
    );
    const travelId = await ingestDoc(
      `sprint1-travel-${nonce}.txt`,
      "Travel Expense Policy",
      "Employees must submit travel expense receipts within 7 calendar days of trip completion.",
    );

    const v2Id = await ingestDoc(
      `sprint1-refund-v2-${nonce}.txt`,
      "Refund Eligibility",
      "Customers may request refunds within 14 calendar days of receiving an order.",
      { previousDocumentId: v1Id, logicalTitle: `Sprint1 Refund Policy ${nonce}` },
    );

    // 1. Version comparison v1 -> v2 + supersession + affected SOP/FAQ/Template vs unaffected Travel
    const analysisRes = await changeService.triggerComparison({
      previousDocumentId: v1Id,
      newDocumentId: v2Id,
      force: false,
    });
    const analysis = await changeService.getAnalysisById(analysisRes.analysis.id);
    expect(analysis.executionStatus).toBe("succeeded");
    expect(analysis.changes.some((c) => c.changeType === "modified")).toBe(true);
    expect(analysis.supersessionsCount).toBeGreaterThanOrEqual(1);
    expect(analysis.contradictionsCount).toBeGreaterThanOrEqual(1);

    expect(
      analysis.findings.some(
        (f) => f.affectedDocumentId === sopId && f.impactClassification === "confirmed_outdated",
      ),
    ).toBe(true);
    expect(analysis.findings.some((f) => f.affectedDocumentId === faqId)).toBe(true);
    expect(analysis.findings.some((f) => f.affectedDocumentId === templateId)).toBe(true);
    expect(analysis.findings.some((f) => f.affectedDocumentId === travelId)).toBe(false);

    // Historical v1 claim preserved & transitioned to superseded, never deleted or auto-approved
    const v1Claims = await extractionService.listClaims({
      documentId: v1Id,
      includeHistorical: true,
    });
    expect(v1Claims.length).toBeGreaterThanOrEqual(1);
    expect(v1Claims[0]?.temporalStatus).toBe("superseded");
    expect(v1Claims[0]?.supersededByClaimId).toBeTruthy();

    // 2. HTTP /api/knowledge/* endpoints
    let activeHttpOrg = "default";
    const app = createApp({
      env: { CORS_ORIGIN: "http://localhost:5173" },
      checkDatabase: () => checkDatabaseHealth(dbClient.pool),
      authResolver: () =>
        Promise.resolve({
          userId: "user-pg-int",
          userEmail: "pg-sprint2-reviewer@tessivra.local",
          userName: "PG Reviewer",
          organizationId: activeHttpOrg,
          organizationName: "PG Org",
          organizationSlug: "pg-org",
          role: "owner",
          reviewerIdentity: "PG Reviewer <pg-sprint2-reviewer@tessivra.local>",
        }),
      documentService: docService,
      extractionService,
      changeService,
      knowledgeService,
    });

    const entitiesRes = await request(app).get(
      "/api/knowledge/entities?q=customer%20support&limit=50",
    );
    expect(entitiesRes.status).toBe(200);
    const entitiesBody = entitiesRes.body as {
      items: Array<{ id: string; canonicalName: string; entityType: string }>;
    };
    expect(
      entitiesBody.items.some((e) => e.canonicalName.toLowerCase().includes("customer support")),
    ).toBe(true);

    // Default hybrid search excludes superseded v1 and ranks active 14-day refund higher
    const hybridDefault = await request(app).get(
      "/api/knowledge/search?q=refund%20calendar%20days&mode=hybrid&limit=10",
    );
    expect(hybridDefault.status).toBe(200);
    const hybridDefaultBody = hybridDefault.body as {
      items: Array<{ claim: { id: string; documentId: string }; temporalStatus: string }>;
    };
    expect(hybridDefaultBody.items.some((item) => item.claim.documentId === v2Id)).toBe(true);
    expect(hybridDefaultBody.items.some((item) => item.claim.documentId === v1Id)).toBe(false);

    // Historical toggle reveals superseded v1 claim
    const hybridHist = await request(app).get(
      "/api/knowledge/search?q=refund%20calendar%20days&mode=hybrid&includeHistorical=true&limit=20",
    );
    expect(hybridHist.status).toBe(200);
    const hybridHistBody = hybridHist.body as {
      items: Array<{ claim: { id: string; documentId: string }; temporalStatus: string }>;
    };
    expect(hybridHistBody.items.some((item) => item.claim.documentId === v1Id)).toBe(true);

    // Spoofed cross-org query parameter must be rejected (403); authenticated other-org returns 0 hits
    const spoofedOrgSearch = await request(app).get(
      "/api/knowledge/search?q=refund&organizationId=other-org&mode=fts",
    );
    expect(spoofedOrgSearch.status).toBe(403);

    activeHttpOrg = "other-org";
    const otherOrgSearch = await request(app).get("/api/knowledge/search?q=refund&mode=fts");
    expect(otherOrgSearch.status).toBe(200);
    expect((otherOrgSearch.body as { total: number }).total).toBe(0);
    activeHttpOrg = "default";

    // Vector-only mode exercises pgvector halfvec HNSW similarity query
    const vecSearch = await request(app).get(
      "/api/knowledge/search?q=refund%20days&mode=vector&limit=5",
    );
    expect(vecSearch.status).toBe(200);
    expect((vecSearch.body as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(1);

    // Contradictions endpoint exposes proposed contradictions (never auto-approved)
    const contradictionsRes = await request(app).get(
      `/api/knowledge/contradictions?documentId=${v2Id}&status=proposed&limit=20`,
    );
    expect(contradictionsRes.status).toBe(200);
    const contradictionsBody = contradictionsRes.body as {
      items: Array<{
        id: string;
        status: string;
        sourceDocumentId: string | null;
        targetDocumentId: string | null;
      }>;
    };
    expect(
      contradictionsBody.items.some(
        (rel) => rel.sourceDocumentId === v2Id || rel.targetDocumentId === v2Id,
      ),
    ).toBe(true);

    // Idempotent embedding sync skips already-embedded claims on second pass
    const syncSecond = await request(app)
      .post("/api/knowledge/embeddings/sync")
      .send({ documentId: v2Id });
    expect(syncSecond.status).toBe(200);
    const syncBody = syncSecond.body as { generated: number; skippedUnchanged: number };
    expect(syncBody.generated).toBe(0);
    expect(syncBody.skippedUnchanged).toBeGreaterThanOrEqual(1);

    // 3. Sprint 2 PG end-to-end: impact findings metadata, filters, idempotent concurrency review, and v2 -> v3 finding versioning
    const filteredFindingsRes = await request(app).get(
      `/api/impact-findings?analysisId=${analysis.id}&documentId=${sopId}&relationshipType=direct&severity=high`,
    );
    expect(filteredFindingsRes.status).toBe(200);
    const filteredFindingsBody = filteredFindingsRes.body as {
      items: Array<{
        id: string;
        findingVersion: number;
        version: number;
        relationshipType: string;
        severity: string;
        confidenceRationale: string | null;
        previousRuleSummary: string | null;
        revisedRuleSummary: string | null;
      }>;
      total: number;
    };
    expect(filteredFindingsBody.total).toBeGreaterThanOrEqual(1);
    const sopFindingV1V2 = filteredFindingsBody.items[0];
    if (!sopFindingV1V2) throw new Error("Expected sopFindingV1V2");
    expect(sopFindingV1V2.findingVersion).toBe(1);
    expect(sopFindingV1V2.version).toBe(1);
    expect(sopFindingV1V2.relationshipType).toBe("direct");
    expect(sopFindingV1V2.confidenceRationale).toContain("evidence completeness");
    expect(sopFindingV1V2.previousRuleSummary).toContain("7 calendar days");
    expect(sopFindingV1V2.revisedRuleSummary).toContain("14 calendar days");

    const spoofedOrgFindings = await request(app).get(
      `/api/impact-findings?analysisId=${analysis.id}&organizationId=other-tenant`,
    );
    expect(spoofedOrgFindings.status).toBe(403);

    activeHttpOrg = "other-tenant";
    const otherOrgFindings = await request(app).get(
      `/api/impact-findings?analysisId=${analysis.id}`,
    );
    expect(otherOrgFindings.status).toBe(200);
    expect((otherOrgFindings.body as { total: number }).total).toBe(0);
    activeHttpOrg = "default";

    // Approve with idempotencyKey + expectedVersion in PG transaction
    const pgIdemKey = `pg-idem-${nonce}`;
    const pgApprove = await request(app)
      .post(`/api/impact-findings/${sopFindingV1V2.id}/approve`)
      .send({
        reviewer: "pg-sprint2-reviewer",
        note: "Update SOP to 14 days",
        idempotencyKey: pgIdemKey,
        expectedVersion: 1,
      });
    expect(pgApprove.status).toBe(200);
    const pgApprovedBody = pgApprove.body as {
      finding: {
        version: number;
        reviewStatus: string;
        decisions: Array<{
          action: string;
          findingVersion: number;
          evidenceSnapshot: { affectedDocumentEvidence: unknown[] } | null;
        }>;
      };
    };
    expect(pgApprovedBody.finding.version).toBe(2);
    expect(pgApprovedBody.finding.reviewStatus).toBe("approved");
    expect(pgApprovedBody.finding.decisions).toHaveLength(1);
    expect(pgApprovedBody.finding.decisions[0]?.action).toBe("approve");
    expect(
      pgApprovedBody.finding.decisions[0]?.evidenceSnapshot?.affectedDocumentEvidence.length,
    ).toBeGreaterThanOrEqual(1);

    // Replay same idempotencyKey -> idempotent without duplicate audit decision row
    const pgReplay = await request(app)
      .post(`/api/impact-findings/${sopFindingV1V2.id}/approve`)
      .send({
        reviewer: "pg-sprint2-reviewer",
        note: "Update SOP to 14 days",
        idempotencyKey: pgIdemKey,
        expectedVersion: 1,
      });
    expect(pgReplay.status).toBe(200);
    const pgDecisionsAfterReplay = await request(app).get(
      `/api/impact-findings/${sopFindingV1V2.id}/decisions`,
    );
    expect((pgDecisionsAfterReplay.body as { items: unknown[] }).items).toHaveLength(1);

    // Stale expectedVersion conflict -> 409
    const pgConflict = await request(app)
      .post(`/api/impact-findings/${sopFindingV1V2.id}/reject`)
      .send({ reviewer: "pg-other", idempotencyKey: `pg-idem-2-${nonce}`, expectedVersion: 1 });
    expect(pgConflict.status).toBe(409);

    // Upload v3 (21 calendar days) on same logical chain and run v2 -> v3 comparison:
    // verifies new findingVersion=2 with previousFindingId preserved while v1->v2 decision history stays intact!
    const v3Id = await ingestDoc(
      `sprint2-refund-v3-${nonce}.txt`,
      "Refund Eligibility",
      "Customers may request refunds within 21 calendar days of receiving an order.",
      { previousDocumentId: v2Id },
    );
    const analysisV2V3Res = await changeService.triggerComparison({
      previousDocumentId: v2Id,
      newDocumentId: v3Id,
      force: false,
    });
    const analysisV2V3 = await changeService.getAnalysisById(analysisV2V3Res.analysis.id);
    expect(analysisV2V3.executionStatus).toBe("succeeded");
    const sopFindingV2V3 = analysisV2V3.findings.find((f) => f.affectedDocumentId === sopId);
    expect(sopFindingV2V3).toBeDefined();
    expect(sopFindingV2V3?.findingVersion).toBe(2);
    expect(sopFindingV2V3?.previousFindingId).toBe(sopFindingV1V2.id);
    expect(sopFindingV2V3?.reviewStatus).toBe("proposed");

    // Original v1 -> v2 finding & decision audit remain preserved intact
    const preservedV1V2Decisions = await request(app).get(
      `/api/impact-findings/${sopFindingV1V2.id}/decisions`,
    );
    expect(preservedV1V2Decisions.status).toBe(200);
    expect((preservedV1V2Decisions.body as { items: unknown[] }).items).toHaveLength(1);
  }, 15_000);
});
