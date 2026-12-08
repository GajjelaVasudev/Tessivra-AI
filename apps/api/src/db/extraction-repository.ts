import crypto from "node:crypto";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import type {
  AiErrorCategory,
  SectionExtractionOutcomeDraft,
  UsageTelemetryDraft,
} from "../ai/gemini-extractor.js";
import type { GeminiMode } from "../config/env.js";
import type { DocumentClassificationResult } from "../extraction/document-classifier.js";
import type {
  RejectedClaimDiagnostic,
  VerifiedClaimInput,
} from "../extraction/evidence-validator.js";
import { deriveClaimTemporalFields } from "../knowledge/temporal.js";
import { AppError } from "../middleware/error-handler.js";
import type { AppDatabase } from "./client.js";
import {
  aiUsageRecords,
  claimEvidence,
  claimReviewDecisions,
  claims,
  documentSections,
  documents,
  extractionRuns,
  extractionSectionOutcomes,
  rejectedClaimCandidates,
  type AiUsageRecordRow,
  type ClaimCategory,
  type ClaimEvidenceRow,
  type ClaimReviewDecisionRow,
  type ClaimReviewStatus,
  type ClaimRow,
  type ClaimValidationStatus,
  type DocumentSectionRow,
  type ExtractionRunRow,
  type ExtractionSectionOutcomeRow,
  type RejectedClaimCandidateRow,
} from "./schema.js";

export interface RequestExtractionResult {
  alreadyUpToDate: boolean;
  run: ExtractionRunRow;
}

export type ClaimExtractionRunResult =
  | {
      claimed: true;
      documentId: string;
      filename: string;
      parseAttemptId: string;
      sections: DocumentSectionRow[];
    }
  | {
      claimed: false;
      reason: string;
    };

export interface EvidenceWithSectionMeta {
  evidence: ClaimEvidenceRow;
  sectionHeading: string | null;
  sectionPath: string[] | null;
}

export interface ClaimDetailRecord {
  claim: ClaimRow;
  documentFilename: string;
  evidence: EvidenceWithSectionMeta[];
  decisions: ClaimReviewDecisionRow[];
}

export interface ExtractionUsageSummary {
  runs: ExtractionRunRow[];
  usageRecords: AiUsageRecordRow[];
  sectionOutcomes: ExtractionSectionOutcomeRow[];
}

export interface ExtractionSectionCoverageCounts {
  totalSectionsCount: number;
  evaluatedSectionsCount: number;
  failedSectionsCount: number;
  skippedSectionsCount: number;
}

export interface ExtractionRepository {
  requestExtractionRun(input: {
    documentId: string;
    aiMode: GeminiMode;
    modelName: string;
    force: boolean;
  }): Promise<RequestExtractionResult | null>;
  recordBossJobId(runId: string, pgBossJobId: string): Promise<void>;
  markRunEnqueueFailed(input: {
    documentId: string;
    runId: string;
    jobGeneration: number;
    errorCode: string;
    errorCategory: AiErrorCategory;
    errorMessage: string;
  }): Promise<void>;
  claimExtractionRun(input: {
    documentId: string;
    runId: string;
    jobGeneration: number;
    pgBossJobId: string | null;
    expectedAiMode?: GeminiMode;
  }): Promise<ClaimExtractionRunResult>;
  completeExtractionSuccess(input: {
    documentId: string;
    runId: string;
    jobGeneration: number;
    classification?: DocumentClassificationResult;
    verifiedClaims: VerifiedClaimInput[];
    flaggedCount?: number;
    rejectedCount: number;
    rejectedCandidates?: RejectedClaimDiagnostic[];
    usageRecords: UsageTelemetryDraft[];
    sectionOutcomes?: SectionExtractionOutcomeDraft[];
    sectionCounts?: ExtractionSectionCoverageCounts;
  }): Promise<{ published: boolean }>;
  completeExtractionRetryWait(input: {
    documentId: string;
    runId: string;
    jobGeneration: number;
    errorCode: string;
    errorCategory: AiErrorCategory;
    errorMessage: string;
    usageRecords: UsageTelemetryDraft[];
  }): Promise<void>;
  completeExtractionFailure(input: {
    documentId: string;
    runId: string;
    jobGeneration: number;
    errorCode: string;
    errorCategory: AiErrorCategory;
    errorMessage: string;
    usageRecords: UsageTelemetryDraft[];
    sectionOutcomes?: SectionExtractionOutcomeDraft[];
    sectionCounts?: ExtractionSectionCoverageCounts;
  }): Promise<void>;
  listClaims(filter?: {
    organizationId?: string;
    documentId?: string;
    reviewStatus?: ClaimReviewStatus;
    validationStatus?: ClaimValidationStatus;
    category?: ClaimCategory;
    includeHistorical?: boolean;
  }): Promise<ClaimDetailRecord[]>;
  getClaimById(claimId: string, organizationId?: string): Promise<ClaimDetailRecord | null>;
  decideClaimReview(input: {
    claimId: string;
    organizationId?: string;
    newStatus: "approved" | "rejected";
    reviewerIdentity: string;
    decisionNote?: string;
  }): Promise<ClaimDetailRecord | null>;
  getStatusAndUsage(filter?: {
    organizationId?: string;
    documentId?: string;
  }): Promise<ExtractionUsageSummary>;
  listRejectedCandidates?(filter?: {
    organizationId?: string;
    documentId?: string;
    runId?: string;
  }): Promise<RejectedClaimCandidateRow[]>;
}

export function computeSectionsSignature(sections: Array<{ contentHash: string }>): string {
  const joined = sections.map((s) => s.contentHash).join(":");
  return crypto.createHash("sha256").update(joined).digest("hex");
}

export class DrizzleExtractionRepository implements ExtractionRepository {
  private readonly db: AppDatabase;

  constructor(db: AppDatabase) {
    this.db = db;
  }

  async requestExtractionRun(input: {
    documentId: string;
    aiMode: GeminiMode;
    modelName: string;
    force: boolean;
  }): Promise<RequestExtractionResult | null> {
    return this.db.transaction(async (tx) => {
      const docRows = await tx
        .select()
        .from(documents)
        .where(eq(documents.id, input.documentId))
        .for("update")
        .limit(1);

      const doc = docRows[0];
      if (!doc) {
        return null;
      }

      if (doc.status === "archived") {
        throw new AppError(409, "DOCUMENT_ARCHIVED", "Archived documents cannot be extracted");
      }

      if (!doc.activeParseAttemptId) {
        throw new AppError(
          409,
          "DOCUMENT_NOT_PARSED",
          "Document must be parsed by Docling before knowledge extraction can run",
        );
      }

      const sections = await tx
        .select({ contentHash: documentSections.contentHash })
        .from(documentSections)
        .where(
          and(
            eq(documentSections.documentId, doc.id),
            eq(documentSections.parseAttemptId, doc.activeParseAttemptId),
          ),
        )
        .orderBy(asc(documentSections.ordinal));

      if (sections.length === 0) {
        throw new AppError(
          409,
          "NO_SECTIONS_AVAILABLE",
          "No parsed document sections are available for extraction",
        );
      }

      const activeRuns = await tx
        .select()
        .from(extractionRuns)
        .where(
          and(
            eq(extractionRuns.documentId, doc.id),
            inArray(extractionRuns.executionStatus, ["queued", "processing"]),
          ),
        )
        .limit(1);

      if (activeRuns.length > 0) {
        throw new AppError(
          409,
          "EXTRACTION_ALREADY_IN_PROGRESS",
          "A knowledge extraction job is already queued or running for this document",
        );
      }

      const sectionsSignature = computeSectionsSignature(sections);

      if (!input.force && doc.activeExtractionRunId) {
        const publishedRuns = await tx
          .select()
          .from(extractionRuns)
          .where(eq(extractionRuns.id, doc.activeExtractionRunId))
          .limit(1);

        const published = publishedRuns[0];
        if (
          published &&
          published.executionStatus === "succeeded" &&
          published.parseAttemptId === doc.activeParseAttemptId &&
          published.sectionsSignature === sectionsSignature &&
          published.aiMode === input.aiMode &&
          published.modelName === input.modelName
        ) {
          return {
            alreadyUpToDate: true,
            run: published,
          };
        }
      }

      const nextGen = doc.extractionGeneration + 1;
      await tx
        .update(documents)
        .set({
          extractionGeneration: nextGen,
          updatedAt: new Date(),
        })
        .where(eq(documents.id, doc.id));

      const insertedRuns = await tx
        .insert(extractionRuns)
        .values({
          documentId: doc.id,
          parseAttemptId: doc.activeParseAttemptId,
          jobGeneration: nextGen,
          attemptNumber: 1,
          executionStatus: "queued",
          aiMode: input.aiMode,
          modelName: input.modelName,
          sectionsSignature,
          isPublished: false,
        })
        .returning();

      const run = insertedRuns[0];
      if (!run) {
        throw new Error("Failed to insert extraction run record");
      }

      return {
        alreadyUpToDate: false,
        run,
      };
    });
  }

  async recordBossJobId(runId: string, pgBossJobId: string): Promise<void> {
    await this.db.update(extractionRuns).set({ pgBossJobId }).where(eq(extractionRuns.id, runId));
  }

  async markRunEnqueueFailed(input: {
    documentId: string;
    runId: string;
    jobGeneration: number;
    errorCode: string;
    errorCategory: AiErrorCategory;
    errorMessage: string;
  }): Promise<void> {
    await this.completeExtractionFailure({
      ...input,
      usageRecords: [],
    });
  }

  async claimExtractionRun(input: {
    documentId: string;
    runId: string;
    jobGeneration: number;
    pgBossJobId: string | null;
    expectedAiMode?: GeminiMode;
  }): Promise<ClaimExtractionRunResult> {
    return this.db.transaction(async (tx) => {
      const docRows = await tx
        .select()
        .from(documents)
        .where(eq(documents.id, input.documentId))
        .for("update")
        .limit(1);

      const doc = docRows[0];
      if (!doc || doc.status === "archived") {
        return { claimed: false, reason: "missing_or_archived" };
      }

      const runRows = await tx
        .select()
        .from(extractionRuns)
        .where(
          and(eq(extractionRuns.id, input.runId), eq(extractionRuns.documentId, input.documentId)),
        )
        .for("update")
        .limit(1);

      const run = runRows[0];
      if (!run) {
        return { claimed: false, reason: "run_not_found" };
      }

      if (input.expectedAiMode && run.aiMode !== input.expectedAiMode) {
        // Strict fencing: never allow a mock worker to hijack or mutate a live run (or vice versa)
        return { claimed: false, reason: "ai_mode_mismatch" };
      }

      if (
        doc.extractionGeneration !== input.jobGeneration ||
        doc.activeParseAttemptId !== run.parseAttemptId
      ) {
        if (run.executionStatus === "queued" || run.executionStatus === "processing") {
          await tx
            .update(extractionRuns)
            .set({
              executionStatus: "superseded",
              completedAt: new Date(),
            })
            .where(eq(extractionRuns.id, run.id));
        }
        return { claimed: false, reason: "stale_generation_or_parse" };
      }

      if (
        run.executionStatus === "succeeded" ||
        run.executionStatus === "superseded" ||
        run.executionStatus === "failed"
      ) {
        return { claimed: false, reason: `terminal_${run.executionStatus}` };
      }

      const sections = await tx
        .select()
        .from(documentSections)
        .where(
          and(
            eq(documentSections.documentId, doc.id),
            eq(documentSections.parseAttemptId, run.parseAttemptId),
          ),
        )
        .orderBy(asc(documentSections.ordinal));

      const nextAttemptNumber = run.startedAt !== null ? run.attemptNumber + 1 : run.attemptNumber;
      const now = new Date();

      await tx
        .update(extractionRuns)
        .set({
          attemptNumber: nextAttemptNumber,
          pgBossJobId: input.pgBossJobId ?? run.pgBossJobId,
          executionStatus: "processing",
          startedAt: run.startedAt ?? now,
          errorCode: null,
          errorCategory: null,
          errorMessage: null,
        })
        .where(eq(extractionRuns.id, run.id));

      return {
        claimed: true,
        documentId: doc.id,
        filename: doc.filename,
        parseAttemptId: run.parseAttemptId,
        sections,
      };
    });
  }

  async completeExtractionSuccess(input: {
    documentId: string;
    runId: string;
    jobGeneration: number;
    classification?: DocumentClassificationResult;
    verifiedClaims: VerifiedClaimInput[];
    flaggedCount?: number;
    rejectedCount: number;
    rejectedCandidates?: RejectedClaimDiagnostic[];
    usageRecords: UsageTelemetryDraft[];
    sectionOutcomes?: SectionExtractionOutcomeDraft[];
    sectionCounts?: ExtractionSectionCoverageCounts;
  }): Promise<{ published: boolean }> {
    return this.db.transaction(async (tx) => {
      const docRows = await tx
        .select()
        .from(documents)
        .where(eq(documents.id, input.documentId))
        .for("update")
        .limit(1);

      const doc = docRows[0];
      if (!doc || doc.status === "archived") {
        return { published: false };
      }

      const runRows = await tx
        .select()
        .from(extractionRuns)
        .where(
          and(eq(extractionRuns.id, input.runId), eq(extractionRuns.documentId, input.documentId)),
        )
        .for("update")
        .limit(1);

      const run = runRows[0];
      if (!run) {
        return { published: false };
      }

      if (
        doc.extractionGeneration !== input.jobGeneration ||
        doc.activeParseAttemptId !== run.parseAttemptId ||
        run.executionStatus !== "processing"
      ) {
        if (run.executionStatus === "queued" || run.executionStatus === "processing") {
          await tx
            .update(extractionRuns)
            .set({
              executionStatus: "superseded",
              completedAt: new Date(),
            })
            .where(eq(extractionRuns.id, run.id));
        }
        return { published: false };
      }

      if (input.usageRecords.length > 0) {
        await tx.insert(aiUsageRecords).values(
          input.usageRecords.map((rec) => ({
            provider: rec.provider,
            aiMode: rec.aiMode,
            modelName: rec.modelName,
            documentId: input.documentId,
            extractionRunId: run.id,
            sectionBatchIndex: rec.sectionBatchIndex,
            inputTokens: rec.inputTokens,
            outputTokens: rec.outputTokens,
            totalTokens: rec.totalTokens,
            estimatedInputTokens: rec.estimatedInputTokens,
            estimatedOutputTokens: rec.estimatedOutputTokens,
            usageSource: rec.usageSource,
            estimatedCostUsd: rec.estimatedCostUsd,
            costBasis: rec.costBasis,
            requestStatus: rec.requestStatus,
            errorCategory: rec.errorCategory,
            errorMessage: rec.errorMessage,
          })),
        );
      }

      // Preserve historical claims & human review audit trail; mark prior active claims inactive
      await tx
        .update(claims)
        .set({ isActive: false, updatedAt: new Date() })
        .where(
          and(
            eq(claims.documentId, input.documentId),
            eq(claims.isActive, true),
            ne(claims.extractionRunId, run.id),
          ),
        );

      await tx
        .update(extractionRuns)
        .set({ isPublished: false })
        .where(
          and(
            eq(extractionRuns.documentId, input.documentId),
            eq(extractionRuns.isPublished, true),
            ne(extractionRuns.id, run.id),
          ),
        );

      const now = new Date();

      for (const item of input.verifiedClaims) {
        const temporal = deriveClaimTemporalFields({
          effectiveDate: item.effectiveDate,
          now,
        });
        const insertedClaims = await tx
          .insert(claims)
          .values({
            documentId: input.documentId,
            organizationId: doc.organizationId,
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
            // Never automatically approve AI-generated claims
            reviewStatus: "proposed",
            isActive: true,
            validFrom: temporal.validFrom,
            validUntil: temporal.validUntil,
            observedAt: now,
            supersededAt: temporal.supersededAt,
            temporalStatus: temporal.temporalStatus,
          })
          .onConflictDoNothing({
            target: [claims.extractionRunId, claims.claimFingerprint],
          })
          .returning({ id: claims.id });

        let claimId = insertedClaims[0]?.id;
        if (!claimId) {
          const existingRows = await tx
            .select({ id: claims.id })
            .from(claims)
            .where(
              and(
                eq(claims.extractionRunId, run.id),
                eq(claims.claimFingerprint, item.claimFingerprint),
              ),
            )
            .limit(1);
          claimId = existingRows[0]?.id;
        }

        if (claimId && item.evidence.length > 0) {
          await tx
            .insert(claimEvidence)
            .values(
              item.evidence.map((ev) => ({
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
              })),
            )
            .onConflictDoNothing({
              target: [claimEvidence.claimId, claimEvidence.sectionId, claimEvidence.quoteHash],
            });
        }
      }

      const completedNow = new Date();

      if (input.sectionOutcomes && input.sectionOutcomes.length > 0) {
        await tx
          .insert(extractionSectionOutcomes)
          .values(
            input.sectionOutcomes.map((item) => ({
              documentId: input.documentId,
              extractionRunId: run.id,
              sectionId: item.sectionId,
              chunkIndex: item.chunkIndex,
              chunkCount: item.chunkCount,
              sectionHeading: item.sectionHeading,
              pageStart: item.pageStart,
              pageEnd: item.pageEnd,
              outcome: item.outcome,
              aiMode: item.aiMode,
              modelName: item.modelName,
              claimCount: item.claimCount,
              inputTokens: item.inputTokens,
              outputTokens: item.outputTokens,
              totalTokens: item.totalTokens,
              failureReason: item.failureReason,
            })),
          )
          .onConflictDoNothing({
            target: [
              extractionSectionOutcomes.extractionRunId,
              extractionSectionOutcomes.sectionId,
              extractionSectionOutcomes.chunkIndex,
            ],
          });
      }

      if (input.rejectedCandidates && input.rejectedCandidates.length > 0) {
        await tx.insert(rejectedClaimCandidates).values(
          input.rejectedCandidates.map((rej) => ({
            documentId: input.documentId,
            extractionRunId: run.id,
            sectionId: rej.sectionId,
            chunkIndex: rej.chunkIndex,
            category: rej.category,
            claimStatement: rej.claimStatement,
            subject: rej.subject,
            predicate: rej.predicate,
            objectValue: rej.objectValue,
            candidatePayload: rej.candidatePayload,
            rejectionStage: rej.rejectionStage,
            rejectionReason: rej.rejectionReason,
            validationIssues: rej.validationIssues,
            evidenceVerificationResult: rej.evidenceVerificationResult,
            aiMode: run.aiMode,
            modelName: run.modelName,
          })),
        );
      }

      await tx
        .update(extractionRuns)
        .set({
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
          totalSectionsCount: input.sectionCounts?.totalSectionsCount ?? null,
          evaluatedSectionsCount: input.sectionCounts?.evaluatedSectionsCount ?? null,
          failedSectionsCount: input.sectionCounts?.failedSectionsCount ?? null,
          skippedSectionsCount: input.sectionCounts?.skippedSectionsCount ?? null,
          errorCode: null,
          errorCategory: null,
          errorMessage: null,
          completedAt: completedNow,
        })
        .where(eq(extractionRuns.id, run.id));

      await tx
        .update(documents)
        .set({
          activeExtractionRunId: run.id,
          updatedAt: completedNow,
        })
        .where(eq(documents.id, doc.id));

      return { published: true };
    });
  }

  async completeExtractionRetryWait(input: {
    documentId: string;
    runId: string;
    jobGeneration: number;
    errorCode: string;
    errorCategory: AiErrorCategory;
    errorMessage: string;
    usageRecords: UsageTelemetryDraft[];
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const docRows = await tx
        .select()
        .from(documents)
        .where(eq(documents.id, input.documentId))
        .for("update")
        .limit(1);

      const doc = docRows[0];
      if (!doc || doc.extractionGeneration !== input.jobGeneration) {
        return;
      }

      if (input.usageRecords.length > 0) {
        await tx.insert(aiUsageRecords).values(
          input.usageRecords.map((rec) => ({
            provider: rec.provider,
            aiMode: rec.aiMode,
            modelName: rec.modelName,
            documentId: input.documentId,
            extractionRunId: input.runId,
            sectionBatchIndex: rec.sectionBatchIndex,
            inputTokens: rec.inputTokens,
            outputTokens: rec.outputTokens,
            totalTokens: rec.totalTokens,
            estimatedInputTokens: rec.estimatedInputTokens,
            estimatedOutputTokens: rec.estimatedOutputTokens,
            usageSource: rec.usageSource,
            estimatedCostUsd: rec.estimatedCostUsd,
            costBasis: rec.costBasis,
            requestStatus: rec.requestStatus,
            errorCategory: rec.errorCategory,
            errorMessage: rec.errorMessage,
          })),
        );
      }

      await tx
        .update(extractionRuns)
        .set({
          executionStatus: "queued",
          errorCode: input.errorCode,
          errorCategory: input.errorCategory,
          errorMessage: input.errorMessage,
        })
        .where(
          and(
            eq(extractionRuns.id, input.runId),
            eq(extractionRuns.documentId, input.documentId),
            inArray(extractionRuns.executionStatus, ["queued", "processing"]),
          ),
        );
    });
  }

  async completeExtractionFailure(input: {
    documentId: string;
    runId: string;
    jobGeneration: number;
    errorCode: string;
    errorCategory: AiErrorCategory;
    errorMessage: string;
    usageRecords: UsageTelemetryDraft[];
    sectionOutcomes?: SectionExtractionOutcomeDraft[];
    sectionCounts?: ExtractionSectionCoverageCounts;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const docRows = await tx
        .select()
        .from(documents)
        .where(eq(documents.id, input.documentId))
        .for("update")
        .limit(1);

      const doc = docRows[0];
      if (!doc || doc.extractionGeneration !== input.jobGeneration) {
        return;
      }

      if (input.usageRecords.length > 0) {
        await tx.insert(aiUsageRecords).values(
          input.usageRecords.map((rec) => ({
            provider: rec.provider,
            aiMode: rec.aiMode,
            modelName: rec.modelName,
            documentId: input.documentId,
            extractionRunId: input.runId,
            sectionBatchIndex: rec.sectionBatchIndex,
            inputTokens: rec.inputTokens,
            outputTokens: rec.outputTokens,
            totalTokens: rec.totalTokens,
            estimatedInputTokens: rec.estimatedInputTokens,
            estimatedOutputTokens: rec.estimatedOutputTokens,
            usageSource: rec.usageSource,
            estimatedCostUsd: rec.estimatedCostUsd,
            costBasis: rec.costBasis,
            requestStatus: rec.requestStatus,
            errorCategory: rec.errorCategory,
            errorMessage: rec.errorMessage,
          })),
        );
      }

      if (input.sectionOutcomes && input.sectionOutcomes.length > 0) {
        await tx
          .insert(extractionSectionOutcomes)
          .values(
            input.sectionOutcomes.map((item) => ({
              documentId: input.documentId,
              extractionRunId: input.runId,
              sectionId: item.sectionId,
              chunkIndex: item.chunkIndex,
              chunkCount: item.chunkCount,
              sectionHeading: item.sectionHeading,
              pageStart: item.pageStart,
              pageEnd: item.pageEnd,
              outcome: item.outcome,
              aiMode: item.aiMode,
              modelName: item.modelName,
              claimCount: item.claimCount,
              inputTokens: item.inputTokens,
              outputTokens: item.outputTokens,
              totalTokens: item.totalTokens,
              failureReason: item.failureReason,
            })),
          )
          .onConflictDoNothing({
            target: [
              extractionSectionOutcomes.extractionRunId,
              extractionSectionOutcomes.sectionId,
              extractionSectionOutcomes.chunkIndex,
            ],
          });
      }

      await tx
        .update(extractionRuns)
        .set({
          executionStatus: "failed",
          isPublished: false,
          totalSectionsCount: input.sectionCounts?.totalSectionsCount ?? null,
          evaluatedSectionsCount: input.sectionCounts?.evaluatedSectionsCount ?? null,
          failedSectionsCount: input.sectionCounts?.failedSectionsCount ?? null,
          skippedSectionsCount: input.sectionCounts?.skippedSectionsCount ?? null,
          errorCode: input.errorCode,
          errorCategory: input.errorCategory,
          errorMessage: input.errorMessage,
          completedAt: new Date(),
        })
        .where(
          and(
            eq(extractionRuns.id, input.runId),
            eq(extractionRuns.documentId, input.documentId),
            inArray(extractionRuns.executionStatus, ["queued", "processing"]),
          ),
        );
    });
  }

  async listClaims(filter?: {
    organizationId?: string;
    documentId?: string;
    reviewStatus?: ClaimReviewStatus;
    validationStatus?: ClaimValidationStatus;
    category?: ClaimCategory;
    includeHistorical?: boolean;
  }): Promise<ClaimDetailRecord[]> {
    const conditions = [];
    if (filter?.organizationId) {
      conditions.push(eq(claims.organizationId, filter.organizationId));
    }
    if (filter?.documentId) {
      conditions.push(eq(claims.documentId, filter.documentId));
    }
    if (filter?.reviewStatus) {
      conditions.push(eq(claims.reviewStatus, filter.reviewStatus));
    }
    if (filter?.validationStatus) {
      conditions.push(eq(claims.validationStatus, filter.validationStatus));
    }
    if (filter?.category) {
      conditions.push(eq(claims.category, filter.category));
    }
    if (!filter?.includeHistorical) {
      conditions.push(eq(claims.isActive, true));
    }

    const claimRows =
      conditions.length > 0
        ? await this.db
            .select()
            .from(claims)
            .where(and(...conditions))
            .orderBy(desc(claims.createdAt))
        : await this.db.select().from(claims).orderBy(desc(claims.createdAt));

    return this.hydrateClaimDetails(claimRows);
  }

  async getClaimById(claimId: string, organizationId?: string): Promise<ClaimDetailRecord | null> {
    const conditions = [eq(claims.id, claimId)];
    if (organizationId) {
      conditions.push(eq(claims.organizationId, organizationId));
    }
    const rows = await this.db
      .select()
      .from(claims)
      .where(and(...conditions))
      .limit(1);
    const claim = rows[0];
    if (!claim) {
      return null;
    }
    const hydrated = await this.hydrateClaimDetails([claim]);
    return hydrated[0] ?? null;
  }

  async decideClaimReview(input: {
    claimId: string;
    organizationId?: string;
    newStatus: "approved" | "rejected";
    reviewerIdentity: string;
    decisionNote?: string;
  }): Promise<ClaimDetailRecord | null> {
    const updatedClaim = await this.db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(claims)
        .where(
          input.organizationId
            ? and(eq(claims.id, input.claimId), eq(claims.organizationId, input.organizationId))
            : eq(claims.id, input.claimId),
        )
        .for("update")
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        return null;
      }

      const now = new Date();
      const updatedRows = await tx
        .update(claims)
        .set({
          reviewStatus: input.newStatus,
          reviewedBy: input.reviewerIdentity,
          reviewedAt: now,
          updatedAt: now,
        })
        .where(eq(claims.id, existing.id))
        .returning();

      await tx.insert(claimReviewDecisions).values({
        documentId: existing.documentId,
        claimId: existing.id,
        previousStatus: existing.reviewStatus,
        newStatus: input.newStatus,
        decisionNote: input.decisionNote ?? null,
        reviewerIdentity: input.reviewerIdentity,
      });

      return updatedRows[0] ?? existing;
    });

    if (!updatedClaim) {
      return null;
    }
    const hydrated = await this.hydrateClaimDetails([updatedClaim]);
    return hydrated[0] ?? null;
  }

  async getStatusAndUsage(filter?: {
    organizationId?: string;
    documentId?: string;
  }): Promise<ExtractionUsageSummary> {
    const scopedDocIds = filter?.organizationId
      ? (
          await this.db
            .select({ id: documents.id })
            .from(documents)
            .where(eq(documents.organizationId, filter.organizationId))
        ).map((d) => d.id)
      : null;

    if (scopedDocIds !== null && scopedDocIds.length === 0) {
      return { runs: [], usageRecords: [], sectionOutcomes: [] };
    }
    if (scopedDocIds !== null && filter?.documentId && !scopedDocIds.includes(filter.documentId)) {
      return { runs: [], usageRecords: [], sectionOutcomes: [] };
    }

    const runConditions = [];
    if (filter?.documentId) {
      runConditions.push(eq(extractionRuns.documentId, filter.documentId));
    } else if (scopedDocIds !== null) {
      runConditions.push(inArray(extractionRuns.documentId, scopedDocIds));
    }

    const runsQuery = this.db.select().from(extractionRuns);
    const runs =
      runConditions.length > 0
        ? await runsQuery
            .where(and(...runConditions))
            .orderBy(desc(extractionRuns.createdAt))
            .limit(50)
        : await runsQuery.orderBy(desc(extractionRuns.createdAt)).limit(50);

    const usageConditions = [];
    if (filter?.documentId) {
      usageConditions.push(eq(aiUsageRecords.documentId, filter.documentId));
    } else if (scopedDocIds !== null) {
      usageConditions.push(inArray(aiUsageRecords.documentId, scopedDocIds));
    }

    const usageQuery = this.db.select().from(aiUsageRecords);
    const usageRecords =
      usageConditions.length > 0
        ? await usageQuery
            .where(and(...usageConditions))
            .orderBy(desc(aiUsageRecords.createdAt))
            .limit(100)
        : await usageQuery.orderBy(desc(aiUsageRecords.createdAt)).limit(100);

    const runIds = runs.map((r) => r.id);
    const sectionOutcomes =
      runIds.length > 0
        ? await this.db
            .select()
            .from(extractionSectionOutcomes)
            .where(inArray(extractionSectionOutcomes.extractionRunId, runIds))
            .orderBy(
              asc(extractionSectionOutcomes.createdAt),
              asc(extractionSectionOutcomes.chunkIndex),
            )
        : [];

    return { runs, usageRecords, sectionOutcomes };
  }

  async listRejectedCandidates(filter?: {
    organizationId?: string;
    documentId?: string;
    runId?: string;
  }): Promise<RejectedClaimCandidateRow[]> {
    const conditions = [];
    if (filter?.organizationId) {
      const orgDocRows = await this.db
        .select({ id: documents.id })
        .from(documents)
        .where(eq(documents.organizationId, filter.organizationId));
      const orgDocIds = orgDocRows.map((d) => d.id);
      if (orgDocIds.length === 0) {
        return [];
      }
      conditions.push(inArray(rejectedClaimCandidates.documentId, orgDocIds));
    }
    if (filter?.documentId) {
      conditions.push(eq(rejectedClaimCandidates.documentId, filter.documentId));
    }
    if (filter?.runId) {
      conditions.push(eq(rejectedClaimCandidates.extractionRunId, filter.runId));
    }
    const query = this.db.select().from(rejectedClaimCandidates);
    return conditions.length > 0
      ? query
          .where(and(...conditions))
          .orderBy(desc(rejectedClaimCandidates.createdAt))
          .limit(250)
      : query.orderBy(desc(rejectedClaimCandidates.createdAt)).limit(250);
  }

  private async hydrateClaimDetails(claimRows: ClaimRow[]): Promise<ClaimDetailRecord[]> {
    if (claimRows.length === 0) {
      return [];
    }

    const claimIds = claimRows.map((c) => c.id);
    const docIds = [...new Set(claimRows.map((c) => c.documentId))];

    const [docRows, evRows, decisionRows] = await Promise.all([
      this.db
        .select({ id: documents.id, filename: documents.filename })
        .from(documents)
        .where(inArray(documents.id, docIds)),
      this.db
        .select()
        .from(claimEvidence)
        .where(inArray(claimEvidence.claimId, claimIds))
        .orderBy(asc(claimEvidence.createdAt)),
      this.db
        .select()
        .from(claimReviewDecisions)
        .where(inArray(claimReviewDecisions.claimId, claimIds))
        .orderBy(desc(claimReviewDecisions.createdAt)),
    ]);

    const sectionIds = [...new Set(evRows.map((e) => e.sectionId))];
    const sectionRows =
      sectionIds.length > 0
        ? await this.db
            .select({
              id: documentSections.id,
              heading: documentSections.heading,
              sectionPath: documentSections.sectionPath,
            })
            .from(documentSections)
            .where(inArray(documentSections.id, sectionIds))
        : [];

    const filenameByDoc = new Map(docRows.map((d) => [d.id, d.filename]));
    const sectionById = new Map(sectionRows.map((s) => [s.id, s]));

    const evidenceByClaim = new Map<string, EvidenceWithSectionMeta[]>();
    for (const ev of evRows) {
      const sec = sectionById.get(ev.sectionId);
      const list = evidenceByClaim.get(ev.claimId) ?? [];
      list.push({
        evidence: ev,
        sectionHeading: sec?.heading ?? null,
        sectionPath: sec?.sectionPath ?? null,
      });
      evidenceByClaim.set(ev.claimId, list);
    }

    const decisionsByClaim = new Map<string, ClaimReviewDecisionRow[]>();
    for (const dec of decisionRows) {
      const list = decisionsByClaim.get(dec.claimId) ?? [];
      list.push(dec);
      decisionsByClaim.set(dec.claimId, list);
    }

    return claimRows.map((claim) => ({
      claim,
      documentFilename: filenameByDoc.get(claim.documentId) ?? "Unknown Document",
      evidence: evidenceByClaim.get(claim.id) ?? [],
      decisions: decisionsByClaim.get(claim.id) ?? [],
    }));
  }
}
