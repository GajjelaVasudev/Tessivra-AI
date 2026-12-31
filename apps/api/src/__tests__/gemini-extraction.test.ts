import crypto from "node:crypto";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import {
  GeminiKnowledgeExtractor,
  selectBetterDocumentClassification,
  type KnowledgeExtractor,
} from "../ai/gemini-extractor.js";
import { computeEstimatedCostUsd, parseCustomModelPricing } from "../ai/gemini-pricing.js";
import { createApp } from "../app.js";
import { parseEnv } from "../config/env.js";
import {
  computeSectionsSignature,
  type ClaimDetailRecord,
  type ClaimExtractionRunResult,
  type ExtractionRepository,
  type RequestExtractionResult,
} from "../db/extraction-repository.js";
import type {
  AiUsageRecordRow,
  ClaimCategory,
  ClaimEvidenceRow,
  ClaimReviewDecisionRow,
  ClaimReviewStatus,
  ClaimRow,
  ClaimValidationStatus,
  DocumentMimeType,
  DocumentRow,
  DocumentSectionRow,
  EvidenceAnchor,
  ExtractionRunRow,
} from "../db/schema.js";
import type { DocumentClassificationResult } from "../extraction/document-classifier.js";
import { verifyAndGroundClaims } from "../extraction/evidence-validator.js";
import type { ExtractJobPayload, ExtractQueue } from "../jobs/extract-queue.js";
import { DocumentExtractionWorker } from "../jobs/extract-worker.js";
import { AppError } from "../middleware/error-handler.js";
import { DocumentService } from "../services/document-service.js";
import { ExtractionService } from "../services/extraction-service.js";

function makeSection(overrides: Partial<DocumentSectionRow> = {}): DocumentSectionRow {
  const id = overrides.id ?? crypto.randomUUID();
  const anchor: EvidenceAnchor = overrides.anchor ?? {
    kind: "pdf_bbox",
    pageNo: 1,
    bbox: { l: 72, t: 720, r: 520, b: 680, coordOrigin: "BOTTOMLEFT" },
    charspan: [0, 62],
    doclingItemRef: "#/texts/0",
    sectionPath: ["Refund Policy"],
  };
  const content =
    overrides.content ??
    "Customers may request a full refund within 7 calendar days if the receipt is provided.";
  return {
    id,
    documentId: overrides.documentId ?? crypto.randomUUID(),
    parseAttemptId: overrides.parseAttemptId ?? crypto.randomUUID(),
    ordinal: overrides.ordinal ?? 0,
    heading: overrides.heading ?? "Refund Policy",
    headingLevel: overrides.headingLevel ?? 1,
    sectionPath: overrides.sectionPath ?? ["Refund Policy"],
    content,
    contentHash: overrides.contentHash ?? crypto.createHash("sha256").update(content).digest("hex"),
    pageNo: overrides.pageNo === undefined ? 1 : overrides.pageNo,
    pageEnd:
      overrides.pageEnd !== undefined
        ? overrides.pageEnd
        : overrides.pageNo === undefined
          ? 1
          : overrides.pageNo,
    anchor,
    createdAt: new Date("2026-12-05T00:00:00.000Z"),
  };
}

class InMemoryExtractionRepo implements ExtractionRepository {
  public readonly documents = new Map<string, DocumentRow>();
  public readonly sectionsByAttempt = new Map<string, DocumentSectionRow[]>();
  public readonly runs = new Map<string, ExtractionRunRow>();
  public readonly claims = new Map<string, ClaimRow>();
  public readonly evidence = new Map<string, ClaimEvidenceRow[]>();
  public readonly decisions = new Map<string, ClaimReviewDecisionRow[]>();
  public readonly usageRecords: AiUsageRecordRow[] = [];

  seedParsedDocument(input: {
    filename: string;
    mimeType?: DocumentMimeType;
    sections: Array<Partial<DocumentSectionRow>>;
  }): { document: DocumentRow; parseAttemptId: string; sections: DocumentSectionRow[] } {
    const docId = crypto.randomUUID();
    const parseAttemptId = crypto.randomUUID();
    const now = new Date();
    const doc: DocumentRow = {
      id: docId,
      organizationId: "default",
      filename: input.filename,
      mimeType: input.mimeType ?? "application/pdf",
      sizeBytes: 1024,
      storageKey: `${docId}.pdf`,
      contentHash: crypto.createHash("sha256").update(docId).digest("hex"),
      status: "parsed",
      parseGeneration: 1,
      activeParseAttemptId: parseAttemptId,
      extractionGeneration: 0,
      activeExtractionRunId: null,
      logicalDocumentId: null,
      versionNumber: 1,
      previousVersionId: null,
      createdAt: now,
      updatedAt: now,
    };
    const builtSections = input.sections.map((s, idx) =>
      makeSection({ ...s, documentId: docId, parseAttemptId, ordinal: idx }),
    );
    this.documents.set(docId, doc);
    this.sectionsByAttempt.set(parseAttemptId, builtSections);
    return { document: doc, parseAttemptId, sections: builtSections };
  }

  requestExtractionRun(input: {
    documentId: string;
    aiMode: "mock" | "disabled" | "live";
    modelName: string;
    force: boolean;
  }): Promise<RequestExtractionResult | null> {
    const doc = this.documents.get(input.documentId);
    if (!doc) return Promise.resolve(null);
    if (!doc.activeParseAttemptId) {
      return Promise.reject(new AppError(409, "DOCUMENT_NOT_PARSED", "Not parsed"));
    }
    const sections = this.sectionsByAttempt.get(doc.activeParseAttemptId) ?? [];
    if (sections.length === 0) {
      return Promise.reject(new AppError(409, "NO_SECTIONS_AVAILABLE", "No sections"));
    }

    const active = [...this.runs.values()].find(
      (r) =>
        r.documentId === doc.id &&
        (r.executionStatus === "queued" || r.executionStatus === "processing"),
    );
    if (active) {
      return Promise.reject(
        new AppError(409, "EXTRACTION_ALREADY_IN_PROGRESS", "Extraction already running"),
      );
    }

    const signature = computeSectionsSignature(sections);
    if (!input.force && doc.activeExtractionRunId) {
      const published = this.runs.get(doc.activeExtractionRunId);
      if (
        published &&
        published.executionStatus === "succeeded" &&
        published.parseAttemptId === doc.activeParseAttemptId &&
        published.sectionsSignature === signature &&
        published.aiMode === input.aiMode &&
        published.modelName === input.modelName
      ) {
        return Promise.resolve({ alreadyUpToDate: true, run: published });
      }
    }

    const nextGen = doc.extractionGeneration + 1;
    this.documents.set(doc.id, { ...doc, extractionGeneration: nextGen, updatedAt: new Date() });
    const run: ExtractionRunRow = {
      id: crypto.randomUUID(),
      documentId: doc.id,
      parseAttemptId: doc.activeParseAttemptId,
      jobGeneration: nextGen,
      attemptNumber: 1,
      pgBossJobId: null,
      executionStatus: "queued",
      aiMode: input.aiMode,
      modelName: input.modelName,
      sectionsSignature: signature,
      documentCategory: null,
      classificationConfidence: null,
      classificationReasoning: null,
      classificationEvidence: [],
      claimsExtractedCount: null,
      claimsFlaggedCount: null,
      claimsRejectedCount: null,
      totalSectionsCount: null,
      evaluatedSectionsCount: null,
      failedSectionsCount: null,
      skippedSectionsCount: null,
      errorCode: null,
      errorCategory: null,
      errorMessage: null,
      isPublished: false,
      startedAt: null,
      completedAt: null,
      createdAt: new Date(),
    };
    this.runs.set(run.id, run);
    return Promise.resolve({ alreadyUpToDate: false, run });
  }

  recordBossJobId(runId: string, pgBossJobId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (run) this.runs.set(runId, { ...run, pgBossJobId });
    return Promise.resolve();
  }

  markRunEnqueueFailed(input: {
    documentId: string;
    runId: string;
    jobGeneration: number;
    errorCode: string;
    errorCategory: string;
    errorMessage: string;
  }): Promise<void> {
    return this.completeExtractionFailure({ ...input, usageRecords: [] });
  }

  claimExtractionRun(input: {
    documentId: string;
    runId: string;
    jobGeneration: number;
    pgBossJobId: string | null;
  }): Promise<ClaimExtractionRunResult> {
    const doc = this.documents.get(input.documentId);
    const run = this.runs.get(input.runId);
    if (!doc || !run) return Promise.resolve({ claimed: false, reason: "missing" });
    if (doc.extractionGeneration !== input.jobGeneration) {
      return Promise.resolve({ claimed: false, reason: "stale" });
    }
    if (run.executionStatus !== "queued" && run.executionStatus !== "processing") {
      return Promise.resolve({ claimed: false, reason: "terminal" });
    }
    const nextAttempt = run.startedAt ? run.attemptNumber + 1 : run.attemptNumber;
    this.runs.set(run.id, {
      ...run,
      attemptNumber: nextAttempt,
      executionStatus: "processing",
      startedAt: run.startedAt ?? new Date(),
      pgBossJobId: input.pgBossJobId ?? run.pgBossJobId,
    });
    return Promise.resolve({
      claimed: true,
      documentId: doc.id,
      filename: doc.filename,
      parseAttemptId: run.parseAttemptId,
      sections: this.sectionsByAttempt.get(run.parseAttemptId) ?? [],
    });
  }

  completeExtractionSuccess(input: {
    documentId: string;
    runId: string;
    jobGeneration: number;
    classification?: DocumentClassificationResult;
    verifiedClaims: ReturnType<typeof verifyAndGroundClaims>["verifiedClaims"];
    flaggedCount?: number;
    rejectedCount: number;
    usageRecords: Awaited<ReturnType<KnowledgeExtractor["extractClaims"]>>["usageRecords"];
  }): Promise<{ published: boolean }> {
    const doc = this.documents.get(input.documentId);
    const run = this.runs.get(input.runId);
    if (!doc || !run || doc.extractionGeneration !== input.jobGeneration) {
      return Promise.resolve({ published: false });
    }
    const now = new Date();
    for (const rec of input.usageRecords) {
      this.usageRecords.push({
        id: crypto.randomUUID(),
        documentId: input.documentId,
        extractionRunId: run.id,
        changeAnalysisId: null,
        remediationProposalId: null,
        ...rec,
        createdAt: now,
      });
    }
    for (const [k, existing] of this.claims.entries()) {
      if (existing.documentId === input.documentId && existing.isActive) {
        this.claims.set(k, { ...existing, isActive: false, updatedAt: now });
      }
    }
    for (const [k, existingRun] of this.runs.entries()) {
      if (existingRun.documentId === input.documentId && existingRun.isPublished) {
        this.runs.set(k, { ...existingRun, isPublished: false });
      }
    }
    for (const item of input.verifiedClaims) {
      const claimId = crypto.randomUUID();
      const claimRow: ClaimRow = {
        id: claimId,
        documentId: input.documentId,
        parseAttemptId: run.parseAttemptId,
        extractionRunId: run.id,
        category: item.category,
        claimStatement: item.claimStatement,
        subject: item.subject,
        predicate: item.predicate,
        objectValue: item.objectValue,
        conditions: item.conditions,
        applicabilityScope: item.applicabilityScope,
        effectiveDate: item.effectiveDate,
        deadlineOrDuration: item.deadlineOrDuration,
        sourceSection: item.sourceSection,
        sourcePage: item.sourcePage,
        amendmentDetails: item.amendmentDetails,
        validationStatus: item.validationStatus,
        validationIssues: item.validationIssues,
        confidence: item.confidence,
        claimFingerprint: item.claimFingerprint,
        reviewStatus: "proposed",
        reviewedBy: null,
        reviewedAt: null,
        isActive: true,
        temporalStatus: "current",
        validFrom: null,
        validUntil: null,
        observedAt: now,
        supersededAt: null,
        supersededByClaimId: null,
        embeddingContentHash: null,
        embeddingModel: null,
        embedding: null,
        searchTsv: "",
        organizationId: "default",
        createdAt: now,
        updatedAt: now,
      };
      this.claims.set(claimId, claimRow);
      this.evidence.set(
        claimId,
        item.evidence.map((ev) => ({
          id: crypto.randomUUID(),
          documentId: input.documentId,
          claimId,
          sectionId: ev.sectionId,
          verbatimQuote: ev.verbatimQuote,
          quoteHash: ev.quoteHash,
          matchType: ev.matchType,
          charStart: ev.charStart,
          charEnd: ev.charEnd,
          pageNo: ev.pageNo,
          anchor: ev.anchor,
          createdAt: now,
        })),
      );
    }
    this.runs.set(run.id, {
      ...run,
      executionStatus: "succeeded",
      isPublished: true,
      documentCategory: input.classification?.documentCategory ?? null,
      classificationConfidence: input.classification?.confidence ?? null,
      classificationReasoning: input.classification?.reasoning ?? null,
      classificationEvidence: input.classification?.evidence ?? [],
      claimsExtractedCount: input.verifiedClaims.length,
      claimsFlaggedCount:
        input.flaggedCount ??
        input.verifiedClaims.filter((c) => c.validationStatus === "flagged").length,
      claimsRejectedCount: input.rejectedCount,
      completedAt: now,
    });
    this.documents.set(doc.id, { ...doc, activeExtractionRunId: run.id, updatedAt: now });
    return Promise.resolve({ published: true });
  }

  completeExtractionRetryWait(input: {
    documentId: string;
    runId: string;
    jobGeneration: number;
    errorCode: string;
    errorCategory: string;
    errorMessage: string;
    usageRecords: Awaited<ReturnType<KnowledgeExtractor["extractClaims"]>>["usageRecords"];
  }): Promise<void> {
    const run = this.runs.get(input.runId);
    for (const rec of input.usageRecords) {
      this.usageRecords.push({
        id: crypto.randomUUID(),
        documentId: input.documentId,
        extractionRunId: input.runId,
        changeAnalysisId: null,
        remediationProposalId: null,
        ...rec,
        createdAt: new Date(),
      });
    }
    if (run) {
      this.runs.set(run.id, {
        ...run,
        executionStatus: "queued",
        errorCode: input.errorCode,
        errorCategory: input.errorCategory,
        errorMessage: input.errorMessage,
      });
    }
    return Promise.resolve();
  }

  completeExtractionFailure(input: {
    documentId: string;
    runId: string;
    jobGeneration: number;
    errorCode: string;
    errorCategory: string;
    errorMessage: string;
    usageRecords: Awaited<ReturnType<KnowledgeExtractor["extractClaims"]>>["usageRecords"];
  }): Promise<void> {
    const run = this.runs.get(input.runId);
    for (const rec of input.usageRecords) {
      this.usageRecords.push({
        id: crypto.randomUUID(),
        documentId: input.documentId,
        extractionRunId: input.runId,
        changeAnalysisId: null,
        remediationProposalId: null,
        ...rec,
        createdAt: new Date(),
      });
    }
    if (run) {
      this.runs.set(run.id, {
        ...run,
        executionStatus: "failed",
        isPublished: false,
        errorCode: input.errorCode,
        errorCategory: input.errorCategory,
        errorMessage: input.errorMessage,
        completedAt: new Date(),
      });
    }
    return Promise.resolve();
  }

  listClaims(filter?: {
    documentId?: string;
    reviewStatus?: ClaimReviewStatus;
    validationStatus?: ClaimValidationStatus;
    category?: ClaimCategory;
    includeHistorical?: boolean;
  }): Promise<ClaimDetailRecord[]> {
    const items = [...this.claims.values()]
      .filter((c) => (filter?.documentId ? c.documentId === filter.documentId : true))
      .filter((c) => (filter?.reviewStatus ? c.reviewStatus === filter.reviewStatus : true))
      .filter((c) =>
        filter?.validationStatus ? c.validationStatus === filter.validationStatus : true,
      )
      .filter((c) => (filter?.category ? c.category === filter.category : true))
      .filter((c) => (filter?.includeHistorical ? true : c.isActive))
      .map((claim) => this.toRecord(claim));
    return Promise.resolve(items);
  }

  getClaimById(claimId: string): Promise<ClaimDetailRecord | null> {
    const claim = this.claims.get(claimId);
    return Promise.resolve(claim ? this.toRecord(claim) : null);
  }

  decideClaimReview(input: {
    claimId: string;
    newStatus: "approved" | "rejected";
    reviewerIdentity: string;
    decisionNote?: string;
  }): Promise<ClaimDetailRecord | null> {
    const existing = this.claims.get(input.claimId);
    if (!existing) return Promise.resolve(null);
    const now = new Date();
    const updated: ClaimRow = {
      ...existing,
      reviewStatus: input.newStatus,
      reviewedBy: input.reviewerIdentity,
      reviewedAt: now,
      updatedAt: now,
    };
    this.claims.set(existing.id, updated);
    const decs = this.decisions.get(existing.id) ?? [];
    decs.unshift({
      id: crypto.randomUUID(),
      documentId: existing.documentId,
      claimId: existing.id,
      previousStatus: existing.reviewStatus,
      newStatus: input.newStatus,
      decisionNote: input.decisionNote ?? null,
      reviewerIdentity: input.reviewerIdentity,
      createdAt: now,
    });
    this.decisions.set(existing.id, decs);
    return Promise.resolve(this.toRecord(updated));
  }

  getStatusAndUsage(filter?: { documentId?: string }) {
    const runs = [...this.runs.values()].filter((r) =>
      filter?.documentId ? r.documentId === filter.documentId : true,
    );
    const usageRecords = this.usageRecords.filter((u) =>
      filter?.documentId ? u.documentId === filter.documentId : true,
    );
    return Promise.resolve({ runs, usageRecords, sectionOutcomes: [] });
  }

  private toRecord(claim: ClaimRow): ClaimDetailRecord {
    const doc = this.documents.get(claim.documentId);
    const sections = doc?.activeParseAttemptId
      ? (this.sectionsByAttempt.get(doc.activeParseAttemptId) ?? [])
      : [];
    return {
      claim,
      documentFilename: doc?.filename ?? "unknown",
      evidence: (this.evidence.get(claim.id) ?? []).map((ev) => {
        const sec = sections.find((s) => s.id === ev.sectionId);
        return {
          evidence: ev,
          sectionHeading: sec?.heading ?? null,
          sectionPath: sec?.sectionPath ?? null,
        };
      }),
      decisions: this.decisions.get(claim.id) ?? [],
    };
  }
}

describe("Gemini extraction configuration, pricing, evidence gate, modes, and API", () => {
  it("defaults GEMINI_MODE to mock and requires GEMINI_API_KEY only in live mode", () => {
    const defaults = parseEnv({
      DATABASE_URL: "postgresql://tessivra:secret@localhost:5433/tessivra",
    });
    expect(defaults.GEMINI_MODE).toBe("mock");
    expect(defaults.GEMINI_MODEL).toBe("gemini-3.5-flash-lite");

    expect(() =>
      parseEnv({
        DATABASE_URL: "postgresql://tessivra:secret@localhost:5433/tessivra",
        GEMINI_MODE: "live",
      }),
    ).toThrow(/GEMINI_API_KEY/i);

    const customPricing = parseCustomModelPricing(
      '{"gemini-custom":{"inputPer1MTokensUsd":0.5,"outputPer1MTokensUsd":1.5}}',
    );
    const cost = computeEstimatedCostUsd({
      modelName: "gemini-custom",
      inputTokens: 1000,
      outputTokens: 500,
      pricingOverrides: customPricing,
    });
    expect(cost).toEqual({ estimatedCostUsd: "0.001250", pricingConfigured: true });

    // Unknown model without pricing returns null cost rather than guessing
    expect(
      computeEstimatedCostUsd({
        modelName: "unconfigured-model",
        inputTokens: 1000,
        outputTokens: 500,
      }),
    ).toEqual({ estimatedCostUsd: null, pricingConfigured: false });
  });

  it("rejects fabricated quotes, preserves original PDF/DOCX anchors, and deduplicates claims", () => {
    const pdfSection = makeSection({
      content: "Customers may request a refund within 7 calendar days of delivery.",
      pageNo: 2,
      anchor: {
        kind: "pdf_bbox",
        pageNo: 2,
        bbox: { l: 50, t: 600, r: 450, b: 560, coordOrigin: "BOTTOMLEFT" },
        charspan: [0, 63],
        doclingItemRef: "#/texts/4",
        sectionPath: ["Refund Policy"],
      },
    });
    const docxSection = makeSection({
      content: "Support team must verify receipt before approving refunds.",
      pageNo: null,
      anchor: {
        kind: "structured_node",
        sectionPath: ["Support SOP"],
        itemType: "paragraph",
        doclingItemRef: "#/texts/9",
      },
    });

    const summary = verifyAndGroundClaims(
      [
        {
          category: "deadline",
          claimStatement: "Refunds are allowed within 7 calendar days.",
          subject: "Customers",
          predicate: "may request refund within",
          objectValue: "7 calendar days",
          conditions: [],
          confidence: 0.92,
          evidence: [
            {
              sectionId: pdfSection.id,
              verbatimQuote: "request a refund within 7 calendar days of delivery.",
            },
          ],
        },
        // Duplicate claim referencing second section should merge evidence
        {
          category: "deadline",
          claimStatement: "Refunds are allowed within 7 calendar days.",
          subject: "Customers",
          predicate: "may request refund within",
          objectValue: "7 calendar days",
          conditions: [],
          confidence: 0.9,
          evidence: [
            {
              sectionId: docxSection.id,
              verbatimQuote: "Support team must verify receipt",
            },
          ],
        },
        // Fabricated quote MUST be rejected completely
        {
          category: "policy",
          claimStatement: "Refunds are allowed for 90 days.",
          subject: "Customers",
          predicate: "may request refund within",
          objectValue: "90 days",
          conditions: [],
          confidence: 0.99,
          evidence: [
            {
              sectionId: pdfSection.id,
              verbatimQuote: "Refunds are guaranteed for 90 days without receipt.",
            },
          ],
        },
      ],
      [pdfSection, docxSection],
    );

    expect(summary.rejectedClaims).toHaveLength(1);
    expect(summary.rejectedClaims[0]?.reason).toMatch(/not found/i);
    expect(summary.verifiedClaims).toHaveLength(1);
    expect(summary.verifiedClaims[0]?.evidence).toHaveLength(2);
    expect(summary.verifiedClaims[0]?.evidence[0]?.pageNo).toBe(2);
    expect(summary.verifiedClaims[0]?.evidence[0]?.anchor.kind).toBe("pdf_bbox");
    expect(summary.verifiedClaims[0]?.evidence[1]?.pageNo).toBeNull();
    expect(summary.verifiedClaims[0]?.evidence[1]?.anchor.kind).toBe("structured_node");
  });

  it("handles disabled mode, malformed JSON, missing usageMetadata, quota errors without infinite retry, and transient retries", async () => {
    const section = makeSection();

    const disabledExtractor = new GeminiKnowledgeExtractor({
      mode: "disabled",
      apiKey: "",
      modelName: "gemini-2.5-flash",
      timeoutMs: 5000,
      maxInputTokens: 32000,
      maxOutputTokens: 2048,
    });
    await expect(
      disabledExtractor.extractClaims({
        documentId: section.documentId,
        filename: "policy.pdf",
        sections: [section],
      }),
    ).rejects.toMatchObject({ code: "GEMINI_DISABLED", category: "disabled", retryable: false });

    // Malformed output
    const badJsonExtractor = new GeminiKnowledgeExtractor({
      mode: "live",
      apiKey: "fake-live-key-value",
      modelName: "gemini-2.5-flash",
      timeoutMs: 5000,
      maxInputTokens: 32000,
      maxOutputTokens: 2048,
      sdkClientFactory: () => ({
        models: {
          generateContent: () => Promise.resolve({ text: "NOT_JSON" }),
        },
      }),
    });
    await expect(
      badJsonExtractor.extractClaims({
        documentId: section.documentId,
        filename: "policy.pdf",
        sections: [section],
      }),
    ).rejects.toMatchObject({ category: "malformed_output", retryable: false });

    // Live response omitting usageMetadata must NOT invent token counts
    const noUsageExtractor = new GeminiKnowledgeExtractor({
      mode: "live",
      apiKey: "fake-live-key-value",
      modelName: "gemini-2.5-flash",
      timeoutMs: 5000,
      maxInputTokens: 32000,
      maxOutputTokens: 2048,
      sdkClientFactory: () => ({
        models: {
          generateContent: () =>
            Promise.resolve({
              text: JSON.stringify({
                claims: [
                  {
                    category: "deadline",
                    claimStatement: "Refunds are allowed within 7 calendar days.",
                    subject: "Customers",
                    predicate: "refund window",
                    objectValue: "7 calendar days",
                    conditions: ["if the receipt is provided"],
                    evidence: [
                      {
                        sectionId: section.id,
                        verbatimQuote: "within 7 calendar days if the receipt is provided",
                      },
                    ],
                  },
                ],
              }),
            }),
        },
      }),
    });
    const noUsageRes = await noUsageExtractor.extractClaims({
      documentId: section.documentId,
      filename: "policy.pdf",
      sections: [section],
    });
    expect(noUsageRes.usageRecords[0]?.usageSource).toBe("unavailable");
    expect(noUsageRes.usageRecords[0]?.inputTokens).toBeNull();
    expect(noUsageRes.usageRecords[0]?.outputTokens).toBeNull();

    // Quota / billing failure records non-retryable telemetry cleanly
    const repo = new InMemoryExtractionRepo();
    const seeded = repo.seedParsedDocument({
      filename: "policy.pdf",
      sections: [{ content: section.content }],
    });
    const reqRun = await repo.requestExtractionRun({
      documentId: seeded.document.id,
      aiMode: "live",
      modelName: "gemini-2.5-flash",
      force: false,
    });
    if (!reqRun) {
      throw new Error("Expected reqRun to exist");
    }
    const run = reqRun.run;

    const quotaWorker = new DocumentExtractionWorker({
      repository: repo,
      extractor: new GeminiKnowledgeExtractor({
        mode: "live",
        apiKey: "fake-live-key-value",
        modelName: "gemini-2.5-flash",
        timeoutMs: 5000,
        maxInputTokens: 32000,
        maxOutputTokens: 2048,
        sdkClientFactory: () => ({
          models: {
            generateContent: () =>
              Promise.reject(
                Object.assign(new Error("You exceeded your current quota, please check billing"), {
                  status: 429,
                }),
              ),
          },
        }),
      }),
    });

    // Should NOT rethrow because quota/billing errors must never retry indefinitely
    await quotaWorker.processJob({
      jobId: "boss-quota-1",
      rawPayload: { documentId: seeded.document.id, runId: run.id, jobGeneration: 1 },
      retryCount: 0,
    });
    expect(repo.runs.get(run.id)?.executionStatus).toBe("failed");
    expect(repo.runs.get(run.id)?.errorCategory).toBe("quota");
    expect(repo.usageRecords[0]?.requestStatus).toBe("failed");

    // Transient rate limit DOES rethrow within retry limit
    const req2 = await repo.requestExtractionRun({
      documentId: seeded.document.id,
      aiMode: "live",
      modelName: "gemini-2.5-flash",
      force: true,
    });
    if (!req2) {
      throw new Error("Expected req2 to exist");
    }
    const transientWorker = new DocumentExtractionWorker({
      repository: repo,
      extractor: new GeminiKnowledgeExtractor({
        mode: "live",
        apiKey: "fake-live-key-value",
        modelName: "gemini-2.5-flash",
        timeoutMs: 5000,
        maxInputTokens: 32000,
        maxOutputTokens: 2048,
        sdkClientFactory: () => ({
          models: {
            generateContent: () =>
              Promise.reject(Object.assign(new Error("Too many requests"), { status: 429 })),
          },
        }),
      }),
    });

    await expect(
      transientWorker.processJob({
        jobId: "boss-rate-1",
        rawPayload: { documentId: seeded.document.id, runId: req2.run.id, jobGeneration: 2 },
        retryCount: 0,
      }),
    ).rejects.toThrow(/rate limit/i);
    expect(repo.runs.get(req2.run.id)?.executionStatus).toBe("queued");
  });

  it("supports mock extraction end-to-end, idempotent skipping of unchanged sections, and human review via HTTP API", async () => {
    const repo = new InMemoryExtractionRepo();
    const seeded = repo.seedParsedDocument({
      filename: "refund-policy.pdf",
      sections: [
        {
          heading: "Refund Rules",
          content:
            "Customers may request a full refund within 7 calendar days unless the item is digital.",
        },
      ],
    });

    const mockExtractor = new GeminiKnowledgeExtractor({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-2.5-flash",
      timeoutMs: 5000,
      maxInputTokens: 32000,
      maxOutputTokens: 2048,
    });
    const worker = new DocumentExtractionWorker({ repository: repo, extractor: mockExtractor });

    const queue: ExtractQueue = {
      enqueue: async (payload: ExtractJobPayload) => {
        await worker.processJob({
          jobId: `mock-${payload.runId}`,
          rawPayload: payload,
          retryCount: 0,
        });
        return `mock-${payload.runId}`;
      },
    };

    const extractionService = new ExtractionService({
      repository: repo,
      extractQueue: queue,
      aiMode: "mock",
      modelName: "gemini-2.5-flash",
      maxInputTokens: 32000,
      maxOutputTokens: 2048,
      apiKeyConfigured: false,
    });

    const fakeDocService = {
      getDocumentById: vi.fn().mockResolvedValue({ id: seeded.document.id }),
    } as unknown as DocumentService;

    let currentReviewer = "Alice <alice@tessivra.local>";
    const app = createApp({
      env: { CORS_ORIGIN: "http://localhost:5173" },
      checkDatabase: () =>
        Promise.resolve({
          connected: true,
          latencyMs: 1,
          pgvector: { installed: true, version: "0.8.7" },
        }),
      authResolver: () =>
        Promise.resolve({
          userId: "user-extract-test",
          userEmail: "alice@tessivra.local",
          userName: "Alice",
          organizationId: "default",
          organizationName: "Test Org",
          organizationSlug: "test-org",
          role: "reviewer",
          reviewerIdentity: currentReviewer,
        }),
      documentService: fakeDocService,
      extractionService,
    });

    const extractRes = await request(app).post(`/api/documents/${seeded.document.id}/extract`);
    expect(extractRes.status).toBe(202);
    expect((extractRes.body as { skipped: boolean }).skipped).toBe(false);

    // Calling extract again without force on unchanged sections skips unnecessary AI work
    const skipRes = await request(app).post(`/api/documents/${seeded.document.id}/extract`);
    expect(skipRes.status).toBe(200);
    expect((skipRes.body as { skipped: boolean }).skipped).toBe(true);

    const claimsRes = await request(app).get("/api/claims");
    expect(claimsRes.status).toBe(200);
    const claimItems = (claimsRes.body as { items: Array<{ id: string; reviewStatus: string }> })
      .items;
    expect(claimItems.length).toBeGreaterThanOrEqual(1);
    const firstClaim = claimItems[0];
    if (!firstClaim) {
      throw new Error("Expected at least one extracted claim");
    }
    expect(firstClaim.reviewStatus).toBe("proposed");

    const evRes = await request(app).get(`/api/claims/${firstClaim.id}/evidence`);
    expect(evRes.status).toBe(200);
    expect(
      (evRes.body as { evidence: Array<{ verbatimQuote: string }> }).evidence[0]?.verbatimQuote,
    ).toContain("within 7 calendar days");

    // Caller-supplied reviewer strings must NEVER override authenticated reviewerIdentity
    const approveRes = await request(app)
      .post(`/api/claims/${firstClaim.id}/approve`)
      .send({ reviewer: "spoofed@evil.com", note: "Verified against source PDF" });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body).toMatchObject({
      claim: {
        id: firstClaim.id,
        reviewStatus: "approved",
        reviewedBy: "Alice <alice@tessivra.local>",
      },
    });

    currentReviewer = "Bob <bob@tessivra.local>";
    const rejectRes = await request(app)
      .post(`/api/claims/${firstClaim.id}/reject`)
      .send({ note: "Superseded draft" });
    expect(rejectRes.status).toBe(200);
    expect(
      (rejectRes.body as { claim: { decisions: Array<unknown>; reviewStatus: string } }).claim
        .decisions,
    ).toHaveLength(2);

    const statusRes = await request(app).get("/api/extraction/status");
    expect(statusRes.status).toBe(200);
    expect(statusRes.body).toMatchObject({
      config: { mode: "mock", modelName: "gemini-2.5-flash", apiKeyConfigured: false },
    });
  });

  it("selects specific SOP classification over metadata-only other_unknown batches and falls back to deterministic classification when needed", async () => {
    // 1. Direct helper checks: specificity > claim presence > confidence tiebreaker
    const metaUnknown = {
      classification: {
        documentCategory: "other_unknown" as const,
        displayLabel: "Other / Unknown",
        confidence: 1.0,
        reasoning: "Only synthetic test headers",
        evidence: [],
      },
      extractedClaimsCount: 0,
    };
    const sopLow = {
      classification: {
        documentCategory: "sop_procedure" as const,
        displayLabel: "SOP / Procedure",
        confidence: 0.9,
        reasoning: "Step-by-step SOP",
        evidence: [],
      },
      extractedClaimsCount: 0,
    };
    const sopWithClaims = {
      classification: {
        documentCategory: "sop_procedure" as const,
        displayLabel: "SOP / Procedure",
        confidence: 0.85,
        reasoning: "SOP with claims",
        evidence: [],
      },
      extractedClaimsCount: 3,
    };
    const sopHigherConf = {
      classification: {
        documentCategory: "sop_procedure" as const,
        displayLabel: "SOP / Procedure",
        confidence: 0.96,
        reasoning: "SOP higher confidence",
        evidence: [],
      },
      extractedClaimsCount: 2,
    };

    expect(
      selectBetterDocumentClassification(metaUnknown, sopLow).classification.documentCategory,
    ).toBe("sop_procedure");
    expect(
      selectBetterDocumentClassification(sopLow, metaUnknown).classification.documentCategory,
    ).toBe("sop_procedure");
    expect(selectBetterDocumentClassification(sopLow, sopWithClaims).extractedClaimsCount).toBe(3);
    expect(
      selectBetterDocumentClassification(sopWithClaims, sopHigherConf).classification.confidence,
    ).toBe(0.96);

    // 2. Multi-batch live extraction: Batch 0 returns other_unknown@1.0 (0 claims), Batch 1 returns sop_procedure@0.95 (with claims)
    const docId = crypto.randomUUID();
    const parseAttemptId = crypto.randomUUID();
    const s0 = makeSection({
      documentId: docId,
      parseAttemptId,
      ordinal: 0,
      heading: "Support Standard Operating Procedure",
      content: "TESSIVRA SANDBOX - SYNTHETIC TEST DATA. ".repeat(45),
    });
    const s1 = makeSection({
      documentId: docId,
      parseAttemptId,
      ordinal: 1,
      heading: "Step 1 — Verify Request",
      content:
        "Support agents must confirm customer identity and check the 7 calendar day refund window. ".repeat(
          25,
        ),
    });

    let callIndex = 0;
    const multiBatchExtractor = new GeminiKnowledgeExtractor({
      mode: "live",
      apiKey: "fake-live-key-for-test-only",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 5000,
      maxInputTokens: 2100,
      maxOutputTokens: 1024,
      sdkClientFactory: () => ({
        models: {
          generateContent: () => {
            const idx = callIndex++;
            if (idx === 0) {
              return Promise.resolve({
                text: JSON.stringify({
                  documentClassification: {
                    documentCategory: "other_unknown",
                    confidence: 1.0,
                    reasoning: "Only synthetic test headers",
                    evidence: [
                      {
                        sectionId: s0.id,
                        verbatimQuote: "TESSIVRA SANDBOX - SYNTHETIC TEST DATA.",
                      },
                    ],
                  },
                  claims: [],
                }),
                usageMetadata: {
                  promptTokenCount: 100,
                  candidatesTokenCount: 40,
                  totalTokenCount: 140,
                },
              });
            }
            return Promise.resolve({
              text: JSON.stringify({
                documentClassification: {
                  documentCategory: "sop_procedure",
                  confidence: 0.95,
                  reasoning: "Contains Support SOP procedural steps",
                  evidence: [
                    {
                      sectionId: s1.id,
                      verbatimQuote:
                        "Support agents must confirm customer identity and check the 7 calendar day refund window.",
                    },
                  ],
                },
                claims: [
                  {
                    category: "procedure",
                    claimStatement:
                      "Support agents must confirm customer identity and check the 7 calendar day refund window.",
                    subject: "Support agents",
                    predicate: "must confirm",
                    objectValue: "customer identity and 7 calendar day refund window",
                    conditions: [],
                    evidence: [
                      {
                        sectionId: s1.id,
                        verbatimQuote:
                          "Support agents must confirm customer identity and check the 7 calendar day refund window.",
                      },
                    ],
                  },
                ],
              }),
              usageMetadata: {
                promptTokenCount: 150,
                candidatesTokenCount: 80,
                totalTokenCount: 230,
              },
            });
          },
        },
      }),
    });

    const multiBatchResult = await multiBatchExtractor.extractClaims({
      documentId: docId,
      filename: "Support SOP.docx",
      sections: [s0, s1],
    });
    expect(multiBatchResult.classification.documentCategory).toBe("sop_procedure");
    expect(multiBatchResult.candidates).toHaveLength(1);

    // 3. All batches return other_unknown while substantive procedure claims exist and deterministic classifier detects sop_procedure
    const allUnknownExtractor = new GeminiKnowledgeExtractor({
      mode: "live",
      apiKey: "fake-live-key-for-test-only",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 5000,
      maxInputTokens: 32000,
      maxOutputTokens: 1024,
      sdkClientFactory: () => ({
        models: {
          generateContent: () =>
            Promise.resolve({
              text: JSON.stringify({
                documentClassification: {
                  documentCategory: "other_unknown",
                  confidence: 1.0,
                  reasoning: "Synthetic header observed",
                  evidence: [],
                },
                claims: [
                  {
                    category: "procedure",
                    claimStatement:
                      "Support agents must confirm customer identity and check the 7 calendar day refund window.",
                    subject: "Support agents",
                    predicate: "must confirm",
                    objectValue: "customer identity and 7 calendar day refund window",
                    conditions: [],
                    evidence: [
                      {
                        sectionId: s1.id,
                        verbatimQuote:
                          "Support agents must confirm customer identity and check the 7 calendar day refund window.",
                      },
                    ],
                  },
                ],
              }),
              usageMetadata: {
                promptTokenCount: 120,
                candidatesTokenCount: 60,
                totalTokenCount: 180,
              },
            }),
        },
      }),
    });

    const fallbackRes = await allUnknownExtractor.extractClaims({
      documentId: docId,
      filename: "Support SOP.docx",
      sections: [s0, s1],
    });
    expect(fallbackRes.classification.documentCategory).toBe("sop_procedure");

    // 4. All-metadata document with 0 claims remains other_unknown
    const metaOnlySection = makeSection({
      documentId: docId,
      parseAttemptId,
      ordinal: 0,
      heading: "Notes",
      content: "TESSIVRA SANDBOX — SYNTHETIC TEST DATA. Document ID: NOTE-001.",
    });
    const allMetaExtractor = new GeminiKnowledgeExtractor({
      mode: "live",
      apiKey: "fake-live-key-for-test-only",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 5000,
      maxInputTokens: 32000,
      maxOutputTokens: 1024,
      sdkClientFactory: () => ({
        models: {
          generateContent: () =>
            Promise.resolve({
              text: JSON.stringify({
                documentClassification: {
                  documentCategory: "other_unknown",
                  confidence: 1.0,
                  reasoning: "Metadata only",
                  evidence: [],
                },
                claims: [],
              }),
              usageMetadata: {
                promptTokenCount: 80,
                candidatesTokenCount: 30,
                totalTokenCount: 110,
              },
            }),
        },
      }),
    });
    const metaOnlyRes = await allMetaExtractor.extractClaims({
      documentId: docId,
      filename: "Notes.docx",
      sections: [metaOnlySection],
    });
    expect(metaOnlyRes.classification.documentCategory).toBe("other_unknown");
    expect(metaOnlyRes.candidates).toHaveLength(0);
  });
});
