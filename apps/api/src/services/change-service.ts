import type { GeminiMode } from "../config/env.js";
import type { DocumentSourceProvenance } from "../impact/impact-analyzer.js";
import type {
  ChangeAnalysisDetailRecord,
  ChangeAnalysisRepository,
  ImpactFindingDetailRecord,
  ImpactFindingsFilter,
} from "../db/change-repository.js";
import type {
  ClaimChangeRow,
  ConfidenceFactorsSnapshot,
  EvidenceSnapshot,
  ImpactReviewDecisionRow,
  ReviewEvidenceAuditSnapshot,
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
  organizationId: string;
  action: string;
  previousStatus: string;
  newStatus: string;
  decisionNote: string | null;
  reviewerIdentity: string;
  findingVersion: number;
  evidenceSnapshot: ReviewEvidenceAuditSnapshot | null;
  idempotencyKey: string | null;
  createdAt: string;
}

export interface ImpactFindingDto {
  id: string;
  organizationId: string;
  analysisId: string;
  claimChangeId: string;
  changedClaimId: string | null;
  affectedDocumentId: string;
  affectedDocumentFilename: string;
  affectedClaimId: string;
  affectedClaimStatement: string | null;
  affectedSource?: DocumentSourceProvenance;
  impactClassification: string;
  impactCategory: string;
  relationshipType: string;
  relationshipExplanation: string;
  previousRuleSummary: string | null;
  revisedRuleSummary: string | null;
  affectedTeams: string[];
  affectedProcesses: string[];
  matchedEntityIds: string[];
  reason: string;
  recommendedAction: string;
  previousPolicyEvidence: EvidenceSnapshot[];
  updatedPolicyEvidence: EvidenceSnapshot[];
  affectedDocumentEvidence: EvidenceSnapshot[];
  confidence: number | null;
  confidenceRationale: string | null;
  confidenceFactors: ConfidenceFactorsSnapshot | null;
  severity: string;
  severityRationale: string | null;
  findingVersion: number;
  previousFindingId: string | null;
  version: number;
  reviewStatus: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  decisions: ImpactReviewDecisionDto[];
}

export interface GroupedImpactFindingDto {
  groupKey: string;
  analysisId: string;
  claimChangeId: string;
  affectedDocumentId: string;
  affectedDocumentFilename: string;
  affectedSource?: DocumentSourceProvenance;
  impactClassification: string;
  impactCategory: string;
  relationshipType: string;
  highestSeverity: string;
  maxConfidence: number | null;
  affectedTeams: string[];
  affectedProcesses: string[];
  recommendedAction: string;
  reason: string;
  claimCount: number;
  pendingCount: number;
  approvedCount: number;
  rejectedCount: number;
  claims: ImpactFindingDto[];
}

export interface ChangeAnalysisDto {
  id: string;
  organizationId: string;
  logicalDocumentId: string | null;
  previousDocumentId: string;
  newDocumentId: string;
  previousDocumentFilename: string;
  newDocumentFilename: string;
  previousVersionNumber: number;
  newVersionNumber: number;
  previousSource?: DocumentSourceProvenance;
  newSource?: DocumentSourceProvenance;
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
  groupedFindings: GroupedImpactFindingDto[];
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
    organizationId: row.organizationId,
    action: row.action,
    previousStatus: row.previousStatus,
    newStatus: row.newStatus,
    decisionNote: row.decisionNote,
    reviewerIdentity: row.reviewerIdentity,
    findingVersion: row.findingVersion,
    evidenceSnapshot: row.evidenceSnapshot,
    idempotencyKey: row.idempotencyKey,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toImpactFindingDto(record: ImpactFindingDetailRecord): ImpactFindingDto {
  return {
    id: record.finding.id,
    organizationId: record.finding.organizationId,
    analysisId: record.finding.analysisId,
    claimChangeId: record.finding.claimChangeId,
    changedClaimId: record.finding.changedClaimId,
    affectedDocumentId: record.finding.affectedDocumentId,
    affectedDocumentFilename: record.affectedDocumentFilename,
    affectedClaimId: record.finding.affectedClaimId,
    affectedClaimStatement: record.affectedClaimStatement,
    ...(record.affectedSource ? { affectedSource: record.affectedSource } : {}),
    impactClassification: record.finding.impactClassification,
    impactCategory: record.finding.impactCategory,
    relationshipType: record.finding.relationshipType,
    relationshipExplanation: record.finding.relationshipExplanation,
    previousRuleSummary: record.finding.previousRuleSummary,
    revisedRuleSummary: record.finding.revisedRuleSummary,
    affectedTeams: record.finding.affectedTeams,
    affectedProcesses: record.finding.affectedProcesses,
    matchedEntityIds: record.finding.matchedEntityIds,
    reason: record.finding.reason,
    recommendedAction: record.finding.recommendedAction,
    previousPolicyEvidence: record.finding.previousPolicyEvidence,
    updatedPolicyEvidence: record.finding.updatedPolicyEvidence,
    affectedDocumentEvidence: record.finding.affectedDocumentEvidence,
    confidence: record.finding.confidence,
    confidenceRationale: record.finding.confidenceRationale,
    confidenceFactors: record.finding.confidenceFactors,
    severity: record.finding.severity,
    severityRationale: record.finding.severityRationale,
    findingVersion: record.finding.findingVersion,
    previousFindingId: record.finding.previousFindingId,
    version: record.finding.version,
    reviewStatus: record.finding.reviewStatus,
    reviewedBy: record.finding.reviewedBy,
    reviewedAt: record.finding.reviewedAt ? record.finding.reviewedAt.toISOString() : null,
    createdAt: record.finding.createdAt.toISOString(),
    updatedAt: record.finding.updatedAt.toISOString(),
    decisions: record.decisions.map(toImpactDecisionDto),
  };
}

const SEVERITY_ORDER: Record<string, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

const CLASSIFICATION_ORDER: Record<string, number> = {
  confirmed_outdated: 3,
  potentially_affected: 2,
  related_unaffected: 1,
};

const RELATIONSHIP_ORDER: Record<string, number> = {
  direct: 3,
  indirect: 2,
  uncertain: 1,
};

function normalizeRemediationBucket(action: string, category: string): string {
  const trimmed = action.trim().toLowerCase();
  if (/^update\s+/i.test(trimmed)) return `update:${category}`;
  if (/^reconcile\s+/i.test(trimmed)) return `reconcile:${category}`;
  if (/^remove\s+/i.test(trimmed)) return `remove:${category}`;
  if (/^(?:review|verify)\s+/i.test(trimmed)) return `review:${category}`;
  if (/^triage\s+/i.test(trimmed)) return `triage:${category}`;
  return `${category}:${trimmed.slice(0, 48)}`;
}

/**
 * Consolidates claim-level findings into document-level groups while keeping distinct
 * classifications, distinct remediation actions, and full claim-level evidence accessible.
 */
export function groupImpactFindingsByDocument(
  findings: ImpactFindingDto[],
): GroupedImpactFindingDto[] {
  const groups = new Map<string, ImpactFindingDto[]>();
  for (const finding of findings) {
    const actionBucket =
      finding.impactClassification === "related_unaffected"
        ? "unaffected"
        : normalizeRemediationBucket(finding.recommendedAction, finding.impactCategory);
    const key = `${finding.affectedDocumentId}::${finding.claimChangeId}::${finding.impactClassification}::${actionBucket}`;
    const existing = groups.get(key);
    if (existing) {
      existing.push(finding);
    } else {
      groups.set(key, [finding]);
    }
  }

  const out: GroupedImpactFindingDto[] = [];
  for (const [groupKey, groupClaims] of groups.entries()) {
    const sortedClaims = [...groupClaims].sort((a, b) => {
      const sevDiff = (SEVERITY_ORDER[b.severity] ?? 0) - (SEVERITY_ORDER[a.severity] ?? 0);
      if (sevDiff !== 0) return sevDiff;
      const confDiff = (b.confidence ?? 0) - (a.confidence ?? 0);
      if (confDiff !== 0) return confDiff;
      return a.id.localeCompare(b.id);
    });
    const lead = sortedClaims[0];
    if (!lead) continue;
    const teamSet = new Set<string>();
    const processSet = new Set<string>();
    let maxConfidence: number | null = null;
    let highestSeverity = lead.severity;
    let strongestRelationship = lead.relationshipType;
    let pendingCount = 0;
    let approvedCount = 0;
    let rejectedCount = 0;

    for (const c of sortedClaims) {
      for (const t of c.affectedTeams) teamSet.add(t);
      for (const p of c.affectedProcesses) processSet.add(p);
      if (c.confidence !== null && (maxConfidence === null || c.confidence > maxConfidence)) {
        maxConfidence = c.confidence;
      }
      if ((SEVERITY_ORDER[c.severity] ?? 0) > (SEVERITY_ORDER[highestSeverity] ?? 0)) {
        highestSeverity = c.severity;
      }
      if (
        (RELATIONSHIP_ORDER[c.relationshipType] ?? 0) >
        (RELATIONSHIP_ORDER[strongestRelationship] ?? 0)
      ) {
        strongestRelationship = c.relationshipType;
      }
      if (c.reviewStatus === "approved") approvedCount += 1;
      else if (c.reviewStatus === "rejected") rejectedCount += 1;
      else pendingCount += 1;
    }

    out.push({
      groupKey,
      analysisId: lead.analysisId,
      claimChangeId: lead.claimChangeId,
      affectedDocumentId: lead.affectedDocumentId,
      affectedDocumentFilename: lead.affectedDocumentFilename,
      ...(lead.affectedSource ? { affectedSource: lead.affectedSource } : {}),
      impactClassification: lead.impactClassification,
      impactCategory: lead.impactCategory,
      relationshipType: strongestRelationship,
      highestSeverity,
      maxConfidence,
      affectedTeams: [...teamSet].sort(),
      affectedProcesses: [...processSet].sort(),
      recommendedAction: lead.recommendedAction,
      reason:
        sortedClaims.length === 1
          ? lead.reason
          : `${String(sortedClaims.length)} claims in "${lead.affectedDocumentFilename}" match this remediation group. ${lead.reason}`,
      claimCount: sortedClaims.length,
      pendingCount,
      approvedCount,
      rejectedCount,
      claims: sortedClaims,
    });
  }

  return out.sort((a, b) => {
    const classDiff =
      (CLASSIFICATION_ORDER[b.impactClassification] ?? 0) -
      (CLASSIFICATION_ORDER[a.impactClassification] ?? 0);
    if (classDiff !== 0) return classDiff;
    const sevDiff =
      (SEVERITY_ORDER[b.highestSeverity] ?? 0) - (SEVERITY_ORDER[a.highestSeverity] ?? 0);
    if (sevDiff !== 0) return sevDiff;
    const confDiff = (b.maxConfidence ?? 0) - (a.maxConfidence ?? 0);
    if (confDiff !== 0) return confDiff;
    return a.affectedDocumentFilename.localeCompare(b.affectedDocumentFilename);
  });
}

export function toChangeAnalysisDto(record: ChangeAnalysisDetailRecord): ChangeAnalysisDto {
  const findings = record.findings.map(toImpactFindingDto);
  return {
    id: record.analysis.id,
    organizationId: record.analysis.organizationId,
    logicalDocumentId: record.analysis.logicalDocumentId,
    previousDocumentId: record.analysis.previousDocumentId,
    newDocumentId: record.analysis.newDocumentId,
    previousDocumentFilename: record.previousDocumentFilename,
    newDocumentFilename: record.newDocumentFilename,
    previousVersionNumber: record.previousVersionNumber,
    newVersionNumber: record.newVersionNumber,
    ...(record.previousSource ? { previousSource: record.previousSource } : {}),
    ...(record.newSource ? { newSource: record.newSource } : {}),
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
    findings,
    groupedFindings: groupImpactFindingsByDocument(findings),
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
    organizationId?: string;
    previousDocumentId: string;
    newDocumentId: string;
    force?: boolean;
    runInOrgScope?: <T>(fn: () => Promise<T>) => Promise<T>;
  }): Promise<{ skipped: boolean; analysis: ChangeAnalysisDto }> {
    const withScope = async <T>(fn: () => Promise<T>): Promise<T> =>
      input.runInOrgScope ? input.runInOrgScope(fn) : fn();

    // Commit analysis-generation creation BEFORE enqueueing to pg-boss so workers
    // on a separate connection pool never race ahead of an uncommitted transaction.
    const req = await withScope(() =>
      this.repository.requestComparison({
        previousDocumentId: input.previousDocumentId,
        newDocumentId: input.newDocumentId,
        aiMode: this.aiMode,
        modelName: this.modelName,
        force: input.force ?? false,
      }),
    );
    if (input.organizationId && req.analysis.organizationId !== input.organizationId) {
      throw new AppError(404, "DOCUMENT_NOT_FOUND", "Document not found");
    }

    if (req.alreadyUpToDate) {
      const existing = await withScope(() => this.repository.getAnalysisById(req.analysis.id));
      if (existing) {
        return { skipped: true, analysis: toChangeAnalysisDto(existing) };
      }
    }

    try {
      const bossJobId = await this.changeQueue.enqueue({
        analysisId: req.analysis.id,
        organizationId: req.analysis.organizationId,
        previousDocumentId: input.previousDocumentId,
        newDocumentId: input.newDocumentId,
        analysisGeneration: req.analysis.analysisGeneration,
      });
      if (bossJobId) {
        await withScope(() => this.repository.recordBossJobId(req.analysis.id, bossJobId));
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to dispatch change analysis job";
      await withScope(() =>
        this.repository.markAnalysisEnqueueFailed({
          analysisId: req.analysis.id,
          analysisGeneration: req.analysis.analysisGeneration,
          errorCode: "QUEUE_DISPATCH_FAILED",
          errorCategory: "internal",
          errorMessage: msg,
        }),
      );
    }

    const hydrated = await withScope(() => this.repository.getAnalysisById(req.analysis.id));
    if (!hydrated) {
      throw new Error("Created change analysis not found");
    }
    return { skipped: false, analysis: toChangeAnalysisDto(hydrated) };
  }

  async listAnalyses(filter?: {
    logicalDocumentId?: string;
    organizationId?: string;
  }): Promise<ChangeAnalysisDto[]> {
    const records = await this.repository.listAnalyses(filter);
    return records.map(toChangeAnalysisDto);
  }

  async getAnalysisById(analysisId: string, organizationId?: string): Promise<ChangeAnalysisDto> {
    const record = await this.repository.getAnalysisById(analysisId, organizationId);
    if (!record) {
      throw new AppError(404, "CHANGE_ANALYSIS_NOT_FOUND", "Policy change analysis not found");
    }
    return toChangeAnalysisDto(record);
  }

  async listFindings(
    analysisId: string,
    filter?: ImpactFindingsFilter,
  ): Promise<ImpactFindingDto[]> {
    await this.getAnalysisById(analysisId, filter?.organizationId);
    const records = await this.repository.listFindings(analysisId, filter);
    return records.map(toImpactFindingDto);
  }

  async listAllFindings(
    filter?: ImpactFindingsFilter & { analysisId?: string; limit?: number; offset?: number },
  ): Promise<{ items: ImpactFindingDto[]; total: number }> {
    if (this.repository.listAllFindings) {
      const res = await this.repository.listAllFindings(filter);
      return {
        items: res.items.map(toImpactFindingDto),
        total: res.total,
      };
    }
    if (filter?.analysisId) {
      const items = await this.listFindings(filter.analysisId, filter);
      return { items, total: items.length };
    }
    const analyses = await this.listAnalyses(
      filter?.organizationId ? { organizationId: filter.organizationId } : undefined,
    );
    const all = (
      await Promise.all(analyses.map((a) => this.repository.listFindings(a.id, filter)))
    ).flat();
    return {
      items: all.map(toImpactFindingDto),
      total: all.length,
    };
  }

  async reviewFinding(input: {
    findingId: string;
    decision: "approved" | "rejected";
    reviewerIdentity: string;
    decisionNote?: string;
    idempotencyKey?: string;
    expectedVersion?: number;
    organizationId?: string;
  }): Promise<ImpactFindingDto> {
    const reviewerIdentity = input.reviewerIdentity.trim();
    if (!reviewerIdentity) {
      throw new AppError(
        400,
        "REVIEWER_IDENTITY_REQUIRED",
        "Authenticated reviewer identity is required",
      );
    }
    const trimmedNote = input.decisionNote?.trim();
    const updated = await this.repository.decideFindingReview({
      findingId: input.findingId,
      newStatus: input.decision,
      reviewerIdentity,
      ...(trimmedNote ? { decisionNote: trimmedNote } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
      ...(input.organizationId ? { organizationId: input.organizationId } : {}),
    });
    if (!updated) {
      throw new AppError(404, "IMPACT_FINDING_NOT_FOUND", "Impact finding not found");
    }
    return toImpactFindingDto(updated);
  }

  async getFindingDecisions(
    findingId: string,
    organizationId?: string,
  ): Promise<ImpactReviewDecisionDto[]> {
    const decisions = await this.repository.getFindingDecisions(findingId, organizationId);
    if (!decisions) {
      throw new AppError(404, "IMPACT_FINDING_NOT_FOUND", "Impact finding not found");
    }
    return decisions.map(toImpactDecisionDto);
  }
}
