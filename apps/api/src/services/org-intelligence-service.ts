import type {
  DrizzleOrgIntelligenceRepository,
  OrgDashboardSummary,
  OrgEntityDetailRecord,
  ResolutionCandidateWithEntities,
} from "../db/org-intelligence-repository.js";
import type {
  EntityResolutionCandidateRow,
  EntityResolutionStatus,
  GovernanceFindingRow,
  GovernanceFindingStatus,
  GovernanceFindingType,
  KnowledgeEntityAliasRow,
  KnowledgeEntityRow,
  KnowledgeEntityType,
  KnowledgeEntityVerificationStatus,
  KnowledgeRelationType,
  KnowledgeRelationshipReviewEventRow,
  KnowledgeRelationshipRow,
  KnowledgeRelationshipStatus,
} from "../db/schema.js";
import type {
  DependencyDirection,
  DependencyTraversalResult,
} from "../knowledge/dependency-engine.js";
import { AppError } from "../middleware/error-handler.js";

export type LifecycleLabel = "CANDIDATE" | "VERIFIED" | "REJECTED" | "SUPERSEDED";

export function toLifecycleLabel(status: string): LifecycleLabel {
  if (status === "confirmed" || status === "verified") return "VERIFIED";
  if (status === "rejected") return "REJECTED";
  if (status === "superseded") return "SUPERSEDED";
  return "CANDIDATE";
}

export class OrgIntelligenceService {
  private readonly repository: DrizzleOrgIntelligenceRepository;

  constructor(repository: DrizzleOrgIntelligenceRepository) {
    this.repository = repository;
  }

  async getDashboardSummary(organizationId: string): Promise<OrgDashboardSummary> {
    return this.repository.getDashboardSummary(organizationId);
  }

  async listEntities(input: {
    organizationId: string;
    entityType?: KnowledgeEntityType;
    query?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: KnowledgeEntityRow[]; total: number }> {
    return this.repository.listEntitiesForExplorer(input);
  }

  async createEntity(input: {
    organizationId: string;
    entityType: KnowledgeEntityType;
    canonicalName: string;
    description?: string | null;
    aliases?: string[];
    sourceDocumentId?: string | null;
    sourceReferences?: string[];
    confidence?: number | null;
    verificationStatus?: KnowledgeEntityVerificationStatus;
    validFrom?: Date | null;
    validUntil?: Date | null;
  }): Promise<{ entity: KnowledgeEntityRow; aliases: KnowledgeEntityAliasRow[] }> {
    return this.repository.createEntity(input);
  }

  async updateEntity(input: {
    organizationId: string;
    entityId: string;
    canonicalName?: string;
    description?: string | null;
    verificationStatus?: KnowledgeEntityVerificationStatus;
    confidence?: number | null;
    validFrom?: Date | null;
    validUntil?: Date | null;
    aliasesToAdd?: string[];
  }): Promise<KnowledgeEntityRow> {
    const updated = await this.repository.updateEntity(input);
    if (!updated) {
      throw new AppError(404, "ENTITY_NOT_FOUND", "Organizational entity not found");
    }
    return updated;
  }

  async getEntityDetail(input: {
    organizationId: string;
    entityId: string;
    maxDepth?: number;
    includeUnverified?: boolean;
    asOfDate?: Date | null;
  }): Promise<OrgEntityDetailRecord> {
    const detail = await this.repository.getEntityDetail(input);
    if (!detail) {
      throw new AppError(404, "ENTITY_NOT_FOUND", "Organizational entity not found");
    }
    return detail;
  }

  async createRelationship(input: {
    organizationId: string;
    relationType: KnowledgeRelationType;
    sourceEntityId: string;
    targetEntityId: string;
    sourceDocumentId?: string | null;
    verbatimQuote?: string | null;
    rationale?: string | null;
    confidence?: number | null;
    status?: KnowledgeRelationshipStatus;
    validFrom?: Date | null;
    validUntil?: Date | null;
    reviewerIdentity?: string | null;
  }): Promise<KnowledgeRelationshipRow> {
    if (input.sourceEntityId === input.targetEntityId) {
      throw new AppError(
        400,
        "SELF_RELATIONSHIP_INVALID",
        "Source and target entities must be distinct",
      );
    }
    return this.repository.createEntityRelationship(input);
  }

  async discoverDependencies(input: {
    organizationId: string;
    rootEntityId: string;
    direction?: DependencyDirection;
    maxDepth?: number;
    maxPaths?: number;
    relationTypes?: KnowledgeRelationType[];
    includeUnverified?: boolean;
    asOfDate?: Date | null;
  }): Promise<DependencyTraversalResult> {
    const result = await this.repository.discoverDependencies(input);
    if (!result) {
      throw new AppError(404, "ENTITY_NOT_FOUND", "Organizational entity not found");
    }
    return result;
  }

  async scanEntityResolution(organizationId: string): Promise<{
    detected: number;
    inserted: number;
  }> {
    return this.repository.scanEntityResolutionCandidates(organizationId);
  }

  async listResolutionCandidates(input: {
    organizationId: string;
    status?: EntityResolutionStatus;
  }): Promise<ResolutionCandidateWithEntities[]> {
    return this.repository.listResolutionCandidates(input);
  }

  async reviewResolutionCandidate(input: {
    organizationId: string;
    candidateId: string;
    decision: "approved" | "rejected";
    reviewerIdentity: string;
    comment?: string | null;
  }): Promise<EntityResolutionCandidateRow> {
    const updated = await this.repository.reviewResolutionCandidate(input);
    if (!updated) {
      throw new AppError(
        404,
        "RESOLUTION_CANDIDATE_NOT_FOUND",
        "Entity resolution candidate not found",
      );
    }
    return updated;
  }

  async runGovernanceScan(organizationId: string): Promise<{
    detected: number;
    inserted: number;
  }> {
    return this.repository.runGovernanceScan(organizationId);
  }

  async listGovernanceFindings(input: {
    organizationId: string;
    findingType?: GovernanceFindingType;
    status?: GovernanceFindingStatus;
    limit?: number;
    offset?: number;
  }): Promise<{ items: GovernanceFindingRow[]; total: number }> {
    return this.repository.listGovernanceFindings(input);
  }

  async reviewGovernanceFinding(input: {
    organizationId: string;
    findingId: string;
    status: GovernanceFindingStatus;
    reviewerIdentity: string;
    comment?: string | null;
  }): Promise<GovernanceFindingRow> {
    const updated = await this.repository.reviewGovernanceFinding(input);
    if (!updated) {
      throw new AppError(404, "GOVERNANCE_FINDING_NOT_FOUND", "Governance finding not found");
    }
    return updated;
  }

  async reviewRelationship(input: {
    organizationId: string;
    relationshipId: string;
    action: "approve" | "reject" | "supersede" | "correct";
    reviewerIdentity: string;
    comment?: string | null;
    relationType?: KnowledgeRelationType;
    rationale?: string | null;
  }): Promise<{
    relationship: KnowledgeRelationshipRow & { lifecycleLabel: LifecycleLabel };
    event: KnowledgeRelationshipReviewEventRow;
  }> {
    const newStatus: KnowledgeRelationshipStatus =
      input.action === "approve"
        ? "confirmed"
        : input.action === "reject"
          ? "rejected"
          : input.action === "supersede"
            ? "superseded"
            : "confirmed";

    const result = await this.repository.reviewRelationshipWithAudit({
      organizationId: input.organizationId,
      relationshipId: input.relationshipId,
      action: input.action,
      newStatus,
      reviewerIdentity: input.reviewerIdentity,
      comment: input.comment ?? null,
      ...(input.relationType ? { relationType: input.relationType } : {}),
      ...(input.rationale !== undefined ? { rationale: input.rationale } : {}),
    });
    if (!result) {
      throw new AppError(404, "RELATIONSHIP_NOT_FOUND", "Organizational relationship not found");
    }
    return {
      relationship: {
        ...result.relationship,
        lifecycleLabel: toLifecycleLabel(result.relationship.status),
      },
      event: result.event,
    };
  }

  async listRelationshipReviewEvents(input: {
    organizationId: string;
    relationshipId: string;
  }): Promise<KnowledgeRelationshipReviewEventRow[]> {
    return this.repository.listRelationshipReviewEvents(input);
  }
}
