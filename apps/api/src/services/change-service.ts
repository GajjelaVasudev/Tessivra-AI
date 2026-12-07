import type { GeminiMode } from "../config/env.js";
import type {
  ChangeAnalysisDetailRecord,
  ChangeAnalysisRepository,
  ImpactFindingDetailRecord,
} from "../db/change-repository.js";
import type {
  ClaimChangeRow,
  ClaimReviewStatus,
  EvidenceSnapshot,
  ImpactClassification,
  ImpactReviewDecisionRow,
} from "../db/schema.js";
import type { ChangeAnalysisQueue } from "../jobs/change-queue.js";
import { AppError } from "../middleware/error-handler.js";

export interface ClaimChangeDto {
  id: string;
  analysisId: string;
  previousDocumentId: string;
  newDocumentId: string;
  previousClaimId: string | null;
  newClaimId: string | null;
  changeType: string;
  significance: string;
  affectedConcept: string;
  changeField: string | null;
  previousValue: string | null;
  newValue: string | null;
  direction: string | null;
  explanation: string;
  previousEvidence: EvidenceSnapshot[];
  newEvidence: EvidenceSnapshot[];
  confidence: number | null;
  createdAt: string;
}

export interface ImpactReviewDecisionDto {
  id: string;
  previousStatus: string;
  newStatus: string;
  decisionNote: string | null;
  reviewerIdentity: string;
  createdAt: string;
}

export interface ImpactFindingDto {
  id: string;
  analysisId: string;
  claimChangeId: string;
  affectedDocumentId: string;
  affectedDocumentFilename: string;
  affectedClaimId: string;
  affectedClaimStatement: string | null;
  impactClassification: string;
  affectedTeams: string[];
  affectedProcesses: string[];
  reason: string;
  recommendedAction: string;
  previousPolicyEvidence: EvidenceSnapshot[];
  updatedPolicyEvidence: EvidenceSnapshot[];
  affectedDocumentEvidence: EvidenceSnapshot[];
  confidence: number | null;
  reviewStatus: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  decisions: ImpactReviewDecisionDto[];
}

export interface ChangeAnalysisDto {
  id: string;
  logicalDocumentId: string | null;
  previousDocumentId: string;
  newDocumentId: string;
  previousDocumentFilename: string;
  newDocumentFilename: string;
  previousVersionNumber: number;
  newVersionNumber: number;
  previousExtractionRunId: string;
  newExtractionRunId: string;
  analysisGeneration: number;
  executionStatus: string;
  aiMode: string;
  modelName: string;
  changesDetectedCount: number | null;
  unchangedCount: number | null;
  contradictionsCount: number | null;
  supersessionsCount: number | null;
  findingsCount: number | null;
  errorCode: string | null;
  errorCategory: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  changes: ClaimChangeDto[];
  findings: ImpactFindingDto[];
}

export function toClaimChangeDto(row: ClaimChangeRow): ClaimChangeDto {
  return {
    id: row.id,
    analysisId: row.analysisId,
    previousDocumentId: row.previousDocumentId,
    newDocumentId: row.newDocumentId,
    previousClaimId: row.previousClaimId,
    newClaimId: row.newClaimId,
    changeType: row.changeType,
    significance: row.significance,
    affectedConcept: row.affectedConcept,
    changeField: row.changeField,
    previousValue: row.previousValue,
    newValue: row.newValue,
    direction: row.direction,
    explanation: row.explanation,
    previousEvidence: row.previousEvidence,
    newEvidence: row.newEvidence,
    confidence: row.confidence,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toImpactDecisionDto(row: ImpactReviewDecisionRow): ImpactReviewDecisionDto {
  return {
    id: row.id,
    previousStatus: row.previousStatus,
    newStatus: row.newStatus,
    decisionNote: row.decisionNote,
    reviewerIdentity: row.reviewerIdentity,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toImpactFindingDto(record: ImpactFindingDetailRecord): ImpactFindingDto {
  return {
    id: record.finding.id,
    analysisId: record.finding.analysisId,
    claimChangeId: record.finding.claimChangeId,
    affectedDocumentId: record.finding.affectedDocumentId,
    affectedDocumentFilename: record.affectedDocumentFilename,
    affectedClaimId: record.finding.affectedClaimId,
    affectedClaimStatement: record.affectedClaimStatement,
    impactClassification: record.finding.impactClassification,
    affectedTeams: record.finding.affectedTeams,
    affectedProcesses: record.finding.affectedProcesses,
    reason: record.finding.reason,
    recommendedAction: record.finding.recommendedAction,
    previousPolicyEvidence: record.finding.previousPolicyEvidence,
    updatedPolicyEvidence: record.finding.updatedPolicyEvidence,
    affectedDocumentEvidence: record.finding.affectedDocumentEvidence,
    confidence: record.finding.confidence,
    reviewStatus: record.finding.reviewStatus,
    reviewedBy: record.finding.reviewedBy,
    reviewedAt: record.finding.reviewedAt ? record.finding.reviewedAt.toISOString() : null,
    createdAt: record.finding.createdAt.toISOString(),
    updatedAt: record.finding.updatedAt.toISOString(),
    decisions: record.decisions.map(toImpactDecisionDto),
  };
}

export function toChangeAnalysisDto(record: ChangeAnalysisDetailRecord): ChangeAnalysisDto {
  return {
    id: record.analysis.id,
    logicalDocumentId: record.analysis.logicalDocumentId,
    previousDocumentId: record.analysis.previousDocumentId,
    newDocumentId: record.analysis.newDocumentId,
    previousDocumentFilename: record.previousDocumentFilename,
    newDocumentFilename: record.newDocumentFilename,
    previousVersionNumber: record.previousVersionNumber,
    newVersionNumber: record.newVersionNumber,
    previousExtractionRunId: record.analysis.previousExtractionRunId,
    newExtractionRunId: record.analysis.newExtractionRunId,
    analysisGeneration: record.analysis.analysisGeneration,
    executionStatus: record.analysis.executionStatus,
    aiMode: record.analysis.aiMode,
    modelName: record.analysis.modelName,
    changesDetectedCount: record.analysis.changesDetectedCount,
    unchangedCount: record.analysis.unchangedCount ?? null,
    contradictionsCount: record.analysis.contradictionsCount ?? null,
    supersessionsCount: record.analysis.supersessionsCount ?? null,
    findingsCount: record.analysis.findingsCount,
    errorCode: record.analysis.errorCode,
    errorCategory: record.analysis.errorCategory,
    errorMessage: record.analysis.errorMessage,
    startedAt: record.analysis.startedAt ? record.analysis.startedAt.toISOString() : null,
    completedAt: record.analysis.completedAt ? record.analysis.completedAt.toISOString() : null,
    createdAt: record.analysis.createdAt.toISOString(),
    updatedAt: record.analysis.updatedAt.toISOString(),
    changes: record.changes.map(toClaimChangeDto),
    findings: record.findings.map(toImpactFindingDto),
  };
}

export interface ChangeAnalysisServiceDependencies {
  repository: ChangeAnalysisRepository;
  changeQueue: ChangeAnalysisQueue;
  aiMode: GeminiMode;
  modelName: string;
}

export class ChangeAnalysisService {
  private readonly repository: ChangeAnalysisRepository;
  private readonly changeQueue: ChangeAnalysisQueue;
  private readonly aiMode: GeminiMode;
  private readonly modelName: string;

  constructor(deps: ChangeAnalysisServiceDependencies) {
    this.repository = deps.repository;
    this.changeQueue = deps.changeQueue;
    this.aiMode = deps.aiMode;
    this.modelName = deps.modelName;
  }

  async triggerComparison(input: {
    previousDocumentId: string;
    newDocumentId: string;
    force?: boolean;
  }): Promise<{ skipped: boolean; analysis: ChangeAnalysisDto }> {
    const req = await this.repository.requestComparison({
      previousDocumentId: input.previousDocumentId,
      newDocumentId: input.newDocumentId,
      aiMode: this.aiMode,
      modelName: this.modelName,
      force: input.force ?? false,
    });

    if (req.alreadyUpToDate) {
      const existing = await this.repository.getAnalysisById(req.analysis.id);
      if (existing) {
        return { skipped: true, analysis: toChangeAnalysisDto(existing) };
      }
    }

    try {
      const bossJobId = await this.changeQueue.enqueue({
        analysisId: req.analysis.id,
        previousDocumentId: input.previousDocumentId,
        newDocumentId: input.newDocumentId,
        analysisGeneration: req.analysis.analysisGeneration,
      });
      if (bossJobId) {
        await this.repository.recordBossJobId(req.analysis.id, bossJobId);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to dispatch change analysis job";
      await this.repository.markAnalysisEnqueueFailed({
        analysisId: req.analysis.id,
        analysisGeneration: req.analysis.analysisGeneration,
        errorCode: "QUEUE_DISPATCH_FAILED",
        errorCategory: "internal",
        errorMessage: msg,
      });
    }

    const hydrated = await this.repository.getAnalysisById(req.analysis.id);
    if (!hydrated) {
      throw new Error("Created change analysis not found");
    }
    return { skipped: false, analysis: toChangeAnalysisDto(hydrated) };
  }

  async listAnalyses(filter?: { logicalDocumentId?: string }): Promise<ChangeAnalysisDto[]> {
    const records = await this.repository.listAnalyses(filter);
    return records.map(toChangeAnalysisDto);
  }

  async getAnalysisById(analysisId: string): Promise<ChangeAnalysisDto> {
    const record = await this.repository.getAnalysisById(analysisId);
    if (!record) {
      throw new AppError(404, "CHANGE_ANALYSIS_NOT_FOUND", "Policy change analysis not found");
    }
    return toChangeAnalysisDto(record);
  }

  async listFindings(
    analysisId: string,
    filter?: { classification?: ImpactClassification; reviewStatus?: ClaimReviewStatus },
  ): Promise<ImpactFindingDto[]> {
    await this.getAnalysisById(analysisId);
    const records = await this.repository.listFindings(analysisId, filter);
    return records.map(toImpactFindingDto);
  }

  async reviewFinding(input: {
    findingId: string;
    decision: "approved" | "rejected";
    reviewerIdentity?: string;
    decisionNote?: string;
  }): Promise<ImpactFindingDto> {
    const reviewerIdentity = input.reviewerIdentity?.trim() || "local-reviewer";
    const trimmedNote = input.decisionNote?.trim();
    const updated = await this.repository.decideFindingReview({
      findingId: input.findingId,
      newStatus: input.decision,
      reviewerIdentity,
      ...(trimmedNote ? { decisionNote: trimmedNote } : {}),
    });
    if (!updated) {
      throw new AppError(404, "IMPACT_FINDING_NOT_FOUND", "Impact finding not found");
    }
    return toImpactFindingDto(updated);
  }

  async getFindingDecisions(findingId: string): Promise<ImpactReviewDecisionDto[]> {
    const decisions = await this.repository.getFindingDecisions(findingId);
    if (!decisions) {
      throw new AppError(404, "IMPACT_FINDING_NOT_FOUND", "Impact finding not found");
    }
    return decisions.map(toImpactDecisionDto);
  }
}
