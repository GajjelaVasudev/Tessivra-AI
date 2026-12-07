import crypto from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, ne, notInArray } from "drizzle-orm";
import type { AiErrorCategory, UsageTelemetryDraft } from "../ai/gemini-extractor.js";
import type { GeminiMode } from "../config/env.js";
import type { DetectedClaimChange } from "../impact/change-detector.js";
import type { CandidateDocumentClaims, DetectedImpactFinding } from "../impact/impact-analyzer.js";
import { AppError } from "../middleware/error-handler.js";
import type { AppDatabase } from "./client.js";
import { type ClaimDetailRecord, DrizzleExtractionRepository } from "./extraction-repository.js";
import {
  aiUsageRecords,
  changeAnalyses,
  claimChanges,
  claims,
  documents,
  impactFindings,
  impactReviewDecisions,
  type ChangeAnalysisRow,
  type ClaimChangeRow,
  type ClaimReviewStatus,
  type DocumentRow,
  type ImpactClassification,
  type ImpactFindingRow,
  type ImpactReviewDecisionRow,
} from "./schema.js";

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
      previousClaims: ClaimDetailRecord[];
      newClaims: ClaimDetailRecord[];
      candidateDocuments: CandidateDocumentClaims[];
    }
  | {
      claimed: false;
      reason: string;
    };

export interface ImpactFindingDetailRecord {
  finding: ImpactFindingRow;
  affectedDocumentFilename: string;
  affectedClaimStatement: string | null;
  decisions: ImpactReviewDecisionRow[];
}

export interface ChangeAnalysisDetailRecord {
  analysis: ChangeAnalysisRow;
  previousDocumentFilename: string;
  newDocumentFilename: string;
  previousVersionNumber: number;
  newVersionNumber: number;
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
  listAnalyses(filter?: { logicalDocumentId?: string }): Promise<ChangeAnalysisDetailRecord[]>;
  getAnalysisById(analysisId: string): Promise<ChangeAnalysisDetailRecord | null>;
  listFindings(
    analysisId: string,
    filter?: { classification?: ImpactClassification; reviewStatus?: ClaimReviewStatus },
  ): Promise<ImpactFindingDetailRecord[]>;
  decideFindingReview(input: {
    findingId: string;
    newStatus: "approved" | "rejected";
    reviewerIdentity: string;
    decisionNote?: string;
  }): Promise<ImpactFindingDetailRecord | null>;
  getFindingDecisions(findingId: string): Promise<ImpactReviewDecisionRow[] | null>;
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

    const [previousClaims, newClaims, otherDocs] = await Promise.all([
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
            notInArray(documents.id, [claimed.prevDoc.id, claimed.newDoc.id]),
            ne(documents.status, "archived"),
            isNotNull(documents.activeExtractionRunId),
          ),
        ),
    ]);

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

    const candidateDocuments: CandidateDocumentClaims[] = await Promise.all(
      activeOtherDocs.map(async (doc) => {
        const claimsForDoc = await this.extractionRepo.listClaims({
          documentId: doc.id,
          includeHistorical: false,
        });
        return {
          document: doc,
          claims: claimsForDoc.filter((c) => c.claim.extractionRunId === doc.activeExtractionRunId),
        };
      }),
    );

    return {
      claimed: true,
      analysis: claimed.analysis,
      previousDocument: claimed.prevDoc,
      newDocument: claimed.newDoc,
      previousClaims: scopedPrevClaims,
      newClaims: scopedNewClaims,
      candidateDocuments,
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

      for (const finding of input.findings) {
        const claimChangeId = changeIdByFingerprint.get(finding.claimChangeFingerprint);
        if (!claimChangeId) continue;

        await tx
          .insert(impactFindings)
          .values({
            analysisId: analysis.id,
            claimChangeId,
            affectedDocumentId: finding.affectedDocumentId,
            affectedClaimId: finding.affectedClaimId,
            impactClassification: finding.impactClassification,
            affectedTeams: finding.affectedTeams,
            affectedProcesses: finding.affectedProcesses,
            reason: finding.reason,
            recommendedAction: finding.recommendedAction,
            previousPolicyEvidence: finding.previousPolicyEvidence,
            updatedPolicyEvidence: finding.updatedPolicyEvidence,
            affectedDocumentEvidence: finding.affectedDocumentEvidence,
            confidence: finding.confidence,
            findingFingerprint: finding.findingFingerprint,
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
  }): Promise<ChangeAnalysisDetailRecord[]> {
    const rows = filter?.logicalDocumentId
      ? await this.db
          .select()
          .from(changeAnalyses)
          .where(eq(changeAnalyses.logicalDocumentId, filter.logicalDocumentId))
          .orderBy(desc(changeAnalyses.createdAt))
          .limit(30)
      : await this.db
          .select()
          .from(changeAnalyses)
          .orderBy(desc(changeAnalyses.createdAt))
          .limit(30);

    return this.hydrateAnalyses(rows);
  }

  async getAnalysisById(analysisId: string): Promise<ChangeAnalysisDetailRecord | null> {
    const rows = await this.db
      .select()
      .from(changeAnalyses)
      .where(eq(changeAnalyses.id, analysisId))
      .limit(1);

    const row = rows[0];
    if (!row) return null;
    const hydrated = await this.hydrateAnalyses([row]);
    return hydrated[0] ?? null;
  }

  async listFindings(
    analysisId: string,
    filter?: { classification?: ImpactClassification; reviewStatus?: ClaimReviewStatus },
  ): Promise<ImpactFindingDetailRecord[]> {
    const conditions = [eq(impactFindings.analysisId, analysisId)];
    if (filter?.classification) {
      conditions.push(eq(impactFindings.impactClassification, filter.classification));
    }
    if (filter?.reviewStatus) {
      conditions.push(eq(impactFindings.reviewStatus, filter.reviewStatus));
    }

    const rows = await this.db
      .select()
      .from(impactFindings)
      .where(and(...conditions))
      .orderBy(asc(impactFindings.createdAt));

    return this.hydrateFindings(rows);
  }

  async decideFindingReview(input: {
    findingId: string;
    newStatus: "approved" | "rejected";
    reviewerIdentity: string;
    decisionNote?: string;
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

      const now = new Date();
      const updated = await tx
        .update(impactFindings)
        .set({
          reviewStatus: input.newStatus,
          reviewedBy: input.reviewerIdentity,
          reviewedAt: now,
          updatedAt: now,
        })
        .where(eq(impactFindings.id, existing.id))
        .returning();

      await tx.insert(impactReviewDecisions).values({
        analysisId: existing.analysisId,
        findingId: existing.id,
        previousStatus: existing.reviewStatus,
        newStatus: input.newStatus,
        decisionNote: input.decisionNote ?? null,
        reviewerIdentity: input.reviewerIdentity,
      });

      return updated[0] ?? existing;
    });

    if (!updatedRow) return null;
    const hydrated = await this.hydrateFindings([updatedRow]);
    return hydrated[0] ?? null;
  }

  async getFindingDecisions(findingId: string): Promise<ImpactReviewDecisionRow[] | null> {
    const exists = await this.db
      .select({ id: impactFindings.id })
      .from(impactFindings)
      .where(eq(impactFindings.id, findingId))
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
      return {
        analysis,
        previousDocumentFilename: prevDoc?.filename ?? "Previous Policy",
        newDocumentFilename: newDoc?.filename ?? "Updated Policy",
        previousVersionNumber: prevDoc?.versionNumber ?? 1,
        newVersionNumber: newDoc?.versionNumber ?? 2,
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
        .select({ id: documents.id, filename: documents.filename })
        .from(documents)
        .where(inArray(documents.id, docIds)),
      this.db
        .select()
        .from(impactReviewDecisions)
        .where(inArray(impactReviewDecisions.findingId, findingIds))
        .orderBy(desc(impactReviewDecisions.createdAt)),
    ]);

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

    return findingRows.map((finding) => ({
      finding,
      affectedDocumentFilename: docNameMap.get(finding.affectedDocumentId) ?? "Unknown Document",
      affectedClaimStatement: claimStatementById.get(finding.affectedClaimId) ?? null,
      decisions: decisionsByFinding.get(finding.id) ?? [],
    }));
  }
}
