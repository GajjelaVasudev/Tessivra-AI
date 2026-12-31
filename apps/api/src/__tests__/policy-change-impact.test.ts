import crypto from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import {
  AiExtractionError,
  type AiErrorCategory,
  type UsageTelemetryDraft,
} from "../ai/gemini-extractor.js";
import type {
  ChangeAnalysisDetailRecord,
  ChangeAnalysisRepository,
  ClaimAnalysisRunResult,
  ImpactFindingDetailRecord,
  ImpactFindingsFilter,
  RequestComparisonResult,
} from "../db/change-repository.js";
import type {
  ClaimParseAttemptResult,
  CreateDocumentRecordInput,
  DocumentDetailRecord,
  DocumentRepository,
  DocumentWithLatestAttempt,
  LogicalDocumentGroup,
} from "../db/document-repository.js";
import type { ClaimDetailRecord, EvidenceWithSectionMeta } from "../db/extraction-repository.js";
import type {
  AiUsageRecordRow,
  ChangeAnalysisRow,
  ClaimCategory,
  ClaimChangeRow,
  ClaimEvidenceRow,
  ClaimRow,
  DocumentRow,
  DocumentStatus,
  ImpactFindingRow,
  ImpactReviewDecisionRow,
  LogicalDocumentRow,
  ParseAttemptRow,
} from "../db/schema.js";
import { PolicyChangeDetector, type DetectedClaimChange } from "../impact/change-detector.js";
import {
  analyzeOrganizationalImpact,
  type CandidateDocumentClaims,
  type DetectedImpactFinding,
} from "../impact/impact-analyzer.js";
import type { ChangeAnalysisJobPayload, ChangeAnalysisQueue } from "../jobs/change-queue.js";
import { PolicyChangeAnalysisWorker } from "../jobs/change-worker.js";
import type { ParseQueue } from "../jobs/parse-queue.js";
import { AppError } from "../middleware/error-handler.js";
import { ChangeAnalysisService } from "../services/change-service.js";
import { DocumentService } from "../services/document-service.js";
import { LocalFilesystemStorage } from "../storage/local-storage.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

function makeDoc(overrides: Partial<DocumentRow> = {}): DocumentRow {
  const id = overrides.id ?? crypto.randomUUID();
  const now = new Date();
  return {
    id,
    organizationId: "default",
    filename: "policy.txt",
    mimeType: "text/plain",
    sizeBytes: 256,
    storageKey: `${id}.txt`,
    contentHash: crypto.createHash("sha256").update(id).digest("hex"),
    status: "parsed",
    parseGeneration: 1,
    activeParseAttemptId: crypto.randomUUID(),
    extractionGeneration: 1,
    activeExtractionRunId: crypto.randomUUID(),
    logicalDocumentId: null,
    versionNumber: 1,
    previousVersionId: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeClaimDetail(input: {
  documentId: string;
  documentFilename?: string;
  statement: string;
  quote?: string;
  sectionPath?: string[];
  category?: ClaimCategory;
  subject?: string;
  predicate?: string;
  objectValue?: string;
  conditions?: string[];
  withEvidence?: boolean;
}): ClaimDetailRecord {
  const claimId = crypto.randomUUID();
  const sectionId = crypto.randomUUID();
  const parseAttemptId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  const quote = input.quote ?? input.statement;
  const sectionPath = input.sectionPath ?? ["Section 1"];
  const now = new Date();
  const claim: ClaimRow = {
    id: claimId,
    documentId: input.documentId,
    parseAttemptId,
    extractionRunId: runId,
    category: input.category ?? "policy",
    subject: input.subject ?? "Organizational Rule",
    predicate: input.predicate ?? "states",
    objectValue: input.objectValue ?? input.statement,
    claimStatement: input.statement,
    conditions: input.conditions ?? [],
    applicabilityScope: null,
    effectiveDate: null,
    deadlineOrDuration: null,
    sourceSection: sectionPath.join(" > "),
    sourcePage: 1,
    amendmentDetails: null,
    validationStatus: "accepted",
    validationIssues: [],
    confidence: 0.9,
    claimFingerprint: crypto.createHash("sha256").update(input.statement).digest("hex"),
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

  const evidenceRow: ClaimEvidenceRow = {
    id: crypto.randomUUID(),
    claimId,
    documentId: input.documentId,
    sectionId,
    verbatimQuote: quote,
    quoteHash: crypto.createHash("sha256").update(quote).digest("hex"),
    matchType: "exact",
    charStart: 0,
    charEnd: quote.length,
    pageNo: 1,
    anchor: {
      kind: "structured_node",
      itemType: "text_section",
      doclingItemRef: "#/txt/sections/0",
      sectionPath,
    },
    createdAt: now,
  };

  const evidence: EvidenceWithSectionMeta[] =
    input.withEvidence === false
      ? []
      : [
          {
            evidence: evidenceRow,
            sectionHeading: sectionPath[0] ?? "Section 1",
            sectionPath,
          },
        ];

  return {
    claim,
    documentFilename: input.documentFilename ?? "policy.txt",
    evidence,
    decisions: [],
  };
}

class InMemoryVersionDocumentRepo implements DocumentRepository {
  public readonly logicalDocs = new Map<string, LogicalDocumentRow>();
  public readonly rows = new Map<string, DocumentRow>();

  findIdByContentHash(contentHash: string, organizationId?: string): Promise<string | null> {
    for (const r of this.rows.values()) {
      if (
        r.contentHash === contentHash &&
        (!organizationId || r.organizationId === organizationId)
      ) {
        return Promise.resolve(r.id);
      }
    }
    return Promise.resolve(null);
  }

  createAndQueueParse(
    input: CreateDocumentRecordInput,
  ): Promise<{ document: DocumentRow; parseAttempt: ParseAttemptRow }> {
    const now = new Date();
    let logicalDocumentId: string | null = null;
    let versionNumber = 1;
    let previousVersionId: string | null = null;

    if (input.previousDocumentId) {
      const prev = this.rows.get(input.previousDocumentId);
      if (!prev) {
        return Promise.reject(
          new AppError(404, "PREVIOUS_VERSION_NOT_FOUND", "Previous document not found"),
        );
      }
      const existingNext = [...this.rows.values()].find((r) => r.previousVersionId === prev.id);
      if (existingNext) {
        return Promise.reject(
          new AppError(409, "VERSION_BRANCH_CONFLICT", "Previous version already has a successor"),
        );
      }
      logicalDocumentId = prev.logicalDocumentId;
      if (!logicalDocumentId) {
        const logical: LogicalDocumentRow = {
          id: crypto.randomUUID(),
          organizationId: input.organizationId,
          title: input.logicalTitle ?? prev.filename,
          currentDocumentId: null,
          createdAt: now,
          updatedAt: now,
        };
        this.logicalDocs.set(logical.id, logical);
        logicalDocumentId = logical.id;
        this.rows.set(prev.id, { ...prev, logicalDocumentId, updatedAt: now });
      }
      versionNumber = prev.versionNumber + 1;
      previousVersionId = prev.id;
    }

    const doc = makeDoc({
      organizationId: input.organizationId,
      filename: input.filename,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      storageKey: input.storageKey,
      contentHash: input.contentHash,
      status: input.status ?? "queued",
      logicalDocumentId,
      versionNumber,
      previousVersionId,
    });
    this.rows.set(doc.id, doc);
    const parseAttempt: ParseAttemptRow = {
      id: crypto.randomUUID(),
      documentId: doc.id,
      jobGeneration: 1,
      attemptNumber: 1,
      pgBossJobId: null,
      executionStatus: "queued",
      parserVersion: null,
      doclingStatus: null,
      pageCount: null,
      parsedPagesCount: null,
      failedPagesCount: null,
      pageCoverage: null,
      sectionCount: null,
      errorCode: null,
      errorMessage: null,
      isPublished: false,
      startedAt: null,
      completedAt: null,
      createdAt: now,
    };
    return Promise.resolve({ document: doc, parseAttempt });
  }

  requestReparse(): Promise<{ document: DocumentRow; parseAttempt: ParseAttemptRow } | null> {
    return Promise.resolve(null);
  }
  recordBossJobId(): Promise<void> {
    return Promise.resolve();
  }
  markAttemptEnqueueFailed(): Promise<void> {
    return Promise.resolve();
  }
  claimParseAttempt(): Promise<ClaimParseAttemptResult> {
    return Promise.resolve({ claimed: false, reason: "unused" });
  }
  completeParseSuccess(): Promise<{ published: boolean }> {
    return Promise.resolve({ published: true });
  }
  completeParseRetryWait(): Promise<void> {
    return Promise.resolve();
  }
  completeParseFailure(): Promise<void> {
    return Promise.resolve();
  }
  findAll(filter?: { status?: DocumentStatus }): Promise<DocumentWithLatestAttempt[]> {
    return Promise.resolve(
      [...this.rows.values()]
        .filter((d) => (filter?.status ? d.status === filter.status : true))
        .map((document) => ({ document, latestAttempt: null })),
    );
  }
  findById(id: string): Promise<DocumentDetailRecord | null> {
    const doc = this.rows.get(id);
    if (!doc) return Promise.resolve(null);
    const versions = doc.logicalDocumentId
      ? [...this.rows.values()]
          .filter((d) => d.logicalDocumentId === doc.logicalDocumentId)
          .sort((a, b) => a.versionNumber - b.versionNumber)
      : [doc];
    return Promise.resolve({
      document: doc,
      latestAttempt: null,
      publishedAttempt: null,
      sections: [],
      versions,
    });
  }
  linkAsNewVersion(input: {
    documentId: string;
    previousDocumentId: string;
    logicalTitle?: string;
  }): Promise<DocumentDetailRecord | null> {
    if (input.documentId === input.previousDocumentId) {
      return Promise.reject(
        new AppError(400, "SELF_VERSION_LINK", "A document cannot be linked to itself"),
      );
    }
    const doc = this.rows.get(input.documentId);
    const prev = this.rows.get(input.previousDocumentId);
    if (!doc || !prev) return Promise.resolve(null);

    const existingSuccessor = [...this.rows.values()].find(
      (r) => r.previousVersionId === prev.id && r.id !== doc.id,
    );
    if (existingSuccessor) {
      return Promise.reject(
        new AppError(409, "VERSION_BRANCH_CONFLICT", "Previous version already has a successor"),
      );
    }

    const now = new Date();
    let logicalId = prev.logicalDocumentId;
    if (!logicalId) {
      const logical: LogicalDocumentRow = {
        id: crypto.randomUUID(),
        organizationId: prev.organizationId,
        title: input.logicalTitle ?? prev.filename,
        currentDocumentId: doc.id,
        createdAt: now,
        updatedAt: now,
      };
      this.logicalDocs.set(logical.id, logical);
      logicalId = logical.id;
      this.rows.set(prev.id, { ...prev, logicalDocumentId: logicalId, updatedAt: now });
    }
    this.rows.set(doc.id, {
      ...doc,
      logicalDocumentId: logicalId,
      versionNumber: prev.versionNumber + 1,
      previousVersionId: prev.id,
      updatedAt: now,
    });
    return this.findById(doc.id);
  }
  listLogicalDocuments(): Promise<LogicalDocumentGroup[]> {
    return Promise.resolve(
      [...this.logicalDocs.values()].map((logicalDocument) => ({
        logicalDocument,
        versions: [...this.rows.values()]
          .filter((d) => d.logicalDocumentId === logicalDocument.id)
          .sort((a, b) => a.versionNumber - b.versionNumber),
      })),
    );
  }
  deleteWithStorageRollback(): Promise<string | null> {
    return Promise.resolve(null);
  }
}

class FakeParseQueue implements ParseQueue {
  enqueue(): Promise<string | null> {
    return Promise.resolve("boss-parse");
  }
}

class FakeChangeQueue implements ChangeAnalysisQueue {
  public readonly jobs: ChangeAnalysisJobPayload[] = [];
  enqueue(payload: ChangeAnalysisJobPayload): Promise<string | null> {
    this.jobs.push(payload);
    return Promise.resolve(`boss-chg-${payload.analysisId}`);
  }
}

class InMemoryChangeRepository implements ChangeAnalysisRepository {
  public readonly docs = new Map<string, DocumentRow>();
  public readonly claimsByDoc = new Map<string, ClaimDetailRecord[]>();
  public readonly analyses = new Map<string, ChangeAnalysisRow>();
  public readonly changes = new Map<string, ClaimChangeRow>();
  public readonly findings = new Map<string, ImpactFindingRow>();
  public readonly decisions = new Map<string, ImpactReviewDecisionRow[]>();
  public readonly usageRecords: AiUsageRecordRow[] = [];

  seedDocWithClaims(doc: DocumentRow, docClaims: ClaimDetailRecord[]): void {
    this.docs.set(doc.id, doc);
    this.claimsByDoc.set(doc.id, docClaims);
  }

  requestComparison(input: {
    previousDocumentId: string;
    newDocumentId: string;
    aiMode: "mock" | "disabled" | "live";
    modelName: string;
    force: boolean;
  }): Promise<RequestComparisonResult> {
    if (input.previousDocumentId === input.newDocumentId) {
      return Promise.reject(new AppError(400, "SAME_DOCUMENT", "Must differ"));
    }
    const prev = this.docs.get(input.previousDocumentId);
    const next = this.docs.get(input.newDocumentId);
    if (!prev || !next) {
      return Promise.reject(new AppError(404, "DOCUMENT_NOT_FOUND", "Not found"));
    }
    if (!prev.activeExtractionRunId || !next.activeExtractionRunId) {
      return Promise.reject(new AppError(409, "EXTRACTION_REQUIRED", "Extraction required"));
    }
    const existing = [...this.analyses.values()].find(
      (a) =>
        a.previousDocumentId === prev.id &&
        a.newDocumentId === next.id &&
        a.previousExtractionRunId === prev.activeExtractionRunId &&
        a.newExtractionRunId === next.activeExtractionRunId,
    );
    if (!input.force && existing && existing.executionStatus === "succeeded") {
      return Promise.resolve({ alreadyUpToDate: true, analysis: existing });
    }
    const now = new Date();
    const row: ChangeAnalysisRow = {
      id: existing?.id ?? crypto.randomUUID(),
      organizationId: next.organizationId,
      logicalDocumentId: next.logicalDocumentId ?? prev.logicalDocumentId ?? null,
      previousDocumentId: prev.id,
      newDocumentId: next.id,
      previousExtractionRunId: prev.activeExtractionRunId,
      newExtractionRunId: next.activeExtractionRunId,
      analysisGeneration: (existing?.analysisGeneration ?? 0) + 1,
      pgBossJobId: null,
      executionStatus: "queued",
      aiMode: input.aiMode,
      modelName: input.modelName,
      comparisonSignature: crypto
        .createHash("sha256")
        .update(`${prev.id}:${next.id}`)
        .digest("hex"),
      changesDetectedCount: null,
      unchangedCount: null,
      contradictionsCount: null,
      supersessionsCount: null,
      findingsCount: null,
      errorCode: null,
      errorCategory: null,
      errorMessage: null,
      startedAt: null,
      completedAt: null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.analyses.set(row.id, row);
    return Promise.resolve({ alreadyUpToDate: false, analysis: row });
  }

  recordBossJobId(analysisId: string, pgBossJobId: string): Promise<void> {
    const existing = this.analyses.get(analysisId);
    if (existing) {
      this.analyses.set(analysisId, { ...existing, pgBossJobId });
    }
    return Promise.resolve();
  }

  markAnalysisEnqueueFailed(input: {
    analysisId: string;
    analysisGeneration: number;
    errorCode: string;
    errorCategory: AiErrorCategory;
    errorMessage: string;
  }): Promise<void> {
    const existing = this.analyses.get(input.analysisId);
    if (existing && existing.analysisGeneration === input.analysisGeneration) {
      this.analyses.set(existing.id, {
        ...existing,
        executionStatus: "failed",
        errorCode: input.errorCode,
        errorCategory: input.errorCategory,
        errorMessage: input.errorMessage,
      });
    }
    return Promise.resolve();
  }

  claimAnalysisRun(input: {
    analysisId: string;
    analysisGeneration: number;
    pgBossJobId: string | null;
  }): Promise<ClaimAnalysisRunResult> {
    const row = this.analyses.get(input.analysisId);
    if (!row || row.analysisGeneration !== input.analysisGeneration) {
      return Promise.resolve({ claimed: false, reason: "stale_generation" });
    }
    const prev = this.docs.get(row.previousDocumentId);
    const next = this.docs.get(row.newDocumentId);
    if (!prev || !next) {
      return Promise.resolve({ claimed: false, reason: "missing_docs" });
    }
    const updated: ChangeAnalysisRow = {
      ...row,
      executionStatus: "processing",
      pgBossJobId: input.pgBossJobId ?? row.pgBossJobId,
      startedAt: new Date(),
    };
    this.analyses.set(row.id, updated);

    const candidateDocuments: CandidateDocumentClaims[] = [...this.docs.values()]
      .filter((d) => d.id !== prev.id && d.id !== next.id && d.status !== "archived")
      .map((d) => ({ document: d, claims: this.claimsByDoc.get(d.id) ?? [] }));

    return Promise.resolve({
      claimed: true,
      analysis: updated,
      previousDocument: prev,
      newDocument: next,
      previousClaims: this.claimsByDoc.get(prev.id) ?? [],
      newClaims: this.claimsByDoc.get(next.id) ?? [],
      candidateDocuments,
    });
  }

  completeAnalysisSuccess(input: {
    analysisId: string;
    analysisGeneration: number;
    changes: DetectedClaimChange[];
    findings: DetectedImpactFinding[];
    usageRecords: UsageTelemetryDraft[];
  }): Promise<{ published: boolean }> {
    const row = this.analyses.get(input.analysisId);
    if (!row || row.analysisGeneration !== input.analysisGeneration) {
      return Promise.resolve({ published: false });
    }
    for (const [id, ch] of this.changes.entries()) {
      if (ch.analysisId === row.id) this.changes.delete(id);
    }
    for (const [id, fn] of this.findings.entries()) {
      if (fn.analysisId === row.id) this.findings.delete(id);
    }

    const now = new Date();
    const fpMap = new Map<string, string>();
    for (const c of input.changes) {
      const id = crypto.randomUUID();
      fpMap.set(c.changeFingerprint, id);
      this.changes.set(id, {
        id,
        analysisId: row.id,
        previousDocumentId: row.previousDocumentId,
        newDocumentId: row.newDocumentId,
        previousClaimId: c.previousClaimId,
        newClaimId: c.newClaimId,
        changeType: c.changeType,
        significance: c.significance,
        affectedConcept: c.affectedConcept,
        changeField: c.changeField,
        previousValue: c.previousValue,
        newValue: c.newValue,
        direction: c.direction,
        explanation: c.explanation,
        previousEvidence: c.previousEvidence,
        newEvidence: c.newEvidence,
        changeFingerprint: c.changeFingerprint,
        confidence: c.confidence,
        createdAt: now,
      });
    }

    for (const f of input.findings) {
      const claimChangeId = fpMap.get(f.claimChangeFingerprint);
      if (!claimChangeId) continue;
      const id = crypto.randomUUID();
      this.findings.set(id, {
        id,
        organizationId: row.organizationId,
        analysisId: row.id,
        claimChangeId,
        changedClaimId: f.changedClaimId,
        affectedDocumentId: f.affectedDocumentId,
        affectedClaimId: f.affectedClaimId,
        impactClassification: f.impactClassification,
        impactCategory: f.impactCategory,
        relationshipType: f.relationshipType,
        relationshipExplanation: f.relationshipExplanation,
        previousRuleSummary: f.previousRuleSummary,
        revisedRuleSummary: f.revisedRuleSummary,
        affectedTeams: f.affectedTeams,
        affectedProcesses: f.affectedProcesses,
        matchedEntityIds: f.matchedEntityIds,
        reason: f.reason,
        recommendedAction: f.recommendedAction,
        previousPolicyEvidence: f.previousPolicyEvidence,
        updatedPolicyEvidence: f.updatedPolicyEvidence,
        affectedDocumentEvidence: f.affectedDocumentEvidence,
        confidence: f.confidence,
        confidenceRationale: f.confidenceRationale,
        confidenceFactors: f.confidenceFactors,
        severity: f.severity,
        severityRationale: f.severityRationale,
        findingFingerprint: f.findingFingerprint,
        findingVersion: 1,
        previousFindingId: null,
        version: 1,
        reviewStatus: "proposed",
        reviewedBy: null,
        reviewedAt: null,
        createdAt: now,
        updatedAt: now,
      });
      this.decisions.set(id, []);
    }

    for (const u of input.usageRecords) {
      this.usageRecords.push({
        id: crypto.randomUUID(),
        extractionRunId: null,
        changeAnalysisId: row.id,
        remediationProposalId: null,
        documentId: row.newDocumentId,
        provider: u.provider,
        aiMode: u.aiMode,
        modelName: u.modelName,
        sectionBatchIndex: u.sectionBatchIndex,
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        totalTokens: u.totalTokens,
        estimatedInputTokens: u.estimatedInputTokens,
        estimatedOutputTokens: u.estimatedOutputTokens,
        usageSource: u.usageSource,
        estimatedCostUsd: u.estimatedCostUsd,
        costBasis: u.costBasis,
        requestStatus: u.requestStatus,
        errorCategory: u.errorCategory,
        errorMessage: u.errorMessage,
        createdAt: now,
      });
    }

    this.analyses.set(row.id, {
      ...row,
      executionStatus: "succeeded",
      changesDetectedCount: input.changes.length,
      findingsCount: input.findings.length,
      errorCode: null,
      errorCategory: null,
      errorMessage: null,
      completedAt: now,
      updatedAt: now,
    });
    return Promise.resolve({ published: true });
  }

  completeAnalysisRetryWait(input: {
    analysisId: string;
    analysisGeneration: number;
    errorCode: string;
    errorCategory: AiErrorCategory;
    errorMessage: string;
  }): Promise<void> {
    const row = this.analyses.get(input.analysisId);
    if (row && row.analysisGeneration === input.analysisGeneration) {
      this.analyses.set(row.id, {
        ...row,
        executionStatus: "queued",
        errorCode: input.errorCode,
        errorCategory: input.errorCategory,
        errorMessage: input.errorMessage,
      });
    }
    return Promise.resolve();
  }

  completeAnalysisFailure(input: {
    analysisId: string;
    analysisGeneration: number;
    errorCode: string;
    errorCategory: AiErrorCategory;
    errorMessage: string;
  }): Promise<void> {
    const row = this.analyses.get(input.analysisId);
    if (row && row.analysisGeneration === input.analysisGeneration) {
      this.analyses.set(row.id, {
        ...row,
        executionStatus: "failed",
        errorCode: input.errorCode,
        errorCategory: input.errorCategory,
        errorMessage: input.errorMessage,
        completedAt: new Date(),
      });
    }
    return Promise.resolve();
  }

  listAnalyses(filter?: { logicalDocumentId?: string }): Promise<ChangeAnalysisDetailRecord[]> {
    const items = [...this.analyses.values()]
      .filter((a) =>
        filter?.logicalDocumentId ? a.logicalDocumentId === filter.logicalDocumentId : true,
      )
      .map((a) => this.buildDetail(a));
    return Promise.resolve(items);
  }

  getAnalysisById(
    analysisId: string,
    organizationId?: string,
  ): Promise<ChangeAnalysisDetailRecord | null> {
    const a = this.analyses.get(analysisId);
    if (!a || (organizationId && a.organizationId !== organizationId)) {
      return Promise.resolve(null);
    }
    return Promise.resolve(this.buildDetail(a));
  }

  private matchesFilter(f: ImpactFindingRow, filter?: ImpactFindingsFilter): boolean {
    if (filter?.organizationId && f.organizationId !== filter.organizationId) return false;
    if (filter?.documentId && f.affectedDocumentId !== filter.documentId) return false;
    if (filter?.impactCategory && f.impactCategory !== filter.impactCategory) return false;
    if (filter?.classification && f.impactClassification !== filter.classification) return false;
    if (filter?.relationshipType && f.relationshipType !== filter.relationshipType) return false;
    if (filter?.severity && f.severity !== filter.severity) return false;
    if (filter?.reviewStatus && f.reviewStatus !== filter.reviewStatus) return false;
    return true;
  }

  listFindings(
    analysisId: string,
    filter?: ImpactFindingsFilter,
  ): Promise<ImpactFindingDetailRecord[]> {
    return Promise.resolve(
      [...this.findings.values()]
        .filter((f) => f.analysisId === analysisId && this.matchesFilter(f, filter))
        .map((f) => this.buildFindingDetail(f)),
    );
  }

  listAllFindings(
    filter?: ImpactFindingsFilter & { analysisId?: string; limit?: number; offset?: number },
  ): Promise<{ items: ImpactFindingDetailRecord[]; total: number }> {
    const matched = [...this.findings.values()]
      .filter((f) => (filter?.analysisId ? f.analysisId === filter.analysisId : true))
      .filter((f) => this.matchesFilter(f, filter));
    const offset = filter?.offset ?? 0;
    const limit = filter?.limit ?? 50;
    return Promise.resolve({
      items: matched.slice(offset, offset + limit).map((f) => this.buildFindingDetail(f)),
      total: matched.length,
    });
  }

  decideFindingReview(input: {
    findingId: string;
    newStatus: "approved" | "rejected";
    reviewerIdentity: string;
    decisionNote?: string;
    idempotencyKey?: string;
    expectedVersion?: number;
    organizationId?: string;
  }): Promise<ImpactFindingDetailRecord | null> {
    const finding = this.findings.get(input.findingId);
    if (!finding || (input.organizationId && finding.organizationId !== input.organizationId)) {
      return Promise.resolve(null);
    }
    const hist = this.decisions.get(finding.id) ?? [];
    if (input.idempotencyKey && hist.some((d) => d.idempotencyKey === input.idempotencyKey)) {
      return Promise.resolve(this.buildFindingDetail(finding));
    }
    if (input.expectedVersion !== undefined && finding.version !== input.expectedVersion) {
      return Promise.reject(
        new AppError(
          409,
          "FINDING_VERSION_CONFLICT",
          "Impact finding was modified concurrently by another review; reload and retry.",
        ),
      );
    }
    if (finding.reviewStatus === input.newStatus) {
      return Promise.reject(
        new AppError(
          409,
          "DUPLICATE_REVIEW_DECISION",
          `Impact finding is already ${finding.reviewStatus}.`,
        ),
      );
    }
    const now = new Date();
    const updated: ImpactFindingRow = {
      ...finding,
      reviewStatus: input.newStatus,
      reviewedBy: input.reviewerIdentity,
      reviewedAt: now,
      version: finding.version + 1,
      updatedAt: now,
    };
    this.findings.set(finding.id, updated);
    hist.push({
      id: crypto.randomUUID(),
      organizationId: finding.organizationId,
      analysisId: finding.analysisId,
      findingId: finding.id,
      action: input.newStatus === "approved" ? "approve" : "reject",
      previousStatus: finding.reviewStatus,
      newStatus: input.newStatus,
      decisionNote: input.decisionNote ?? null,
      reviewerIdentity: input.reviewerIdentity,
      findingVersion: finding.findingVersion,
      evidenceSnapshot: {
        previousPolicyEvidence: finding.previousPolicyEvidence,
        updatedPolicyEvidence: finding.updatedPolicyEvidence,
        affectedDocumentEvidence: finding.affectedDocumentEvidence,
      },
      idempotencyKey: input.idempotencyKey ?? null,
      createdAt: now,
    });
    this.decisions.set(finding.id, hist);
    return Promise.resolve(this.buildFindingDetail(updated));
  }

  getFindingDecisions(
    findingId: string,
    organizationId?: string,
  ): Promise<ImpactReviewDecisionRow[] | null> {
    const f = this.findings.get(findingId);
    if (!f || (organizationId && f.organizationId !== organizationId)) return Promise.resolve(null);
    return Promise.resolve(this.decisions.get(findingId) ?? []);
  }

  private buildDetail(analysis: ChangeAnalysisRow): ChangeAnalysisDetailRecord {
    const prev = this.docs.get(analysis.previousDocumentId);
    const next = this.docs.get(analysis.newDocumentId);
    return {
      analysis,
      previousDocumentFilename: prev?.filename ?? "unknown",
      newDocumentFilename: next?.filename ?? "unknown",
      previousVersionNumber: prev?.versionNumber ?? 1,
      newVersionNumber: next?.versionNumber ?? 2,
      changes: [...this.changes.values()].filter((c) => c.analysisId === analysis.id),
      findings: [...this.findings.values()]
        .filter((f) => f.analysisId === analysis.id)
        .map((f) => this.buildFindingDetail(f)),
    };
  }

  private buildFindingDetail(finding: ImpactFindingRow): ImpactFindingDetailRecord {
    const doc = this.docs.get(finding.affectedDocumentId);
    const claim = (this.claimsByDoc.get(finding.affectedDocumentId) ?? []).find(
      (c) => c.claim.id === finding.affectedClaimId,
    );
    return {
      finding,
      affectedDocumentFilename: doc?.filename ?? "unknown",
      affectedClaimStatement: claim?.claim.claimStatement ?? null,
      decisions: this.decisions.get(finding.id) ?? [],
    };
  }
}

describe("Policy change detection, organizational impact, versioning & review API", () => {
  it("links immutable uploaded documents into v1 -> v2 versions and rejects self-links & branch conflicts", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tessivra-version-"));
    try {
      const storage = new LocalFilesystemStorage(tmpDir);
      const docRepo = new InMemoryVersionDocumentRepo();
      const docService = new DocumentService({
        repository: docRepo,
        storage,
        parseQueue: new FakeParseQueue(),
        maxUploadBytes: 1024 * 1024,
      });
      const app = createApp({
        env: { CORS_ORIGIN: "http://localhost:5173" },
        checkDatabase: () =>
          Promise.resolve({
            connected: true,
            latencyMs: 1,
            pgvector: { installed: true, version: "0.8.0" },
          }),
        authResolver: () =>
          Promise.resolve({
            userId: "user-impact-test",
            userEmail: "impact@tessivra.local",
            userName: "Impact Tester",
            organizationId: "default",
            organizationName: "Test Org",
            organizationSlug: "test-org",
            role: "owner",
            reviewerIdentity: "Impact Tester <impact@tessivra.local>",
          }),
        documentService: docService,
      });

      const v1 = makeDoc({ filename: "Refund Policy v1.txt" });
      const v2 = makeDoc({ filename: "Refund Policy v2.txt" });
      const v3 = makeDoc({ filename: "Refund Policy v3.txt" });
      docRepo.rows.set(v1.id, v1);
      docRepo.rows.set(v2.id, v2);
      docRepo.rows.set(v3.id, v3);

      // Self-link blocked
      const selfRes = await request(app)
        .post(`/api/documents/${v1.id}/versions/link`)
        .send({ previousDocumentId: v1.id });
      expect(selfRes.status).toBe(400);

      // Valid v1 -> v2 link
      const linkRes = await request(app)
        .post(`/api/documents/${v2.id}/versions/link`)
        .send({ previousDocumentId: v1.id, logicalTitle: "Refund Policy" });
      expect(linkRes.status).toBe(200);
      const linkBody = linkRes.body as {
        document: {
          versionNumber: number;
          previousVersionId: string | null;
          versions: unknown[];
        };
      };
      expect(linkBody.document.versionNumber).toBe(2);
      expect(linkBody.document.previousVersionId).toBe(v1.id);
      expect(linkBody.document.versions).toHaveLength(2);
      // Original v1 record remains distinct & immutable
      expect(docRepo.rows.get(v1.id)?.id).toBe(v1.id);
      expect(docRepo.rows.get(v1.id)?.versionNumber).toBe(1);

      // Branching v3 onto already-superseded v1 blocked
      const branchRes = await request(app)
        .post(`/api/documents/${v3.id}/versions/link`)
        .send({ previousDocumentId: v1.id });
      expect(branchRes.status).toBe(409);

      const logicalRes = await request(app).get("/api/documents/logical");
      expect(logicalRes.status).toBe(200);
      const logicalBody = logicalRes.body as {
        items: Array<{ title: string; versions: unknown[] }>;
      };
      expect(logicalBody.items).toHaveLength(1);
      expect(logicalBody.items[0]?.title).toBe("Refund Policy");
      expect(logicalBody.items[0]?.versions).toHaveLength(2);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("detects 7 -> 14 day refund window change, $50 -> $100 fee, added/removed rules, ignores wording-only diffs and ungrounded claims", async () => {
    const v1Doc = makeDoc({ id: crypto.randomUUID(), filename: "refund_v1.txt", versionNumber: 1 });
    const v2Doc = makeDoc({ id: crypto.randomUUID(), filename: "refund_v2.txt", versionNumber: 2 });

    const detector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-2.5-flash",
      timeoutMs: 10000,
      maxOutputTokens: 2048,
    });

    // 1. Primary 7 -> 14 calendar days + wording-only invariant + ungrounded claim rejection
    const prevClaims: ClaimDetailRecord[] = [
      makeClaimDetail({
        documentId: v1Doc.id,
        statement: "Customers can request refunds within 7 calendar days of receiving an order.",
      }),
      makeClaimDetail({
        documentId: v1Doc.id,
        statement: "Restocking fee for opened electronics is $50 per unit.",
      }),
      makeClaimDetail({
        documentId: v1Doc.id,
        statement: "Original packaging must remain intact for hardware returns.",
      }),
      makeClaimDetail({
        documentId: v1Doc.id,
        statement: "Legacy mail-in rebate vouchers expire after 30 days.",
      }),
      makeClaimDetail({
        documentId: v1Doc.id,
        statement: "Ungrounded claim that should never produce changes.",
        withEvidence: false,
      }),
    ];

    const nextClaims: ClaimDetailRecord[] = [
      makeClaimDetail({
        documentId: v2Doc.id,
        statement: "Customers can request refunds within 14 calendar days of receiving an order.",
      }),
      makeClaimDetail({
        documentId: v2Doc.id,
        statement: "Restocking fee for opened electronics is $100 per unit.",
      }),
      // Superficial wording rephrase of hardware return rule — same semantics, must NOT flag
      makeClaimDetail({
        documentId: v2Doc.id,
        statement: "For hardware returns, original packaging must remain intact.",
      }),
      // Brand new rule added
      makeClaimDetail({
        documentId: v2Doc.id,
        statement: "Supervisor approval is required before issuing cash refunds.",
        category: "procedure",
      }),
      makeClaimDetail({
        documentId: v2Doc.id,
        statement: "Ungrounded new claim should also be ignored.",
        withEvidence: false,
      }),
    ];

    const result = await detector.detectChanges({
      previousClaims: prevClaims,
      newClaims: nextClaims,
    });

    const refundChange = result.changes.find((c) => c.previousValue?.includes("7"));
    expect(refundChange).toBeDefined();
    expect(refundChange?.changeType).toBe("modified");
    expect(refundChange?.significance).toBe("high");
    expect(refundChange?.direction).toBe("increased");
    expect(refundChange?.newValue).toContain("14");
    expect(refundChange?.previousEvidence[0]?.verbatimQuote).toContain("7 calendar days");
    expect(refundChange?.newEvidence[0]?.verbatimQuote).toContain("14 calendar days");

    const feeChange = result.changes.find((c) => c.previousValue === "$50");
    expect(feeChange).toBeDefined();
    expect(feeChange?.newValue).toBe("$100");
    expect(feeChange?.direction).toBe("increased");

    const addedChange = result.changes.find((c) => c.changeType === "added");
    expect(addedChange?.newEvidence[0]?.verbatimQuote).toContain("Supervisor approval");

    const removedChange = result.changes.find((c) => c.changeType === "removed");
    expect(removedChange?.previousEvidence[0]?.verbatimQuote).toContain("rebate vouchers");

    expect(
      result.changes.some(
        (c) =>
          c.explanation.toLowerCase().includes("original packaging") ||
          c.affectedConcept.toLowerCase().includes("ungrounded"),
      ),
    ).toBe(false);

    // 2. Identical 7 -> 7 rule produces zero changes
    const identical = await detector.detectChanges({
      previousClaims: [
        makeClaimDetail({
          documentId: v1Doc.id,
          statement: "Customers can request refunds within 7 calendar days of receiving an order.",
        }),
      ],
      newClaims: [
        makeClaimDetail({
          documentId: v2Doc.id,
          statement: "Customers can request refunds within 7 calendar days of receiving an order.",
        }),
      ],
    });
    expect(identical.changes).toHaveLength(0);
  });

  it("supports live Gemini semantic pair comparison with Zod validation and reports token telemetry", async () => {
    const v1Doc = makeDoc({ id: crypto.randomUUID(), filename: "v1.txt" });
    const v2Doc = makeDoc({ id: crypto.randomUUID(), filename: "v2.txt" });

    const detector = new PolicyChangeDetector({
      mode: "live",
      apiKey: "fake-test-key",
      modelName: "gemini-2.5-flash",
      timeoutMs: 10000,
      maxOutputTokens: 1024,
      sdkClientFactory: () => ({
        models: {
          generateContent: () =>
            Promise.resolve({
              text: JSON.stringify({
                isMaterialRuleChange: true,
                changeType: "modified",
                significance: "high",
                affectedConcept: "warranty refund escalation scope",
                direction: "tightened",
                explanation:
                  "Escalation path shifted from regional desk review to mandatory finance sign-off.",
              }),
              usageMetadata: {
                promptTokenCount: 180,
                candidatesTokenCount: 45,
                totalTokenCount: 225,
              },
            }),
        },
      }),
    });

    const result = await detector.detectChanges({
      previousClaims: [
        makeClaimDetail({
          documentId: v1Doc.id,
          statement: "Warranty refund disputes must undergo regional desk approval.",
        }),
      ],
      newClaims: [
        makeClaimDetail({
          documentId: v2Doc.id,
          statement: "Warranty refund disputes must undergo finance controller audit.",
        }),
      ],
    });

    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.changeType).toBe("modified");
    expect(result.changes[0]?.significance).toBe("high");
    expect(result.changes[0]?.direction).toBe("tightened");
    expect(result.usageRecords).toHaveLength(1);
    expect(result.usageRecords[0]?.inputTokens).toBe(180);
    expect(result.usageRecords[0]?.outputTokens).toBe(45);
    expect(result.usageRecords[0]?.usageSource).toBe("provider_reported");
  });

  it("accurately classifies confirmed_outdated, related_unaffected, skips unrelated & false-friend expense rules, and never invents teams", async () => {
    const v1Doc = makeDoc({ filename: "Refund Policy v1.txt", versionNumber: 1 });
    const v2Doc = makeDoc({ filename: "Refund Policy v2.txt", versionNumber: 2 });
    const sopDoc = makeDoc({ filename: "Customer Support SOP.txt" });
    const faqDoc = makeDoc({ filename: "Customer FAQ.txt" });
    const trainDoc = makeDoc({ filename: "Onboarding Training.txt" });
    const already14Doc = makeDoc({ filename: "Billing Portal Copy.txt" });
    const securityDoc = makeDoc({ filename: "IT Password Policy.txt" });
    const expenseDoc = makeDoc({ filename: "Travel Expense Policy.txt" });
    const sparseDoc = makeDoc({ filename: "Minimal Memo.txt" });

    const detector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-2.5-flash",
      timeoutMs: 10000,
      maxOutputTokens: 2048,
    });

    const { changes } = await detector.detectChanges({
      previousClaims: [
        makeClaimDetail({
          documentId: v1Doc.id,
          statement: "Customers can request refunds within 7 calendar days of receiving an order.",
        }),
      ],
      newClaims: [
        makeClaimDetail({
          documentId: v2Doc.id,
          statement: "Customers can request refunds within 14 calendar days of receiving an order.",
        }),
      ],
    });

    const candidateDocuments: CandidateDocumentClaims[] = [
      {
        document: sopDoc,
        claims: [
          makeClaimDetail({
            documentId: sopDoc.id,
            statement:
              "Customer Support agents must verify refund requests fall within 7 calendar days before refund processing.",
          }),
        ],
      },
      {
        document: faqDoc,
        claims: [
          makeClaimDetail({
            documentId: faqDoc.id,
            statement:
              "How long do I have for a refund? Customers may ask for refunds within 7 days of delivery.",
          }),
        ],
      },
      {
        document: trainDoc,
        claims: [
          makeClaimDetail({
            documentId: trainDoc.id,
            statement:
              "During onboarding training, reps learn the refund eligibility cutoff is seven days after order receipt.",
          }),
        ],
      },
      {
        document: already14Doc,
        claims: [
          makeClaimDetail({
            documentId: already14Doc.id,
            statement:
              "Billing Operations portal displays the updated 14 calendar days refund return window.",
          }),
        ],
      },
      {
        document: securityDoc,
        claims: [
          makeClaimDetail({
            documentId: securityDoc.id,
            statement: "Employees must rotate VPN credentials every 90 days.",
          }),
        ],
      },
      {
        document: expenseDoc,
        claims: [
          makeClaimDetail({
            documentId: expenseDoc.id,
            statement:
              "Employees must submit travel expense reports and hotel receipts within 7 calendar days of trip completion.",
          }),
        ],
      },
      {
        document: sparseDoc,
        claims: [
          makeClaimDetail({
            documentId: sparseDoc.id,
            statement: "Orders are eligible for refund for 7 days.",
          }),
        ],
      },
    ];

    const findings = analyzeOrganizationalImpact({ changes, candidateDocuments });

    const byFilename = (name: string) =>
      findings.find((f) => {
        const doc = candidateDocuments.find((c) => c.document.id === f.affectedDocumentId);
        return doc?.document.filename === name;
      });

    const sopFinding = byFilename("Customer Support SOP.txt");
    expect(sopFinding?.impactClassification).toBe("confirmed_outdated");
    expect(sopFinding?.affectedTeams).toContain("Customer Support");
    expect(sopFinding?.affectedProcesses.map((p) => p.toLowerCase())).toContain(
      "refund processing",
    );
    expect(sopFinding?.affectedDocumentEvidence[0]?.verbatimQuote).toContain("7 calendar days");

    const faqFinding = byFilename("Customer FAQ.txt");
    expect(faqFinding?.impactClassification).toBe("confirmed_outdated");

    const trainFinding = byFilename("Onboarding Training.txt");
    expect(trainFinding?.impactClassification).toBe("confirmed_outdated");

    const portalFinding = byFilename("Billing Portal Copy.txt");
    expect(portalFinding?.impactClassification).toBe("related_unaffected");

    // Unrelated security policy & false-friend 7-day travel expense policy must NOT be flagged
    expect(byFilename("IT Password Policy.txt")).toBeUndefined();
    expect(byFilename("Travel Expense Policy.txt")).toBeUndefined();

    // Document with zero team/process mentions yields empty arrays (no invented entities)
    const sparseFinding = byFilename("Minimal Memo.txt");
    expect(sparseFinding?.impactClassification).toBe("confirmed_outdated");
    expect(sparseFinding?.affectedTeams).toEqual([]);
    expect(sparseFinding?.affectedProcesses).toEqual([]);
  });

  it("executes worker asynchronously, rejects stale generations, and persists approve/reject audit decisions via API", async () => {
    const logicalId = crypto.randomUUID();
    const v1Doc = makeDoc({
      filename: "Refund Policy v1.txt",
      logicalDocumentId: logicalId,
      versionNumber: 1,
    });
    const v2Doc = makeDoc({
      filename: "Refund Policy v2.txt",
      logicalDocumentId: logicalId,
      versionNumber: 2,
      previousVersionId: v1Doc.id,
    });
    const sopDoc = makeDoc({ filename: "Customer Support SOP.txt" });

    const repo = new InMemoryChangeRepository();
    repo.seedDocWithClaims(v1Doc, [
      makeClaimDetail({
        documentId: v1Doc.id,
        statement: "Customers can request refunds within 7 calendar days of receiving an order.",
      }),
    ]);
    repo.seedDocWithClaims(v2Doc, [
      makeClaimDetail({
        documentId: v2Doc.id,
        statement: "Customers can request refunds within 14 calendar days of receiving an order.",
      }),
    ]);
    repo.seedDocWithClaims(sopDoc, [
      makeClaimDetail({
        documentId: sopDoc.id,
        statement:
          "Customer Support agents must decline refund requests after 7 calendar days during refund processing.",
      }),
    ]);

    const queue = new FakeChangeQueue();
    const service = new ChangeAnalysisService({
      repository: repo,
      changeQueue: queue,
      aiMode: "mock",
      modelName: "gemini-2.5-flash",
    });
    const detector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-2.5-flash",
      timeoutMs: 10000,
      maxOutputTokens: 2048,
    });
    const worker = new PolicyChangeAnalysisWorker({
      repository: repo,
      changeDetector: detector,
    });

    const app = createApp({
      env: { CORS_ORIGIN: "http://localhost:5173" },
      checkDatabase: () =>
        Promise.resolve({
          connected: true,
          latencyMs: 1,
          pgvector: { installed: true, version: "0.8.0" },
        }),
      authResolver: () =>
        Promise.resolve({
          userId: "user-impact-test",
          userEmail: "impact@tessivra.local",
          userName: "Impact Tester",
          organizationId: "default",
          organizationName: "Test Org",
          organizationSlug: "test-org",
          role: "owner",
          reviewerIdentity: "Impact Tester <impact@tessivra.local>",
        }),
      changeService: service,
    });

    // 1. Trigger comparison via API -> 202
    const compareRes = await request(app)
      .post("/api/changes/compare")
      .send({ previousDocumentId: v1Doc.id, newDocumentId: v2Doc.id });
    expect(compareRes.status).toBe(202);
    const compareBody = compareRes.body as {
      skipped: boolean;
      analysis: { id: string };
    };
    expect(compareBody.skipped).toBe(false);
    const analysisId = compareBody.analysis.id;
    expect(queue.jobs).toHaveLength(1);

    const firstJob = queue.jobs[0];
    if (!firstJob) throw new Error("Expected queued job");

    // Stale generation payload must safely no-op without corrupting state
    await worker.processJob({
      jobId: "stale-boss-id",
      rawPayload: { ...firstJob, analysisGeneration: 99 },
      retryCount: 0,
    });
    expect(repo.analyses.get(analysisId)?.executionStatus).toBe("queued");

    // 2. Process real job
    await worker.processJob({
      jobId: "boss-1",
      rawPayload: firstJob,
      retryCount: 0,
    });

    // 3. Duplicate compare without force -> 200 skipped
    const dupRes = await request(app)
      .post("/api/changes/compare")
      .send({ previousDocumentId: v1Doc.id, newDocumentId: v2Doc.id });
    expect(dupRes.status).toBe(200);
    const dupBody = dupRes.body as { skipped: boolean };
    expect(dupBody.skipped).toBe(true);

    // 4. Inspect analysis & filter findings
    const detailRes = await request(app).get(`/api/changes/${analysisId}`);
    expect(detailRes.status).toBe(200);
    const detailBody = detailRes.body as {
      analysis: {
        executionStatus: string;
        changes: unknown[];
        findings: Array<{ id: string }>;
      };
    };
    expect(detailBody.analysis.executionStatus).toBe("succeeded");
    expect(detailBody.analysis.changes).toHaveLength(1);
    expect(detailBody.analysis.findings).toHaveLength(1);

    const findingId = detailBody.analysis.findings[0]?.id ?? "";
    expect(findingId).not.toBe("");

    const filteredRes = await request(app).get(
      `/api/changes/${analysisId}/findings?classification=confirmed_outdated&reviewStatus=proposed`,
    );
    expect(filteredRes.status).toBe(200);
    const filteredBody = filteredRes.body as { items: unknown[] };
    expect(filteredBody.items).toHaveLength(1);

    // 5. Approve with reviewer note, then reject -> verify append-only decision history
    const approveRes = await request(app)
      .post(`/api/impact-findings/${findingId}/approve`)
      .send({ reviewer: "alice@tessivra.local", note: "Confirmed SOP needs update." });
    expect(approveRes.status).toBe(200);
    const approveBody = approveRes.body as {
      finding: { reviewStatus: string; decisions: unknown[] };
    };
    expect(approveBody.finding.reviewStatus).toBe("approved");
    expect(approveBody.finding.decisions).toHaveLength(1);

    const rejectRes = await request(app)
      .post(`/api/impact-findings/${findingId}/reject`)
      .send({ reviewer: "bob@tessivra.local", note: "Superseded by separate SOP." });
    expect(rejectRes.status).toBe(200);
    const rejectBody = rejectRes.body as {
      finding: { reviewStatus: string; decisions: unknown[] };
    };
    expect(rejectBody.finding.reviewStatus).toBe("rejected");
    expect(rejectBody.finding.decisions).toHaveLength(2);

    const historyRes = await request(app).get(`/api/impact-findings/${findingId}/decisions`);
    expect(historyRes.status).toBe(200);
    const historyBody = historyRes.body as {
      items: Array<{ newStatus: string }>;
    };
    expect(historyBody.items).toHaveLength(2);
    expect(historyBody.items[0]?.newStatus).toBe("approved");
    expect(historyBody.items[1]?.newStatus).toBe("rejected");
  });

  it("flags qualitative ambiguity in mock mode and handles retryable vs terminal worker failures", async () => {
    const v1Doc = makeDoc({ filename: "Refund Policy v1.txt", versionNumber: 1 });
    const v2Doc = makeDoc({ filename: "Refund Policy v2.txt", versionNumber: 2 });

    const mockDetector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-2.5-flash",
      timeoutMs: 10000,
      maxOutputTokens: 1024,
    });

    const ambigResult = await mockDetector.detectChanges({
      previousClaims: [
        makeClaimDetail({
          documentId: v1Doc.id,
          statement:
            "Customers requesting refunds for opened electronics receive partial store credit upon warehouse review.",
        }),
      ],
      newClaims: [
        makeClaimDetail({
          documentId: v2Doc.id,
          statement:
            "Customers requesting refunds for opened electronics require original seal verification and finance signoff.",
        }),
      ],
    });

    expect(ambigResult.changes.length).toBeGreaterThanOrEqual(1);
    const ambig = ambigResult.changes.find((c) => c.changeType === "ambiguous");
    expect(ambig).toBeDefined();

    // Test retryable failure in live detector vs terminal malformed error
    const repo = new InMemoryChangeRepository();
    repo.seedDocWithClaims(v1Doc, [
      makeClaimDetail({
        documentId: v1Doc.id,
        statement: "Refunds for opened laptops depend on regional inspection.",
      }),
    ]);
    repo.seedDocWithClaims(v2Doc, [
      makeClaimDetail({
        documentId: v2Doc.id,
        statement: "Refunds for opened laptops require finance audit controller signoff.",
      }),
    ]);

    const failingLiveDetector = new PolicyChangeDetector({
      mode: "live",
      apiKey: "fake-test-api-key",
      modelName: "gemini-2.5-flash",
      timeoutMs: 5000,
      maxOutputTokens: 512,
      sdkClientFactory: () => ({
        models: {
          generateContent: () => Promise.reject(new Error("429 Resource Exhausted rate limit")),
        },
      }),
    });

    // Live detector gracefully degrades failed LLM call into an ambiguous item with failed telemetry
    const degraded = await failingLiveDetector.detectChanges({
      previousClaims: [
        makeClaimDetail({
          documentId: v1Doc.id,
          statement: "Refunds for opened electronics must pass warehouse inspection.",
        }),
      ],
      newClaims: [
        makeClaimDetail({
          documentId: v2Doc.id,
          statement: "Refunds for opened electronics must pass finance audit approval.",
        }),
      ],
    });
    expect(degraded.changes[0]?.changeType).toBe("ambiguous");
    expect(degraded.usageRecords[0]?.requestStatus).toBe("failed");

    // Test PolicyChangeAnalysisWorker retryable vs exhausted failure handling
    const throwingDetector = {
      detectChanges: () =>
        Promise.reject(
          new AiExtractionError({
            code: "GEMINI_RATE_LIMITED",
            category: "rate_limit",
            message: "429 Resource Exhausted rate limit",
            retryable: true,
          }),
        ),
    } as unknown as PolicyChangeDetector;

    const worker = new PolicyChangeAnalysisWorker({
      repository: repo,
      changeDetector: throwingDetector,
      retryLimit: 2,
    });

    const req = await repo.requestComparison({
      previousDocumentId: v1Doc.id,
      newDocumentId: v2Doc.id,
      aiMode: "live",
      modelName: "gemini-2.5-flash",
      force: false,
    });

    await expect(
      worker.processJob({
        jobId: "boss-retry-1",
        rawPayload: {
          analysisId: req.analysis.id,
          previousDocumentId: v1Doc.id,
          newDocumentId: v2Doc.id,
          analysisGeneration: req.analysis.analysisGeneration,
        },
        retryCount: 0,
      }),
    ).rejects.toThrow(/429/);

    expect(repo.analyses.get(req.analysis.id)?.executionStatus).toBe("queued");

    // Final retry exhausted -> marks failed cleanly without throwing
    await worker.processJob({
      jobId: "boss-retry-final",
      rawPayload: {
        analysisId: req.analysis.id,
        previousDocumentId: v1Doc.id,
        newDocumentId: v2Doc.id,
        analysisGeneration: req.analysis.analysisGeneration,
      },
      retryCount: 2,
    });

    expect(repo.analyses.get(req.analysis.id)?.executionStatus).toBe("failed");
  });

  it("Sprint 2: traces KB relationships, guards scope/jurisdiction/date/exceptions, separates confidence and severity, and enforces review concurrency & idempotency", async () => {
    const now = new Date();
    const docV1 = makeDoc({ id: crypto.randomUUID(), filename: "refund-policy-v1.pdf" });
    const docV2 = makeDoc({
      id: crypto.randomUUID(),
      filename: "refund-policy-v2.pdf",
      versionNumber: 2,
      previousVersionId: docV1.id,
    });
    const sopDoc = makeDoc({ id: crypto.randomUUID(), filename: "support-sop.pdf" });
    const faqDoc = makeDoc({ id: crypto.randomUUID(), filename: "customer-faq.pdf" });
    const tplDoc = makeDoc({ id: crypto.randomUUID(), filename: "support-template.pdf" });
    const indirectDoc = makeDoc({ id: crypto.randomUUID(), filename: "escalation-playbook.pdf" });
    const euDoc = makeDoc({ id: crypto.randomUUID(), filename: "eu-gdpr-refund-addendum.pdf" });
    const exceptionDoc = makeDoc({
      id: crypto.randomUUID(),
      filename: "defective-goods-exception.pdf",
    });
    const travelDoc = makeDoc({ id: crypto.randomUUID(), filename: "travel-expense.pdf" });
    const ungroundedDoc = makeDoc({ id: crypto.randomUUID(), filename: "ungrounded-notes.pdf" });
    const alignedDoc = makeDoc({ id: crypto.randomUUID(), filename: "billing-aligned-guide.pdf" });
    const futureDoc = makeDoc({ id: crypto.randomUUID(), filename: "legacy-2020-archive.pdf" });

    const prevClaim = makeClaimDetail({
      documentId: docV1.id,
      documentFilename: docV1.filename,
      statement:
        "United States retail customers may request refunds within 7 calendar days of delivery.",
      category: "deadline",
    });
    prevClaim.claim.validFrom = new Date("2025-01-01T00:00:00Z");

    const newClaim = makeClaimDetail({
      documentId: docV2.id,
      documentFilename: docV2.filename,
      statement:
        "United States retail customers may request refunds within 14 calendar days of delivery.",
      category: "deadline",
    });
    newClaim.claim.validFrom = new Date("2026-01-01T00:00:00Z");

    const detector = new PolicyChangeDetector({
      mode: "mock",
      apiKey: "",
      modelName: "gemini-2.5-flash",
      timeoutMs: 5000,
      maxOutputTokens: 2048,
    });
    const detected = await detector.detectChanges({
      previousClaims: [prevClaim],
      newClaims: [newClaim],
    });
    expect(detected.changes).toHaveLength(1);

    const sopClaim = makeClaimDetail({
      documentId: sopDoc.id,
      documentFilename: sopDoc.filename,
      statement:
        "Agents must decline refund requests after 7 calendar days during refund processing.",
      category: "procedure",
    });
    const faqClaim = makeClaimDetail({
      documentId: faqDoc.id,
      documentFilename: faqDoc.filename,
      statement: "Customers can return items for a refund within 7 calendar days.",
      category: "policy",
    });
    const tplClaim = makeClaimDetail({
      documentId: tplDoc.id,
      documentFilename: tplDoc.filename,
      statement: "Reply template confirms refund window is capped at 7 calendar days.",
      category: "policy",
    });
    const indirectClaim = makeClaimDetail({
      documentId: indirectDoc.id,
      documentFilename: indirectDoc.filename,
      statement: "Escalation desk logs supervisor approvals on complex disputes.",
      category: "procedure",
    });
    const euClaim = makeClaimDetail({
      documentId: euDoc.id,
      documentFilename: euDoc.filename,
      statement: "European Union GDPR retail customers receive refunds within 7 calendar days.",
      category: "deadline",
    });
    const exceptionClaim = makeClaimDetail({
      documentId: exceptionDoc.id,
      documentFilename: exceptionDoc.filename,
      statement: "Except when an item arrives damaged on arrival, no refund fee applies.",
      category: "condition_exception",
    });
    const travelClaim = makeClaimDetail({
      documentId: travelDoc.id,
      documentFilename: travelDoc.filename,
      statement: "Employees submit travel expense receipts within 7 calendar days.",
      category: "deadline",
    });
    const ungroundedClaim = makeClaimDetail({
      documentId: ungroundedDoc.id,
      documentFilename: ungroundedDoc.filename,
      statement: "Unverified rumor about 7 calendar days refund rule.",
      withEvidence: false,
    });
    const alignedClaim = makeClaimDetail({
      documentId: alignedDoc.id,
      documentFilename: alignedDoc.filename,
      statement: "Customers are eligible for refunds within 14 calendar days.",
      category: "policy",
    });
    const oldArchivedClaim = makeClaimDetail({
      documentId: futureDoc.id,
      documentFilename: futureDoc.filename,
      statement: "Legacy refund rule allowed 7 calendar days during 2020 transition.",
      category: "deadline",
    });
    oldArchivedClaim.claim.validFrom = new Date("2020-01-01T00:00:00Z");
    oldArchivedClaim.claim.validUntil = new Date("2020-12-31T00:00:00Z");

    const sharedProcessEntId = crypto.randomUUID();
    const unlinkedCheck = analyzeOrganizationalImpact({
      changes: detected.changes,
      previousClaims: [prevClaim],
      newClaims: [newClaim],
      candidateDocuments: [
        {
          document: faqDoc,
          claims: [
            makeClaimDetail({
              documentId: faqDoc.id,
              documentFilename: faqDoc.filename,
              statement: "Refunds must be requested within 7 calendar days.",
            }),
          ],
        },
      ],
    });
    expect(unlinkedCheck[0]?.affectedTeams).toEqual([]);
    expect(unlinkedCheck[0]?.affectedProcesses).toEqual([]);

    const findings = analyzeOrganizationalImpact({
      changes: detected.changes,
      previousClaims: [prevClaim],
      newClaims: [newClaim],
      candidateDocuments: [
        { document: sopDoc, claims: [sopClaim] },
        { document: faqDoc, claims: [faqClaim] },
        { document: tplDoc, claims: [tplClaim] },
        { document: indirectDoc, claims: [indirectClaim] },
        { document: euDoc, claims: [euClaim] },
        { document: exceptionDoc, claims: [exceptionClaim] },
        { document: travelDoc, claims: [travelClaim] },
        { document: ungroundedDoc, claims: [ungroundedClaim] },
        { document: alignedDoc, claims: [alignedClaim] },
        { document: futureDoc, claims: [oldArchivedClaim] },
      ],
      knowledgeGraph: {
        entities: [
          {
            id: sharedProcessEntId,
            organizationId: "default",
            entityType: "process",
            canonicalName: "Dispute Escalation",
            normalizedName: "dispute escalation",
            description: null,
            sourceDocumentId: sopDoc.id,
            sourceReferences: [],
            confidence: null,
            verificationStatus: "candidate",
            validFrom: null,
            validUntil: null,
            createdAt: now,
            updatedAt: now,
          },
        ],
        relationships: [
          {
            id: crypto.randomUUID(),
            organizationId: "default",
            relationType: "affects_process",
            sourceEntityId: null,
            targetEntityId: sharedProcessEntId,
            sourceClaimId: newClaim.claim.id,
            targetClaimId: null,
            sourceDocumentId: docV2.id,
            targetDocumentId: null,
            evidenceId: null,
            status: "confirmed",
            confidence: 0.9,
            rationale: null,
            documentId: docV2.id,
            documentVersionNumber: 2,
            extractionRunId: null,
            changeAnalysisId: null,
            sectionId: null,
            pageNo: 1,
            verbatimQuote: null,
            charStart: null,
            charEnd: null,
            anchor: null,
            relationshipFingerprint: "a".repeat(64),
            validFrom: null,
            validUntil: null,
            observedAt: now,
            supersededAt: null,
            reviewedBy: null,
            reviewedAt: null,
            createdAt: now,
            updatedAt: now,
          },
          {
            id: crypto.randomUUID(),
            organizationId: "default",
            relationType: "affects_process",
            sourceEntityId: null,
            targetEntityId: sharedProcessEntId,
            sourceClaimId: indirectClaim.claim.id,
            targetClaimId: null,
            sourceDocumentId: indirectDoc.id,
            targetDocumentId: null,
            evidenceId: null,
            status: "confirmed",
            confidence: 0.9,
            rationale: null,
            documentId: indirectDoc.id,
            documentVersionNumber: 1,
            extractionRunId: null,
            changeAnalysisId: null,
            sectionId: null,
            pageNo: 1,
            verbatimQuote: null,
            charStart: null,
            charEnd: null,
            anchor: null,
            relationshipFingerprint: "b".repeat(64),
            validFrom: null,
            validUntil: null,
            observedAt: now,
            supersededAt: null,
            reviewedBy: null,
            reviewedAt: null,
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
    });

    // Directly affected SOP, FAQ, Template present; Indirect KB-linked doc present; EU GDPR / Travel / Archived / Ungrounded excluded!
    expect(findings.find((f) => f.affectedDocumentId === sopDoc.id)?.relationshipType).toBe(
      "direct",
    );
    expect(findings.find((f) => f.affectedDocumentId === faqDoc.id)?.impactClassification).toBe(
      "confirmed_outdated",
    );
    expect(findings.find((f) => f.affectedDocumentId === tplDoc.id)?.impactClassification).toBe(
      "confirmed_outdated",
    );
    const indirectFinding = findings.find((f) => f.affectedDocumentId === indirectDoc.id);
    expect(indirectFinding?.relationshipType).toBe("indirect");
    expect(indirectFinding?.affectedProcesses).toContain("Dispute Escalation");

    const alignedFinding = findings.find((f) => f.affectedDocumentId === alignedDoc.id);
    expect(alignedFinding?.impactClassification).toBe("related_unaffected");
    // Independent confidence vs severity: aligned doc has high confidence (~0.85+), low consequence severity!
    expect(alignedFinding?.confidence).toBeGreaterThanOrEqual(0.8);
    expect(alignedFinding?.severity).toBe("low");

    expect(findings.find((f) => f.affectedDocumentId === euDoc.id)).toBeUndefined();
    expect(findings.find((f) => f.affectedDocumentId === travelDoc.id)).toBeUndefined();
    expect(findings.find((f) => f.affectedDocumentId === ungroundedDoc.id)).toBeUndefined();
    expect(findings.find((f) => f.affectedDocumentId === futureDoc.id)).toBeUndefined();
    const exceptionFinding = findings.find((f) => f.affectedDocumentId === exceptionDoc.id);
    expect(exceptionFinding?.impactClassification).toBe("potentially_affected");
    expect(exceptionFinding?.relationshipType).toBe("uncertain");
    expect(exceptionFinding?.confidenceFactors.exceptionCompatible).toBe(false);
    expect(exceptionFinding?.confidence).toBeLessThan(0.5);
    // Uncertain exception relationship must not be promoted to high severity solely from source deadline_shift
    expect(["low", "medium"]).toContain(exceptionFinding?.severity);

    // Test human review concurrency, idempotencyKey, invalid transition, and HTTP /api/impact-findings filters
    const memRepo = new InMemoryChangeRepository();
    memRepo.docs.set(docV1.id, docV1);
    memRepo.docs.set(docV2.id, docV2);
    memRepo.docs.set(sopDoc.id, sopDoc);
    memRepo.claimsByDoc.set(docV1.id, [prevClaim]);
    memRepo.claimsByDoc.set(docV2.id, [newClaim]);
    memRepo.claimsByDoc.set(sopDoc.id, [sopClaim]);

    const analysisReq = await memRepo.requestComparison({
      previousDocumentId: docV1.id,
      newDocumentId: docV2.id,
      aiMode: "mock",
      modelName: "gemini-2.5-flash",
      force: false,
    });
    await memRepo.claimAnalysisRun({
      analysisId: analysisReq.analysis.id,
      analysisGeneration: 1,
      pgBossJobId: "job-s2",
    });
    const sopOnlyFindings = analyzeOrganizationalImpact({
      changes: detected.changes,
      previousClaims: [prevClaim],
      newClaims: [newClaim],
      candidateDocuments: [{ document: sopDoc, claims: [sopClaim] }],
    });
    await memRepo.completeAnalysisSuccess({
      analysisId: analysisReq.analysis.id,
      analysisGeneration: 1,
      changes: detected.changes,
      findings: sopOnlyFindings,
      usageRecords: [],
    });

    const service = new ChangeAnalysisService({
      repository: memRepo,
      changeQueue: { enqueue: () => Promise.resolve("job-q") },
      aiMode: "mock",
      modelName: "gemini-2.5-flash",
    });
    let activeTestOrg = "default";
    const app = createApp({
      env: { CORS_ORIGIN: "http://localhost:5173" },
      checkDatabase: () =>
        Promise.resolve({
          connected: true,
          latencyMs: 1,
          pgvector: { installed: true, version: "0.8.0" },
        }),
      authResolver: () =>
        Promise.resolve({
          userId: "user-impact-test",
          userEmail: "alice@tessivra.local",
          userName: "Alice",
          organizationId: activeTestOrg,
          organizationName: "Test Org",
          organizationSlug: "test-org",
          role: "reviewer",
          reviewerIdentity: "Alice <alice@tessivra.local>",
        }),
      changeService: service,
    });

    const listAll = await request(app).get(
      "/api/impact-findings?severity=high&relationshipType=direct",
    );
    expect(listAll.status).toBe(200);
    const listBody = listAll.body as {
      items: Array<{ id: string; version: number }>;
      total: number;
    };
    expect(listBody.total).toBe(1);
    const targetFinding = listBody.items[0];
    if (!targetFinding) throw new Error("Expected targetFinding");

    const badFilter = await request(app).get("/api/impact-findings?severity=invalid_sev");
    expect(badFilter.status).toBe(400);

    // Cross-tenant query param override rejected cleanly (403); switching authenticated org returns empty set
    const spoofedOrgRes = await request(app).get(
      "/api/impact-findings?organizationId=other-tenant",
    );
    expect(spoofedOrgRes.status).toBe(403);

    activeTestOrg = "other-tenant";
    const otherOrg = await request(app).get("/api/impact-findings");
    expect(otherOrg.status).toBe(200);
    expect((otherOrg.body as { total: number }).total).toBe(0);
    activeTestOrg = "default";

    // Approve with idempotencyKey + expectedVersion
    const idemKey = "review-op-1";
    const approve1 = await request(app)
      .post(`/api/impact-findings/${targetFinding.id}/approve`)
      .send({
        reviewer: "alice",
        note: "Verified SOP rule",
        idempotencyKey: idemKey,
        expectedVersion: 1,
      });
    expect(approve1.status).toBe(200);
    expect(
      (approve1.body as { finding: { version: number; reviewStatus: string } }).finding.version,
    ).toBe(2);

    // Retry with same idempotencyKey -> returns 200 without duplicating decision!
    const approveReplay = await request(app)
      .post(`/api/impact-findings/${targetFinding.id}/approve`)
      .send({
        reviewer: "alice",
        note: "Verified SOP rule",
        idempotencyKey: idemKey,
        expectedVersion: 1,
      });
    expect(approveReplay.status).toBe(200);
    const decsAfterReplay = await request(app).get(
      `/api/impact-findings/${targetFinding.id}/decisions`,
    );
    expect((decsAfterReplay.body as { items: unknown[] }).items).toHaveLength(1);

    // Concurrent stale expectedVersion=1 with new key -> 409 conflict
    const conflictReq = await request(app)
      .post(`/api/impact-findings/${targetFinding.id}/reject`)
      .send({ reviewer: "bob", idempotencyKey: "review-op-2", expectedVersion: 1 });
    expect(conflictReq.status).toBe(409);

    // Duplicate same-state transition without idempotencyKey -> 409
    const dupStateReq = await request(app)
      .post(`/api/impact-findings/${targetFinding.id}/approve`)
      .send({ reviewer: "bob" });
    expect(dupStateReq.status).toBe(409);

    // Explicit switch approved -> rejected preserves audit history cleanly
    const rejectSwitch = await request(app)
      .post(`/api/impact-findings/${targetFinding.id}/reject`)
      .send({ reviewer: "bob", note: "Re-evaluated after legal note", expectedVersion: 2 });
    expect(rejectSwitch.status).toBe(200);
    const decsFinal = await request(app).get(`/api/impact-findings/${targetFinding.id}/decisions`);
    expect((decsFinal.body as { items: Array<{ action: string }> }).items).toHaveLength(2);
    expect(
      (decsFinal.body as { items: Array<{ action: string }> }).items.map((d) => d.action),
    ).toEqual(["approve", "reject"]);
  });
});
