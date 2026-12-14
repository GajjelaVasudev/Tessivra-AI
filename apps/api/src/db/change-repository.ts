import crypto from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, ne, notInArray } from "drizzle-orm";
import type { AiErrorCategory, UsageTelemetryDraft } from "../ai/gemini-extractor.js";
import type { GeminiMode } from "../config/env.js";
import type { DetectedClaimChange } from "../impact/change-detector.js";
import type {
  CandidateDocumentClaims,
  DetectedImpactFinding,
  DocumentSourceProvenance,
  ImpactKnowledgeGraphContext,
} from "../impact/impact-analyzer.js";
import { AppError } from "../middleware/error-handler.js";
import type { AppDatabase } from "./client.js";
import { type ClaimDetailRecord, DrizzleExtractionRepository } from "./extraction-repository.js";
import {
  aiUsageRecords,
  changeAnalyses,
  claimChanges,
  claims,
  documents,
  externalResourceMappings,
  impactFindings,
  impactReviewDecisions,
  integrationConnections,
  knowledgeEntities,
  knowledgeRelationships,
  type ChangeAnalysisRow,
  type ClaimChangeRow,
  type ClaimReviewStatus,
  type DocumentRow,
  type ImpactCategory,
  type ImpactClassification,
  type ImpactFindingRow,
  type ImpactRelationshipType,
  type ImpactReviewDecisionRow,
  type ImpactSeverityLevel,
} from "./schema.js";

export interface ImpactFindingsFilter {
  organizationId?: string;
  documentId?: string;
  impactCategory?: ImpactCategory;
  classification?: ImpactClassification;
  relationshipType?: ImpactRelationshipType;
  severity?: ImpactSeverityLevel;
  reviewStatus?: ClaimReviewStatus;
}

export interface RequestComparisonResult {
  alreadyUpToDate: boolean;
  analysis: ChangeAnalysisRow;
}

export type ClaimAnalysisRunResult =
  | {
      claimed: true;
      analysis: ChangeAnalysisRow;
      previousDocument: DocumentRow;
      newDocument: DocumentRow;
      previousSource?: DocumentSourceProvenance;
      newSource?: DocumentSourceProvenance;
      previousClaims: ClaimDetailRecord[];
      newClaims: ClaimDetailRecord[];
      candidateDocuments: CandidateDocumentClaims[];
      knowledgeGraph?: ImpactKnowledgeGraphContext;
    }
  | {
      claimed: false;
      reason: string;
    };

export interface ImpactFindingDetailRecord {
  finding: ImpactFindingRow;
  affectedDocumentFilename: string;
  affectedClaimStatement: string | null;
  affectedSource?: DocumentSourceProvenance;
  decisions: ImpactReviewDecisionRow[];
}

export interface ChangeAnalysisDetailRecord {
  analysis: ChangeAnalysisRow;
  previousDocumentFilename: string;
  newDocumentFilename: string;
  previousVersionNumber: number;
  newVersionNumber: number;
  previousSource?: DocumentSourceProvenance;
  newSource?: DocumentSourceProvenance;
  changes: ClaimChangeRow[];
  findings: ImpactFindingDetailRecord[];
}

export interface ChangeAnalysisRepository {
  requestComparison(input: {
    previousDocumentId: string;
    newDocumentId: string;
    aiMode: GeminiMode;
    modelName: string;
    force: boolean;
  }): Promise<RequestComparisonResult>;
  recordBossJobId(analysisId: string, pgBossJobId: string): Promise<void>;
  markAnalysisEnqueueFailed(input: {
    analysisId: string;
    analysisGeneration: number;
    errorCode: string;
    errorCategory: AiErrorCategory;
    errorMessage: string;
  }): Promise<void>;
  claimAnalysisRun(input: {
    analysisId: string;
    analysisGeneration: number;
    pgBossJobId: string | null;
  }): Promise<ClaimAnalysisRunResult>;
  completeAnalysisSuccess(input: {
    analysisId: string;
    analysisGeneration: number;
    changes: DetectedClaimChange[];
    unchangedCount?: number;
    contradictionsCount?: number;
    supersessionsCount?: number;
    findings: DetectedImpactFinding[];
    usageRecords: UsageTelemetryDraft[];
  }): Promise<{ published: boolean }>;
  completeAnalysisRetryWait(input: {
    analysisId: string;
    analysisGeneration: number;
    errorCode: string;
    errorCategory: AiErrorCategory;
    errorMessage: string;
    usageRecords: UsageTelemetryDraft[];
  }): Promise<void>;
  completeAnalysisFailure(input: {
    analysisId: string;
    analysisGeneration: number;
    errorCode: string;
    errorCategory: AiErrorCategory;
    errorMessage: string;
    usageRecords: UsageTelemetryDraft[];
  }): Promise<void>;
  listAnalyses(filter?: {
    logicalDocumentId?: string;
    organizationId?: string;
  }): Promise<ChangeAnalysisDetailRecord[]>;
  getAnalysisById(
    analysisId: string,
    organizationId?: string,
  ): Promise<ChangeAnalysisDetailRecord | null>;
  listFindings(
    analysisId: string,
    filter?: ImpactFindingsFilter,
  ): Promise<ImpactFindingDetailRecord[]>;
  listAllFindings?(
    filter?: ImpactFindingsFilter & { analysisId?: string; limit?: number; offset?: number },
  ): Promise<{ items: ImpactFindingDetailRecord[]; total: number }>;
  decideFindingReview(input: {
    findingId: string;
    newStatus: "approved" | "rejected";
    reviewerIdentity: string;
    decisionNote?: string;
    idempotencyKey?: string;
    expectedVersion?: number;
    organizationId?: string;
  }): Promise<ImpactFindingDetailRecord | null>;
  getFindingDecisions(
    findingId: string,
    organizationId?: string,
  ): Promise<ImpactReviewDecisionRow[] | null>;
}

export class DrizzleChangeAnalysisRepository implements ChangeAnalysisRepository {
  private readonly db: AppDatabase;
  private readonly extractionRepo: DrizzleExtractionRepository;

  constructor(db: AppDatabase) {
    this.db = db;
    this.extractionRepo = new DrizzleExtractionRepository(db);
  }

  async requestComparison(input: {
    previousDocumentId: string;
    newDocumentId: string;
    aiMode: GeminiMode;
    modelName: string;
    force: boolean;
  }): Promise<RequestComparisonResult> {
    if (input.previousDocumentId === input.newDocumentId) {
      throw new AppError(
        400,
        "SAME_DOCUMENT_COMPARISON",
        "Previous and updated document versions must be distinct documents",
      );
    }

    return this.db.transaction(async (tx) => {
      const sortedIds = [input.previousDocumentId, input.newDocumentId].sort();
      const lockedDocs = await tx
        .select()
        .from(documents)
        .where(inArray(documents.id, sortedIds))
        .for("update");

      const docMap = new Map(lockedDocs.map((d) => [d.id, d]));
      const prevDoc = docMap.get(input.previousDocumentId);
      const newDoc = docMap.get(input.newDocumentId);

      if (!prevDoc) {
        throw new AppError(404, "PREVIOUS_DOCUMENT_NOT_FOUND", "Previous document not found");
      }
      if (!newDoc) {
        throw new AppError(404, "NEW_DOCUMENT_NOT_FOUND", "New document version not found");
      }
      if (prevDoc.organizationId !== newDoc.organizationId) {
        throw new AppError(
          409,
          "CROSS_ORG_COMPARISON_FORBIDDEN",
          "Documents must belong to the same organization before comparison",
        );
      }
      if (prevDoc.status === "archived" || newDoc.status === "archived") {
        throw new AppError(409, "DOCUMENT_ARCHIVED", "Archived documents cannot be compared");
      }
      if (!prevDoc.activeExtractionRunId || !newDoc.activeExtractionRunId) {
        throw new AppError(
          409,
          "EXTRACTION_REQUIRED",
          "Both document versions must finish claim extraction before comparison can run",
        );
      }

      const activeExisting = await tx
        .select()
        .from(changeAnalyses)
        .where(
          and(
            eq(changeAnalyses.previousDocumentId, prevDoc.id),
            eq(changeAnalyses.newDocumentId, newDoc.id),
            inArray(changeAnalyses.executionStatus, ["queued", "processing"]),
          ),
        )
        .limit(1);

      if (activeExisting.length > 0) {
        throw new AppError(
          409,
          "ANALYSIS_ALREADY_IN_PROGRESS",
          "A policy change analysis for these document versions is already queued or running",
        );
      }

      const comparisonSignature = crypto
        .createHash("sha256")
        .update(`${prevDoc.activeExtractionRunId}:${newDoc.activeExtractionRunId}`)
        .digest("hex");

      const previousAnalyses = await tx
        .select()
        .from(changeAnalyses)
        .where(
          and(
            eq(changeAnalyses.previousDocumentId, prevDoc.id),
            eq(changeAnalyses.newDocumentId, newDoc.id),
          ),
        )
        .orderBy(desc(changeAnalyses.analysisGeneration))
        .limit(1);

      const latest = previousAnalyses[0];
      if (
        !input.force &&
        latest &&
        latest.executionStatus === "succeeded" &&
        latest.comparisonSignature === comparisonSignature &&
        latest.aiMode === input.aiMode
      ) {
        return { alreadyUpToDate: true, analysis: latest };
      }

      const nextGen = (latest?.analysisGeneration ?? 0) + 1;
      const logicalDocumentId =
        prevDoc.logicalDocumentId && prevDoc.logicalDocumentId === newDoc.logicalDocumentId
          ? prevDoc.logicalDocumentId
          : (newDoc.logicalDocumentId ?? prevDoc.logicalDocumentId ?? null);

      const inserted = await tx
        .insert(changeAnalyses)
        .values({
          organizationId: newDoc.organizationId,
          logicalDocumentId,
          previousDocumentId: prevDoc.id,
          newDocumentId: newDoc.id,
          previousExtractionRunId: prevDoc.activeExtractionRunId,
          newExtractionRunId: newDoc.activeExtractionRunId,
          analysisGeneration: nextGen,
          executionStatus: "queued",
          aiMode: input.aiMode,
          modelName: input.modelName,
          comparisonSignature,
        })
        .returning();

      const analysis = inserted[0];
      if (!analysis) {
        throw new Error("Failed to insert change analysis record");
      }

      return { alreadyUpToDate: false, analysis };
    });
  }

  async recordBossJobId(analysisId: string, pgBossJobId: string): Promise<void> {
    await this.db
      .update(changeAnalyses)
      .set({ pgBossJobId })
      .where(eq(changeAnalyses.id, analysisId));
  }

  async markAnalysisEnqueueFailed(input: {
    analysisId: string;
    analysisGeneration: number;
    errorCode: string;
    errorCategory: AiErrorCategory;
    errorMessage: string;
  }): Promise<void> {
    await this.completeAnalysisFailure({ ...input, usageRecords: [] });
  }

  async claimAnalysisRun(input: {
    analysisId: string;
    analysisGeneration: number;
    pgBossJobId: string | null;
  }): Promise<ClaimAnalysisRunResult> {
    const claimed = await this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(changeAnalyses)
        .where(eq(changeAnalyses.id, input.analysisId))
        .for("update")
        .limit(1);

      const analysis = rows[0];
      if (!analysis) {
        return { ok: false as const, reason: "analysis_not_found" };
      }

      if (analysis.analysisGeneration !== input.analysisGeneration) {
        return { ok: false as const, reason: "stale_generation" };
      }

      if (
        analysis.executionStatus === "succeeded" ||
        analysis.executionStatus === "superseded" ||
        analysis.executionStatus === "failed"
      ) {
        return { ok: false as const, reason: `terminal_${analysis.executionStatus}` };
      }

      const docRows = await tx
        .select()
        .from(documents)
        .where(inArray(documents.id, [analysis.previousDocumentId, analysis.newDocumentId]));
      const docMap = new Map(docRows.map((d) => [d.id, d]));
      const prevDoc = docMap.get(analysis.previousDocumentId);
      const newDoc = docMap.get(analysis.newDocumentId);
      if (!prevDoc || !newDoc) {
        return { ok: false as const, reason: "documents_missing" };
      }

      const now = new Date();
      const updatedRows = await tx
        .update(changeAnalyses)
        .set({
          executionStatus: "processing",
          pgBossJobId: input.pgBossJobId ?? analysis.pgBossJobId,
          startedAt: analysis.startedAt ?? now,
          errorCode: null,
          errorCategory: null,
          errorMessage: null,
          updatedAt: now,
        })
        .where(eq(changeAnalyses.id, analysis.id))
        .returning();

      return {
        ok: true as const,
        analysis: updatedRows[0] ?? analysis,
        prevDoc,
        newDoc,
      };
    });

    if (!claimed.ok) {
      return { claimed: false, reason: claimed.reason };
    }

    const [previousClaims, newClaims, otherDocs, orgEntities, orgRelationships] = await Promise.all(
      [
        this.extractionRepo.listClaims({
          documentId: claimed.prevDoc.id,
          includeHistorical: true,
        }),
        this.extractionRepo.listClaims({
          documentId: claimed.newDoc.id,
          includeHistorical: true,
        }),
        this.db
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.organizationId, claimed.newDoc.organizationId),
              notInArray(documents.id, [claimed.prevDoc.id, claimed.newDoc.id]),
              ne(documents.status, "archived"),
              isNotNull(documents.activeExtractionRunId),
            ),
          ),
        this.db
          .select()
          .from(knowledgeEntities)
          .where(eq(knowledgeEntities.organizationId, claimed.newDoc.organizationId)),
        this.db
          .select()
          .from(knowledgeRelationships)
          .where(
            and(
              eq(knowledgeRelationships.organizationId, claimed.newDoc.organizationId),
              ne(knowledgeRelationships.status, "rejected"),
            ),
          ),
      ],
    );

    const scopedPrevClaims = previousClaims.filter(
      (c) => c.claim.extractionRunId === claimed.analysis.previousExtractionRunId,
    );
    const scopedNewClaims = newClaims.filter(
      (c) => c.claim.extractionRunId === claimed.analysis.newExtractionRunId,
    );

    // Exclude prior versions belonging to the same logical policy chain so only other documents are evaluated
    const ignoredLogicalIds = new Set(
      [claimed.prevDoc.logicalDocumentId, claimed.newDoc.logicalDocumentId].filter(
        (id): id is string => Boolean(id),
      ),
    );
    const activeOtherDocs = otherDocs.filter(
      (doc) => !doc.logicalDocumentId || !ignoredLogicalIds.has(doc.logicalDocumentId),
    );

    const provenanceByDocId = await this.loadSourceProvenanceMap(
      claimed.newDoc.organizationId,
      [claimed.prevDoc, claimed.newDoc, ...activeOtherDocs].map((d) => ({
        id: d.id,
        logicalDocumentId: d.logicalDocumentId,
      })),
    );

    const liveCandidateDocs = activeOtherDocs.filter((doc) => {
      const prov = provenanceByDocId.get(doc.id);
      return !prov || (prov.syncState !== "deleted" && prov.syncState !== "access_lost");
    });

    const candidateDocuments: CandidateDocumentClaims[] = await Promise.all(
      liveCandidateDocs.map(async (doc) => {
        const claimsForDoc = await this.extractionRepo.listClaims({
          documentId: doc.id,
          includeHistorical: false,
        });
        const sourceProvenance = provenanceByDocId.get(doc.id);
        return {
          document: doc,
          claims: claimsForDoc.filter((c) => c.claim.extractionRunId === doc.activeExtractionRunId),
          ...(sourceProvenance ? { sourceProvenance } : {}),
        };
      }),
    );

    const previousSource = provenanceByDocId.get(claimed.prevDoc.id);
    const newSource = provenanceByDocId.get(claimed.newDoc.id);

    return {
      claimed: true,
      analysis: claimed.analysis,
      previousDocument: claimed.prevDoc,
      newDocument: claimed.newDoc,
      ...(previousSource ? { previousSource } : {}),
      ...(newSource ? { newSource } : {}),
      previousClaims: scopedPrevClaims,
      newClaims: scopedNewClaims,
      candidateDocuments,
      knowledgeGraph: {
        entities: orgEntities,
        relationships: orgRelationships,
      },
    };
  }

  async completeAnalysisSuccess(input: {
    analysisId: string;
    analysisGeneration: number;
    changes: DetectedClaimChange[];
    unchangedCount?: number;
    contradictionsCount?: number;
    supersessionsCount?: number;
    findings: DetectedImpactFinding[];
    usageRecords: UsageTelemetryDraft[];
  }): Promise<{ published: boolean }> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(changeAnalyses)
        .where(eq(changeAnalyses.id, input.analysisId))
        .for("update")
        .limit(1);

      const analysis = rows[0];
      if (
        !analysis ||
        analysis.analysisGeneration !== input.analysisGeneration ||
        analysis.executionStatus !== "processing"
      ) {
        return { published: false };
      }

      if (input.usageRecords.length > 0) {
        await tx.insert(aiUsageRecords).values(
          input.usageRecords.map((rec) => ({
            provider: rec.provider,
            aiMode: rec.aiMode,
            modelName: rec.modelName,
            documentId: analysis.newDocumentId,
            extractionRunId: null,
            changeAnalysisId: analysis.id,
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

      const changeIdByFingerprint = new Map<string, string>();
      for (const ch of input.changes) {
        const insertedChanges = await tx
          .insert(claimChanges)
          .values({
            analysisId: analysis.id,
            previousDocumentId: analysis.previousDocumentId,
            newDocumentId: analysis.newDocumentId,
            previousClaimId: ch.previousClaimId,
            newClaimId: ch.newClaimId,
            changeType: ch.changeType,
            significance: ch.significance,
            affectedConcept: ch.affectedConcept,
            changeField: ch.changeField,
            previousValue: ch.previousValue,
            newValue: ch.newValue,
            direction: ch.direction,
            explanation: ch.explanation,
            previousEvidence: ch.previousEvidence,
            newEvidence: ch.newEvidence,
            changeFingerprint: ch.changeFingerprint,
            confidence: ch.confidence,
          })
          .onConflictDoNothing({
            target: [claimChanges.analysisId, claimChanges.changeFingerprint],
          })
          .returning({ id: claimChanges.id });

        let changeId = insertedChanges[0]?.id;
        if (!changeId) {
          const existing = await tx
            .select({ id: claimChanges.id })
            .from(claimChanges)
            .where(
              and(
                eq(claimChanges.analysisId, analysis.id),
                eq(claimChanges.changeFingerprint, ch.changeFingerprint),
              ),
            )
            .limit(1);
          changeId = existing[0]?.id;
        }

        if (changeId) {
          changeIdByFingerprint.set(ch.changeFingerprint, changeId);
        }
      }

      // Look up any prior finding versions for the same logical document & affected claim so version lineage is preserved
      const priorFindingByAffectedKey = new Map<string, { id: string; findingVersion: number }>();
      if (analysis.logicalDocumentId) {
        const priorRows = await tx
          .select({
            id: impactFindings.id,
            affectedDocumentId: impactFindings.affectedDocumentId,
            affectedClaimId: impactFindings.affectedClaimId,
            findingVersion: impactFindings.findingVersion,
          })
          .from(impactFindings)
          .innerJoin(changeAnalyses, eq(changeAnalyses.id, impactFindings.analysisId))
          .where(
            and(
              eq(changeAnalyses.logicalDocumentId, analysis.logicalDocumentId),
              ne(changeAnalyses.id, analysis.id),
            ),
          )
          .orderBy(desc(impactFindings.findingVersion), desc(impactFindings.createdAt));

        for (const row of priorRows) {
          const key = `${row.affectedDocumentId}:${row.affectedClaimId}`;
          if (!priorFindingByAffectedKey.has(key)) {
            priorFindingByAffectedKey.set(key, {
              id: row.id,
              findingVersion: row.findingVersion,
            });
          }
        }
      }

      for (const finding of input.findings) {
        const claimChangeId = changeIdByFingerprint.get(finding.claimChangeFingerprint);
        if (!claimChangeId) continue;

        const prior = priorFindingByAffectedKey.get(
          `${finding.affectedDocumentId}:${finding.affectedClaimId}`,
        );

        await tx
          .insert(impactFindings)
          .values({
            organizationId: analysis.organizationId,
            analysisId: analysis.id,
            claimChangeId,
            changedClaimId: finding.changedClaimId,
            affectedDocumentId: finding.affectedDocumentId,
            affectedClaimId: finding.affectedClaimId,
            impactClassification: finding.impactClassification,
            impactCategory: finding.impactCategory,
            relationshipType: finding.relationshipType,
            relationshipExplanation: finding.relationshipExplanation,
            previousRuleSummary: finding.previousRuleSummary,
            revisedRuleSummary: finding.revisedRuleSummary,
            affectedTeams: finding.affectedTeams,
            affectedProcesses: finding.affectedProcesses,
            matchedEntityIds: finding.matchedEntityIds,
            reason: finding.reason,
            recommendedAction: finding.recommendedAction,
            previousPolicyEvidence: finding.previousPolicyEvidence,
            updatedPolicyEvidence: finding.updatedPolicyEvidence,
            affectedDocumentEvidence: finding.affectedDocumentEvidence,
            confidence: finding.confidence,
            confidenceRationale: finding.confidenceRationale,
            confidenceFactors: finding.confidenceFactors,
            severity: finding.severity,
            severityRationale: finding.severityRationale,
            findingFingerprint: finding.findingFingerprint,
            findingVersion: prior ? prior.findingVersion + 1 : 1,
            previousFindingId: prior?.id ?? null,
            version: 1,
            reviewStatus: "proposed",
          })
          .onConflictDoNothing({
            target: [impactFindings.analysisId, impactFindings.findingFingerprint],
          });
      }

      const now = new Date();
      const computedSupersessions =
        input.supersessionsCount ??
        input.changes.filter(
          (c) =>
            Boolean(c.previousClaimId) &&
            (c.changeType === "modified" || c.changeType === "removed"),
        ).length;
      await tx
        .update(changeAnalyses)
        .set({
          executionStatus: "succeeded",
          changesDetectedCount: input.changes.length,
          unchangedCount: input.unchangedCount ?? 0,
          contradictionsCount: input.contradictionsCount ?? 0,
          supersessionsCount: computedSupersessions,
          findingsCount: input.findings.length,
          errorCode: null,
          errorCategory: null,
          errorMessage: null,
          completedAt: now,
          updatedAt: now,
        })
        .where(eq(changeAnalyses.id, analysis.id));

      return { published: true };
    });
  }

  async completeAnalysisRetryWait(input: {
    analysisId: string;
    analysisGeneration: number;
    errorCode: string;
    errorCategory: AiErrorCategory;
    errorMessage: string;
    usageRecords: UsageTelemetryDraft[];
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(changeAnalyses)
        .where(eq(changeAnalyses.id, input.analysisId))
        .for("update")
        .limit(1);

      const analysis = rows[0];
      if (!analysis || analysis.analysisGeneration !== input.analysisGeneration) {
        return;
      }

      await tx
        .update(changeAnalyses)
        .set({
          executionStatus: "queued",
          errorCode: input.errorCode,
          errorCategory: input.errorCategory,
          errorMessage: input.errorMessage,
          updatedAt: new Date(),
        })
        .where(eq(changeAnalyses.id, analysis.id));
    });
  }

  async completeAnalysisFailure(input: {
    analysisId: string;
    analysisGeneration: number;
    errorCode: string;
    errorCategory: AiErrorCategory;
    errorMessage: string;
    usageRecords: UsageTelemetryDraft[];
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(changeAnalyses)
        .where(eq(changeAnalyses.id, input.analysisId))
        .for("update")
        .limit(1);

      const analysis = rows[0];
      if (!analysis || analysis.analysisGeneration !== input.analysisGeneration) {
        return;
      }

      const now = new Date();
      await tx
        .update(changeAnalyses)
        .set({
          executionStatus: "failed",
          errorCode: input.errorCode,
          errorCategory: input.errorCategory,
          errorMessage: input.errorMessage,
          completedAt: now,
          updatedAt: now,
        })
        .where(eq(changeAnalyses.id, analysis.id));
    });
  }

  async listAnalyses(filter?: {
    logicalDocumentId?: string;
    organizationId?: string;
  }): Promise<ChangeAnalysisDetailRecord[]> {
    const conditions = [];
    if (filter?.organizationId) {
      conditions.push(eq(changeAnalyses.organizationId, filter.organizationId));
    }
    if (filter?.logicalDocumentId) {
      conditions.push(eq(changeAnalyses.logicalDocumentId, filter.logicalDocumentId));
    }
    const rows =
      conditions.length > 0
        ? await this.db
            .select()
            .from(changeAnalyses)
            .where(and(...conditions))
            .orderBy(desc(changeAnalyses.createdAt))
            .limit(30)
        : await this.db
            .select()
            .from(changeAnalyses)
            .orderBy(desc(changeAnalyses.createdAt))
            .limit(30);

    return this.hydrateAnalyses(rows);
  }

  async getAnalysisById(
    analysisId: string,
    organizationId?: string,
  ): Promise<ChangeAnalysisDetailRecord | null> {
    const conditions = [eq(changeAnalyses.id, analysisId)];
    if (organizationId) {
      conditions.push(eq(changeAnalyses.organizationId, organizationId));
    }
    const rows = await this.db
      .select()
      .from(changeAnalyses)
      .where(and(...conditions))
      .limit(1);

    const row = rows[0];
    if (!row) return null;
    const hydrated = await this.hydrateAnalyses([row]);
    return hydrated[0] ?? null;
  }

  private buildFindingConditions(filter?: ImpactFindingsFilter & { analysisId?: string }) {
    const conditions = [];
    if (filter?.organizationId) {
      conditions.push(eq(impactFindings.organizationId, filter.organizationId));
    }
    if (filter?.analysisId) {
      conditions.push(eq(impactFindings.analysisId, filter.analysisId));
    }
    if (filter?.documentId) {
      conditions.push(eq(impactFindings.affectedDocumentId, filter.documentId));
    }
    if (filter?.impactCategory) {
      conditions.push(eq(impactFindings.impactCategory, filter.impactCategory));
    }
    if (filter?.classification) {
      conditions.push(eq(impactFindings.impactClassification, filter.classification));
    }
    if (filter?.relationshipType) {
      conditions.push(eq(impactFindings.relationshipType, filter.relationshipType));
    }
    if (filter?.severity) {
      conditions.push(eq(impactFindings.severity, filter.severity));
    }
    if (filter?.reviewStatus) {
      conditions.push(eq(impactFindings.reviewStatus, filter.reviewStatus));
    }
    return conditions;
  }

  async listFindings(
    analysisId: string,
    filter?: ImpactFindingsFilter,
  ): Promise<ImpactFindingDetailRecord[]> {
    const conditions = this.buildFindingConditions({ ...filter, analysisId });
    const rows = await this.db
      .select()
      .from(impactFindings)
      .where(and(...conditions))
      .orderBy(asc(impactFindings.createdAt));

    return this.hydrateFindings(rows);
  }

  async listAllFindings(
    filter?: ImpactFindingsFilter & { analysisId?: string; limit?: number; offset?: number },
  ): Promise<{ items: ImpactFindingDetailRecord[]; total: number }> {
    const conditions = this.buildFindingConditions(filter);
    const limit = Math.max(1, Math.min(100, filter?.limit ?? 50));
    const offset = Math.max(0, filter?.offset ?? 0);

    const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;
    const allMatching = whereExpr
      ? await this.db
          .select()
          .from(impactFindings)
          .where(whereExpr)
          .orderBy(desc(impactFindings.createdAt))
      : await this.db.select().from(impactFindings).orderBy(desc(impactFindings.createdAt));

    const total = allMatching.length;
    const sliced = allMatching.slice(offset, offset + limit);
    return {
      items: await this.hydrateFindings(sliced),
      total,
    };
  }

  async decideFindingReview(input: {
    findingId: string;
    newStatus: "approved" | "rejected";
    reviewerIdentity: string;
    decisionNote?: string;
    idempotencyKey?: string;
    expectedVersion?: number;
    organizationId?: string;
  }): Promise<ImpactFindingDetailRecord | null> {
    const updatedRow = await this.db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(impactFindings)
        .where(eq(impactFindings.id, input.findingId))
        .for("update")
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        return null;
      }
      if (input.organizationId && existing.organizationId !== input.organizationId) {
        return null;
      }

      if (input.idempotencyKey) {
        const existingIdemp = await tx
          .select({ id: impactReviewDecisions.id })
          .from(impactReviewDecisions)
          .where(
            and(
              eq(impactReviewDecisions.findingId, existing.id),
              eq(impactReviewDecisions.idempotencyKey, input.idempotencyKey),
            ),
          )
          .limit(1);
        if (existingIdemp.length > 0) {
          return existing;
        }
      }

      if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
        throw new AppError(
          409,
          "FINDING_VERSION_CONFLICT",
          "Impact finding was modified concurrently by another review; reload and retry.",
        );
      }

      if (existing.reviewStatus === input.newStatus) {
        throw new AppError(
          409,
          "DUPLICATE_REVIEW_DECISION",
          `Impact finding is already ${existing.reviewStatus}.`,
        );
      }

      const now = new Date();
      const updated = await tx
        .update(impactFindings)
        .set({
          reviewStatus: input.newStatus,
          reviewedBy: input.reviewerIdentity,
          reviewedAt: now,
          version: existing.version + 1,
          updatedAt: now,
        })
        .where(eq(impactFindings.id, existing.id))
        .returning();

      await tx.insert(impactReviewDecisions).values({
        organizationId: existing.organizationId,
        analysisId: existing.analysisId,
        findingId: existing.id,
        action: input.newStatus === "approved" ? "approve" : "reject",
        previousStatus: existing.reviewStatus,
        newStatus: input.newStatus,
        decisionNote: input.decisionNote ?? null,
        reviewerIdentity: input.reviewerIdentity,
        findingVersion: existing.findingVersion,
        evidenceSnapshot: {
          previousPolicyEvidence: existing.previousPolicyEvidence,
          updatedPolicyEvidence: existing.updatedPolicyEvidence,
          affectedDocumentEvidence: existing.affectedDocumentEvidence,
        },
        idempotencyKey: input.idempotencyKey ?? null,
      });

      return updated[0] ?? existing;
    });

    if (!updatedRow) return null;
    const hydrated = await this.hydrateFindings([updatedRow]);
    return hydrated[0] ?? null;
  }

  async getFindingDecisions(
    findingId: string,
    organizationId?: string,
  ): Promise<ImpactReviewDecisionRow[] | null> {
    const conditions = [eq(impactFindings.id, findingId)];
    if (organizationId) {
      conditions.push(eq(impactFindings.organizationId, organizationId));
    }
    const exists = await this.db
      .select({ id: impactFindings.id })
      .from(impactFindings)
      .where(and(...conditions))
      .limit(1);
    if (exists.length === 0) return null;

    return this.db
      .select()
      .from(impactReviewDecisions)
      .where(eq(impactReviewDecisions.findingId, findingId))
      .orderBy(desc(impactReviewDecisions.createdAt));
  }

  private async hydrateAnalyses(rows: ChangeAnalysisRow[]): Promise<ChangeAnalysisDetailRecord[]> {
    if (rows.length === 0) return [];

    const analysisIds = rows.map((r) => r.id);
    const docIds = [...new Set(rows.flatMap((r) => [r.previousDocumentId, r.newDocumentId]))];

    const [docRows, changeRows, findingRows] = await Promise.all([
      this.db
        .select({
          id: documents.id,
          organizationId: documents.organizationId,
          logicalDocumentId: documents.logicalDocumentId,
          filename: documents.filename,
          versionNumber: documents.versionNumber,
        })
        .from(documents)
        .where(inArray(documents.id, docIds)),
      this.db
        .select()
        .from(claimChanges)
        .where(inArray(claimChanges.analysisId, analysisIds))
        .orderBy(asc(claimChanges.createdAt)),
      this.db
        .select()
        .from(impactFindings)
        .where(inArray(impactFindings.analysisId, analysisIds))
        .orderBy(asc(impactFindings.createdAt)),
    ]);

    const orgId = rows[0]?.organizationId ?? docRows[0]?.organizationId;
    const provenanceByDocId = orgId
      ? await this.loadSourceProvenanceMap(
          orgId,
          docRows.map((d) => ({ id: d.id, logicalDocumentId: d.logicalDocumentId })),
        )
      : new Map<string, DocumentSourceProvenance>();

    const docInfo = new Map(docRows.map((d) => [d.id, d]));
    const hydratedFindings = await this.hydrateFindings(findingRows);

    const changesByAnalysis = new Map<string, ClaimChangeRow[]>();
    for (const ch of changeRows) {
      const list = changesByAnalysis.get(ch.analysisId) ?? [];
      list.push(ch);
      changesByAnalysis.set(ch.analysisId, list);
    }

    const findingsByAnalysis = new Map<string, ImpactFindingDetailRecord[]>();
    for (const f of hydratedFindings) {
      const list = findingsByAnalysis.get(f.finding.analysisId) ?? [];
      list.push(f);
      findingsByAnalysis.set(f.finding.analysisId, list);
    }

    return rows.map((analysis) => {
      const prevDoc = docInfo.get(analysis.previousDocumentId);
      const newDoc = docInfo.get(analysis.newDocumentId);
      const previousSource = provenanceByDocId.get(analysis.previousDocumentId);
      const newSource = provenanceByDocId.get(analysis.newDocumentId);
      return {
        analysis,
        previousDocumentFilename: prevDoc?.filename ?? "Previous Policy",
        newDocumentFilename: newDoc?.filename ?? "Updated Policy",
        previousVersionNumber: prevDoc?.versionNumber ?? 1,
        newVersionNumber: newDoc?.versionNumber ?? 2,
        ...(previousSource ? { previousSource } : {}),
        ...(newSource ? { newSource } : {}),
        changes: changesByAnalysis.get(analysis.id) ?? [],
        findings: findingsByAnalysis.get(analysis.id) ?? [],
      };
    });
  }

  private async hydrateFindings(
    findingRows: ImpactFindingRow[],
  ): Promise<ImpactFindingDetailRecord[]> {
    if (findingRows.length === 0) return [];

    const docIds = [...new Set(findingRows.map((f) => f.affectedDocumentId))];
    const findingIds = findingRows.map((f) => f.id);

    const [docRows, decisionRows] = await Promise.all([
      this.db
        .select({
          id: documents.id,
          organizationId: documents.organizationId,
          logicalDocumentId: documents.logicalDocumentId,
          filename: documents.filename,
        })
        .from(documents)
        .where(inArray(documents.id, docIds)),
      this.db
        .select()
        .from(impactReviewDecisions)
        .where(inArray(impactReviewDecisions.findingId, findingIds))
        .orderBy(desc(impactReviewDecisions.createdAt)),
    ]);

    const orgId = findingRows[0]?.organizationId ?? docRows[0]?.organizationId;
    const provenanceByDocId = orgId
      ? await this.loadSourceProvenanceMap(
          orgId,
          docRows.map((d) => ({ id: d.id, logicalDocumentId: d.logicalDocumentId })),
        )
      : new Map<string, DocumentSourceProvenance>();

    const docNameMap = new Map(docRows.map((d) => [d.id, d.filename]));
    const decisionsByFinding = new Map<string, ImpactReviewDecisionRow[]>();
    for (const dec of decisionRows) {
      const list = decisionsByFinding.get(dec.findingId) ?? [];
      list.push(dec);
      decisionsByFinding.set(dec.findingId, list);
    }

    const claimIds = [...new Set(findingRows.map((f) => f.affectedClaimId))];
    const claimRows =
      claimIds.length > 0
        ? await this.db
            .select({ id: claims.id, claimStatement: claims.claimStatement })
            .from(claims)
            .where(inArray(claims.id, claimIds))
        : [];
    const claimStatementById = new Map(claimRows.map((c) => [c.id, c.claimStatement]));

    return findingRows.map((finding) => {
      const affectedSource = provenanceByDocId.get(finding.affectedDocumentId);
      return {
        finding,
        affectedDocumentFilename: docNameMap.get(finding.affectedDocumentId) ?? "Unknown Document",
        affectedClaimStatement: claimStatementById.get(finding.affectedClaimId) ?? null,
        ...(affectedSource ? { affectedSource } : {}),
        decisions: decisionsByFinding.get(finding.id) ?? [],
      };
    });
  }

  private async loadSourceProvenanceMap(
    organizationId: string,
    docs: Array<{ id: string; logicalDocumentId: string | null }>,
  ): Promise<Map<string, DocumentSourceProvenance>> {
    const out = new Map<string, DocumentSourceProvenance>();
    if (docs.length === 0) return out;

    const docIdSet = new Set(docs.map((d) => d.id));
    const logicalIdList = [
      ...new Set(docs.map((d) => d.logicalDocumentId).filter((id): id is string => Boolean(id))),
    ];

    const mappingRows = await this.db
      .select({
        mapping: externalResourceMappings,
        connectorType: integrationConnections.connectorType,
        connectionName: integrationConnections.connectionName,
      })
      .from(externalResourceMappings)
      .innerJoin(
        integrationConnections,
        eq(externalResourceMappings.connectionId, integrationConnections.id),
      )
      .where(
        and(
          eq(externalResourceMappings.organizationId, organizationId),
          logicalIdList.length > 0
            ? inArray(externalResourceMappings.logicalDocumentId, logicalIdList)
            : inArray(externalResourceMappings.documentId, [...docIdSet]),
        ),
      );

    // Fallback query matching direct documentId links not carrying logicalDocumentId matches
    const directRows =
      logicalIdList.length > 0 && docIdSet.size > 0
        ? await this.db
            .select({
              mapping: externalResourceMappings,
              connectorType: integrationConnections.connectorType,
              connectionName: integrationConnections.connectionName,
            })
            .from(externalResourceMappings)
            .innerJoin(
              integrationConnections,
              eq(externalResourceMappings.connectionId, integrationConnections.id),
            )
            .where(
              and(
                eq(externalResourceMappings.organizationId, organizationId),
                inArray(externalResourceMappings.documentId, [...docIdSet]),
              ),
            )
        : [];

    const byDocId = new Map<string, (typeof mappingRows)[number]>();
    const byLogicalId = new Map<string, (typeof mappingRows)[number]>();
    for (const row of [...mappingRows, ...directRows]) {
      if (row.mapping.documentId) byDocId.set(row.mapping.documentId, row);
      if (row.mapping.logicalDocumentId) byLogicalId.set(row.mapping.logicalDocumentId, row);
    }

    for (const doc of docs) {
      const matched =
        byDocId.get(doc.id) ??
        (doc.logicalDocumentId ? byLogicalId.get(doc.logicalDocumentId) : undefined);
      if (!matched) {
        out.set(doc.id, {
          sourceKind: "upload",
          connectorType: null,
          connectionName: null,
          externalResourceId: null,
          externalResourceType: null,
          canonicalUri: null,
          commitSha: null,
          syncState: null,
          statusClassification: null,
        });
        continue;
      }

      const meta = matched.mapping.metadataJson;
      const sourceKind =
        matched.connectorType === "github"
          ? "github"
          : matched.connectorType === "google_drive"
            ? "google_drive"
            : "upload";
      const canonicalUri =
        typeof meta.canonicalUri === "string"
          ? meta.canonicalUri
          : typeof meta.htmlUrl === "string"
            ? meta.htmlUrl
            : null;
      const commitSha = typeof meta.commitSha === "string" ? meta.commitSha : null;
      const statusClassification =
        typeof meta.statusClassification === "string" ? meta.statusClassification : null;

      out.set(doc.id, {
        sourceKind,
        connectorType: matched.connectorType,
        connectionName: matched.connectionName,
        externalResourceId: matched.mapping.externalResourceId,
        externalResourceType: matched.mapping.externalResourceType,
        canonicalUri,
        commitSha,
        syncState: matched.mapping.syncState,
        statusClassification,
      });
    }

    return out;
  }
}
