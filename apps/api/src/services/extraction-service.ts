import type { GeminiMode } from "../config/env.js";
import type { ClaimDetailRecord, ExtractionRepository } from "../db/extraction-repository.js";
import type {
  AiUsageRecordRow,
  AmendmentDetails,
  ClaimCategory,
  ClaimReviewDecisionRow,
  ClaimReviewStatus,
  ClaimValidationStatus,
  ClassificationEvidenceSnapshot,
  EvidenceAnchor,
  ExtractionRunRow,
  ExtractionSectionOutcomeRow,
  RejectedClaimCandidateRow,
  RejectedEvidenceCheckSnapshot,
} from "../db/schema.js";
import { formatDocumentCategoryLabel } from "../extraction/document-classifier.js";
import type { ExtractQueue } from "../jobs/extract-queue.js";
import { AppError } from "../middleware/error-handler.js";

export interface ExtractionSectionOutcomeDto {
  id: string;
  sectionId: string;
  chunkIndex: number;
  chunkCount: number;
  sectionHeading: string;
  pageStart: number | null;
  pageEnd: number | null;
  outcome: string;
  aiMode: string;
  modelName: string;
  claimCount: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  failureReason: string | null;
  createdAt: string;
}

export interface SectionCoverageBreakdownDto {
  totalSectionsCount: number;
  evaluatedSectionsCount: number;
  extractedClaimsSections: number;
  noRelevantClaimsSections: number;
  skippedSectionsCount: number;
  skippedUnsupportedLanguageSections: number;
  incompleteInputSections: number;
  failedSectionsCount: number;
  failedValidationSections: number;
  failedProcessingSections: number;
  partiallyEvaluatedSections: number;
}

const VALIDATION_FAILURE_REASON_PATTERN =
  /schema validation|too big|malformed|input_token_limit|invalid_json|non-json|empty response|gemini_schema_mismatch/i;

/**
 * Computes unambiguous section-level coverage counts and diagnostic failure/skip breakdowns
 * from chunk/section extraction outcomes. Failed or skipped sections are never counted as evaluated.
 */
export function computeSectionCoverageBreakdown(
  outcomes: ReadonlyArray<{
    sectionId: string;
    outcome: string;
    failureReason: string | null;
  }>,
  explicitTotalSectionsCount?: number,
): SectionCoverageBreakdownDto {
  const bySection = new Map<string, { outcomes: Set<string>; reasons: string[] }>();
  for (const item of outcomes) {
    const entry = bySection.get(item.sectionId) ?? { outcomes: new Set<string>(), reasons: [] };
    entry.outcomes.add(item.outcome);
    if (item.failureReason) {
      entry.reasons.push(item.failureReason);
    }
    bySection.set(item.sectionId, entry);
  }

  let extractedClaimsSections = 0;
  let noRelevantClaimsSections = 0;
  let skippedUnsupportedLanguageSections = 0;
  let incompleteInputSections = 0;
  let failedValidationSections = 0;
  let failedProcessingSections = 0;
  let partiallyEvaluatedSections = 0;

  for (const entry of bySection.values()) {
    const outcomeSet = entry.outcomes;
    if (outcomeSet.has("failed")) {
      if (outcomeSet.has("extracted_claims") || outcomeSet.has("no_relevant_claims")) {
        partiallyEvaluatedSections += 1;
      }
      const isValidation = entry.reasons.some((r) => VALIDATION_FAILURE_REASON_PATTERN.test(r));
      if (isValidation) {
        failedValidationSections += 1;
      } else {
        failedProcessingSections += 1;
      }
    } else if (outcomeSet.has("extracted_claims")) {
      extractedClaimsSections += 1;
    } else if (outcomeSet.has("no_relevant_claims")) {
      noRelevantClaimsSections += 1;
    } else if (outcomeSet.has("skipped_unsupported_language")) {
      skippedUnsupportedLanguageSections += 1;
    } else {
      incompleteInputSections += 1;
    }
  }

  const evaluatedSectionsCount = extractedClaimsSections + noRelevantClaimsSections;
  const skippedSectionsCount = skippedUnsupportedLanguageSections + incompleteInputSections;
  const failedSectionsCount = failedValidationSections + failedProcessingSections;

  return {
    totalSectionsCount: explicitTotalSectionsCount ?? bySection.size,
    evaluatedSectionsCount,
    extractedClaimsSections,
    noRelevantClaimsSections,
    skippedSectionsCount,
    skippedUnsupportedLanguageSections,
    incompleteInputSections,
    failedSectionsCount,
    failedValidationSections,
    failedProcessingSections,
    partiallyEvaluatedSections,
  };
}

export interface ExtractionRunDto {
  id: string;
  documentId: string;
  parseAttemptId: string;
  jobGeneration: number;
  attemptNumber: number;
  executionStatus: string;
  aiMode: string;
  isMock: boolean;
  modelName: string;
  documentCategory: string | null;
  documentCategoryLabel: string;
  classificationConfidence: number | null;
  classificationReasoning: string | null;
  classificationEvidence: ClassificationEvidenceSnapshot[];
  claimsExtractedCount: number | null;
  claimsFlaggedCount: number | null;
  claimsRejectedCount: number | null;
  totalSectionsCount: number | null;
  evaluatedSectionsCount: number | null;
  failedSectionsCount: number | null;
  skippedSectionsCount: number | null;
  coverageBreakdown?: SectionCoverageBreakdownDto;
  sectionOutcomes?: ExtractionSectionOutcomeDto[];
  errorCode: string | null;
  errorCategory: string | null;
  errorMessage: string | null;
  isPublished: boolean;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface ClaimEvidenceDto {
  id: string;
  claimId: string;
  documentId: string;
  sectionId: string;
  sectionHeading: string | null;
  sectionPath: string[] | null;
  verbatimQuote: string;
  quoteHash: string;
  matchType: string;
  charStart: number;
  charEnd: number;
  pageNo: number | null;
  anchor: EvidenceAnchor;
  createdAt: string;
}

export interface ClaimReviewDecisionDto {
  id: string;
  previousStatus: string;
  newStatus: string;
  decisionNote: string | null;
  reviewerIdentity: string;
  createdAt: string;
}

export interface ClaimDto {
  id: string;
  organizationId: string;
  documentId: string;
  documentFilename: string;
  parseAttemptId: string;
  extractionRunId: string;
  category: string;
  claimStatement: string;
  subject: string;
  predicate: string;
  objectValue: string;
  conditions: string[];
  applicabilityScope: string | null;
  effectiveDate: string | null;
  deadlineOrDuration: string | null;
  sourceSection: string | null;
  sourcePage: number | null;
  amendmentDetails: AmendmentDetails | null;
  validationStatus: string;
  validationIssues: string[];
  confidence: number | null;
  reviewStatus: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  isActive: boolean;
  temporalStatus: string;
  validFrom: string | null;
  validUntil: string | null;
  observedAt: string;
  supersededAt: string | null;
  supersededByClaimId: string | null;
  createdAt: string;
  updatedAt: string;
  evidence: ClaimEvidenceDto[];
  decisions: ClaimReviewDecisionDto[];
}

export interface AiUsageRecordDto {
  id: string;
  provider: string;
  aiMode: string;
  modelName: string;
  documentId: string;
  extractionRunId: string | null;
  changeAnalysisId: string | null;
  sectionBatchIndex: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  estimatedInputTokens: number | null;
  estimatedOutputTokens: number | null;
  usageSource: string;
  estimatedCostUsd: string | null;
  costBasis: string;
  requestStatus: string;
  errorCategory: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface ExtractionStatusAndUsageDto {
  config: {
    mode: GeminiMode;
    modelName: string;
    maxInputTokens: number;
    maxOutputTokens: number;
    apiKeyConfigured: boolean;
  };
  totals: {
    actualProviderInputTokens: number;
    actualProviderOutputTokens: number;
    actualProviderTotalTokens: number;
    estimatedInputTokens: number;
    estimatedOutputTokens: number;
    estimatedCostUsd: string;
    actualCostUsd: string;
    estimatedOnlyCostUsd: string;
    requestCount: number;
    failedRequestCount: number;
  };
  runs: ExtractionRunDto[];
  usageRecords: AiUsageRecordDto[];
}

export function toSectionOutcomeDto(row: ExtractionSectionOutcomeRow): ExtractionSectionOutcomeDto {
  return {
    id: row.id,
    sectionId: row.sectionId,
    chunkIndex: row.chunkIndex,
    chunkCount: row.chunkCount,
    sectionHeading: row.sectionHeading,
    pageStart: row.pageStart,
    pageEnd: row.pageEnd,
    outcome: row.outcome,
    aiMode: row.aiMode,
    modelName: row.modelName,
    claimCount: row.claimCount,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    totalTokens: row.totalTokens,
    failureReason: row.failureReason,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface RejectedClaimCandidateDto {
  id: string;
  documentId: string;
  extractionRunId: string;
  sectionId: string | null;
  chunkIndex: number;
  category: string | null;
  claimStatement: string;
  subject: string | null;
  predicate: string | null;
  objectValue: string | null;
  rejectionStage: string;
  rejectionReason: string;
  validationIssues: string[];
  evidenceVerificationResult: RejectedEvidenceCheckSnapshot[];
  aiMode: string;
  modelName: string;
  createdAt: string;
}

export function toRejectedCandidateDto(row: RejectedClaimCandidateRow): RejectedClaimCandidateDto {
  return {
    id: row.id,
    documentId: row.documentId,
    extractionRunId: row.extractionRunId,
    sectionId: row.sectionId,
    chunkIndex: row.chunkIndex,
    category: row.category,
    claimStatement: row.claimStatement,
    subject: row.subject,
    predicate: row.predicate,
    objectValue: row.objectValue,
    rejectionStage: row.rejectionStage,
    rejectionReason: row.rejectionReason,
    validationIssues: row.validationIssues,
    evidenceVerificationResult: row.evidenceVerificationResult,
    aiMode: row.aiMode,
    modelName: row.modelName,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toExtractionRunDto(
  row: ExtractionRunRow,
  outcomes?: ExtractionSectionOutcomeRow[],
): ExtractionRunDto {
  const coverageBreakdown =
    outcomes && outcomes.length > 0
      ? computeSectionCoverageBreakdown(outcomes, row.totalSectionsCount ?? undefined)
      : undefined;

  return {
    id: row.id,
    documentId: row.documentId,
    parseAttemptId: row.parseAttemptId,
    jobGeneration: row.jobGeneration,
    attemptNumber: row.attemptNumber,
    executionStatus: row.executionStatus,
    aiMode: row.aiMode,
    isMock: row.aiMode === "mock",
    modelName: row.modelName,
    documentCategory: row.documentCategory,
    documentCategoryLabel: formatDocumentCategoryLabel(row.documentCategory),
    classificationConfidence: row.classificationConfidence,
    classificationReasoning: row.classificationReasoning,
    classificationEvidence: row.classificationEvidence,
    claimsExtractedCount: row.claimsExtractedCount,
    claimsFlaggedCount: row.claimsFlaggedCount,
    claimsRejectedCount: row.claimsRejectedCount,
    totalSectionsCount: row.totalSectionsCount ?? null,
    evaluatedSectionsCount: row.evaluatedSectionsCount ?? null,
    failedSectionsCount: row.failedSectionsCount ?? null,
    skippedSectionsCount: row.skippedSectionsCount ?? null,
    ...(coverageBreakdown ? { coverageBreakdown } : {}),
    ...(outcomes ? { sectionOutcomes: outcomes.map(toSectionOutcomeDto) } : {}),
    errorCode: row.errorCode,
    errorCategory: row.errorCategory,
    errorMessage: row.errorMessage,
    isPublished: row.isPublished,
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function toReviewDecisionDto(row: ClaimReviewDecisionRow): ClaimReviewDecisionDto {
  return {
    id: row.id,
    previousStatus: row.previousStatus,
    newStatus: row.newStatus,
    decisionNote: row.decisionNote,
    reviewerIdentity: row.reviewerIdentity,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toClaimDto(record: ClaimDetailRecord): ClaimDto {
  return {
    id: record.claim.id,
    organizationId: record.claim.organizationId,
    documentId: record.claim.documentId,
    documentFilename: record.documentFilename,
    parseAttemptId: record.claim.parseAttemptId,
    extractionRunId: record.claim.extractionRunId,
    category: record.claim.category,
    claimStatement: record.claim.claimStatement,
    subject: record.claim.subject,
    predicate: record.claim.predicate,
    objectValue: record.claim.objectValue,
    conditions: record.claim.conditions,
    applicabilityScope: record.claim.applicabilityScope,
    effectiveDate: record.claim.effectiveDate,
    deadlineOrDuration: record.claim.deadlineOrDuration,
    sourceSection: record.claim.sourceSection,
    sourcePage: record.claim.sourcePage,
    amendmentDetails: record.claim.amendmentDetails,
    validationStatus: record.claim.validationStatus,
    validationIssues: record.claim.validationIssues,
    confidence: record.claim.confidence,
    reviewStatus: record.claim.reviewStatus,
    reviewedBy: record.claim.reviewedBy,
    reviewedAt: record.claim.reviewedAt ? record.claim.reviewedAt.toISOString() : null,
    isActive: record.claim.isActive,
    temporalStatus: record.claim.temporalStatus,
    validFrom: record.claim.validFrom ? record.claim.validFrom.toISOString() : null,
    validUntil: record.claim.validUntil ? record.claim.validUntil.toISOString() : null,
    observedAt: record.claim.observedAt.toISOString(),
    supersededAt: record.claim.supersededAt ? record.claim.supersededAt.toISOString() : null,
    supersededByClaimId: record.claim.supersededByClaimId,
    createdAt: record.claim.createdAt.toISOString(),
    updatedAt: record.claim.updatedAt.toISOString(),
    evidence: record.evidence.map((item) => ({
      id: item.evidence.id,
      claimId: item.evidence.claimId,
      documentId: item.evidence.documentId,
      sectionId: item.evidence.sectionId,
      sectionHeading: item.sectionHeading,
      sectionPath: item.sectionPath,
      verbatimQuote: item.evidence.verbatimQuote,
      quoteHash: item.evidence.quoteHash,
      matchType: item.evidence.matchType,
      charStart: item.evidence.charStart,
      charEnd: item.evidence.charEnd,
      pageNo: item.evidence.pageNo,
      anchor: item.evidence.anchor,
      createdAt: item.evidence.createdAt.toISOString(),
    })),
    decisions: record.decisions.map(toReviewDecisionDto),
  };
}

export function toAiUsageRecordDto(row: AiUsageRecordRow): AiUsageRecordDto {
  return {
    id: row.id,
    provider: row.provider,
    aiMode: row.aiMode,
    modelName: row.modelName,
    documentId: row.documentId,
    extractionRunId: row.extractionRunId,
    changeAnalysisId: row.changeAnalysisId,
    sectionBatchIndex: row.sectionBatchIndex,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    totalTokens: row.totalTokens,
    estimatedInputTokens: row.estimatedInputTokens,
    estimatedOutputTokens: row.estimatedOutputTokens,
    usageSource: row.usageSource,
    estimatedCostUsd: row.estimatedCostUsd,
    costBasis: row.costBasis,
    requestStatus: row.requestStatus,
    errorCategory: row.errorCategory,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface ExtractionServiceDependencies {
  repository: ExtractionRepository;
  extractQueue: ExtractQueue;
  aiMode: GeminiMode;
  modelName: string;
  maxInputTokens: number;
  maxOutputTokens: number;
  apiKeyConfigured: boolean;
}

export class ExtractionService {
  private readonly repository: ExtractionRepository;
  private readonly extractQueue: ExtractQueue;
  private readonly aiMode: GeminiMode;
  private readonly modelName: string;
  private readonly maxInputTokens: number;
  private readonly maxOutputTokens: number;
  private readonly apiKeyConfigured: boolean;

  constructor(deps: ExtractionServiceDependencies) {
    this.repository = deps.repository;
    this.extractQueue = deps.extractQueue;
    this.aiMode = deps.aiMode;
    this.modelName = deps.modelName;
    this.maxInputTokens = deps.maxInputTokens;
    this.maxOutputTokens = deps.maxOutputTokens;
    this.apiKeyConfigured = deps.apiKeyConfigured;
  }

  async triggerExtraction(
    documentId: string,
    options?: { force?: boolean; organizationId?: string },
  ): Promise<{ skipped: boolean; run: ExtractionRunDto }> {
    if (this.aiMode === "disabled") {
      throw new AppError(
        409,
        "GEMINI_DISABLED",
        "Gemini knowledge extraction is disabled (GEMINI_MODE=disabled)",
      );
    }

    const request = await this.repository.requestExtractionRun({
      documentId,
      aiMode: this.aiMode,
      modelName: this.modelName,
      force: options?.force ?? false,
    });

    if (!request) {
      throw new AppError(404, "DOCUMENT_NOT_FOUND", "Document not found");
    }

    if (request.alreadyUpToDate) {
      return {
        skipped: true,
        run: toExtractionRunDto(request.run),
      };
    }

    try {
      const jobId = await this.extractQueue.enqueue({
        documentId,
        ...(options?.organizationId ? { organizationId: options.organizationId } : {}),
        runId: request.run.id,
        jobGeneration: request.run.jobGeneration,
        aiMode: this.aiMode,
      });
      if (jobId) {
        await this.repository.recordBossJobId(request.run.id, jobId);
      }
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to dispatch knowledge extraction job";
      await this.repository.markRunEnqueueFailed({
        documentId,
        runId: request.run.id,
        jobGeneration: request.run.jobGeneration,
        errorCode: "QUEUE_DISPATCH_FAILED",
        errorCategory: "internal",
        errorMessage: message,
      });
    }

    const summary = await this.repository.getStatusAndUsage({ documentId });
    const refreshedRun = summary.runs.find((r) => r.id === request.run.id) ?? request.run;
    return {
      skipped: false,
      run: toExtractionRunDto(refreshedRun),
    };
  }

  async triggerAfterParse(documentId: string): Promise<void> {
    if (this.aiMode === "disabled") {
      return;
    }
    try {
      await this.triggerExtraction(documentId, { force: false });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Auto-extraction trigger skipped";
      console.warn(`[tessivra-api] Post-parse extraction trigger note: ${msg}`);
    }
  }

  async listClaims(filter?: {
    organizationId?: string;
    documentId?: string;
    reviewStatus?: ClaimReviewStatus;
    validationStatus?: ClaimValidationStatus;
    category?: ClaimCategory;
    includeHistorical?: boolean;
  }): Promise<ClaimDto[]> {
    const records = await this.repository.listClaims(filter);
    return records.map(toClaimDto);
  }

  async listRejectedCandidates(filter?: {
    organizationId?: string;
    documentId?: string;
    runId?: string;
  }): Promise<RejectedClaimCandidateDto[]> {
    if (!this.repository.listRejectedCandidates) {
      return [];
    }
    const rows = await this.repository.listRejectedCandidates(filter);
    return rows.map(toRejectedCandidateDto);
  }

  async getClaimById(claimId: string, organizationId?: string): Promise<ClaimDto> {
    const record = await this.repository.getClaimById(claimId, organizationId);
    if (!record || (organizationId && record.claim.organizationId !== organizationId)) {
      throw new AppError(404, "CLAIM_NOT_FOUND", "Claim not found");
    }
    return toClaimDto(record);
  }

  async getClaimEvidence(claimId: string, organizationId?: string): Promise<ClaimEvidenceDto[]> {
    const claim = await this.getClaimById(claimId, organizationId);
    return claim.evidence;
  }

  async reviewClaim(input: {
    claimId: string;
    organizationId?: string;
    decision: "approved" | "rejected";
    reviewerIdentity: string;
    decisionNote?: string;
  }): Promise<ClaimDto> {
    const reviewerIdentity = input.reviewerIdentity.trim();
    if (!reviewerIdentity) {
      throw new AppError(
        400,
        "REVIEWER_IDENTITY_REQUIRED",
        "Authenticated reviewer identity is required",
      );
    }
    const trimmedNote = input.decisionNote?.trim();
    const updated = await this.repository.decideClaimReview({
      claimId: input.claimId,
      ...(input.organizationId ? { organizationId: input.organizationId } : {}),
      newStatus: input.decision,
      reviewerIdentity,
      ...(trimmedNote ? { decisionNote: trimmedNote } : {}),
    });
    if (
      !updated ||
      (input.organizationId && updated.claim.organizationId !== input.organizationId)
    ) {
      throw new AppError(404, "CLAIM_NOT_FOUND", "Claim not found");
    }
    return toClaimDto(updated);
  }

  async getStatusAndUsage(filter?: {
    organizationId?: string;
    documentId?: string;
  }): Promise<ExtractionStatusAndUsageDto> {
    const summary = await this.repository.getStatusAndUsage(filter);

    let actualIn = 0;
    let actualOut = 0;
    let actualTotal = 0;
    let estIn = 0;
    let estOut = 0;
    let actualCost = 0;
    let estimatedOnlyCost = 0;
    let failedCount = 0;

    for (const rec of summary.usageRecords) {
      if (rec.inputTokens !== null) actualIn += rec.inputTokens;
      if (rec.outputTokens !== null) actualOut += rec.outputTokens;
      if (rec.totalTokens !== null) actualTotal += rec.totalTokens;
      if (rec.estimatedInputTokens !== null) estIn += rec.estimatedInputTokens;
      if (rec.estimatedOutputTokens !== null) estOut += rec.estimatedOutputTokens;

      if (rec.estimatedCostUsd !== null) {
        const parsedCost = Number(rec.estimatedCostUsd);
        if (Number.isFinite(parsedCost)) {
          if (rec.costBasis === "actual_tokens") {
            actualCost += parsedCost;
          } else if (rec.costBasis === "estimated_tokens") {
            estimatedOnlyCost += parsedCost;
          }
        }
      }

      if (rec.requestStatus !== "succeeded") {
        failedCount++;
      }
    }

    return {
      config: {
        mode: this.aiMode,
        modelName: this.modelName,
        maxInputTokens: this.maxInputTokens,
        maxOutputTokens: this.maxOutputTokens,
        // Never expose secret value; expose only boolean presence
        apiKeyConfigured: this.apiKeyConfigured,
      },
      totals: {
        actualProviderInputTokens: actualIn,
        actualProviderOutputTokens: actualOut,
        actualProviderTotalTokens: actualTotal,
        estimatedInputTokens: estIn,
        estimatedOutputTokens: estOut,
        estimatedCostUsd: (actualCost + estimatedOnlyCost).toFixed(6),
        actualCostUsd: actualCost.toFixed(6),
        estimatedOnlyCostUsd: estimatedOnlyCost.toFixed(6),
        requestCount: summary.usageRecords.length,
        failedRequestCount: failedCount,
      },
      runs: summary.runs.map((run) =>
        toExtractionRunDto(
          run,
          summary.sectionOutcomes.filter((o) => o.extractionRunId === run.id),
        ),
      ),
      usageRecords: summary.usageRecords.map(toAiUsageRecordDto),
    };
  }
}
