import type {
  DrizzleKnowledgeRepository,
  KnowledgeEntityDetail,
  KnowledgeEntityWithStats,
  KnowledgeRelationshipWithMeta,
  KnowledgeSearchFilter,
  KnowledgeSearchHit,
  KnowledgeSearchResult,
  KnowledgeSyncStats,
} from "../db/knowledge-repository.js";
import type {
  KnowledgeEntityType,
  KnowledgeRelationType,
  KnowledgeRelationshipStatus,
} from "../db/schema.js";
import type { KnowledgeEmbeddingService } from "../knowledge/embedding-service.js";
import { AppError } from "../middleware/error-handler.js";
import { toClaimDto, type ClaimDto } from "./extraction-service.js";

export interface KnowledgeEntityDto {
  id: string;
  organizationId: string;
  entityType: string;
  canonicalName: string;
  normalizedName: string;
  description: string | null;
  sourceDocumentId: string | null;
  aliases: string[];
  relationshipCount: number;
  createdAt: string;
}

export interface KnowledgeRelationshipDto {
  id: string;
  organizationId: string;
  relationType: string;
  status: string;
  confidence: number | null;
  rationale: string | null;
  sourceEntity: { id: string; entityType: string; canonicalName: string } | null;
  targetEntity: { id: string; entityType: string; canonicalName: string } | null;
  sourceClaimId: string | null;
  sourceClaimStatement: string | null;
  targetClaimId: string | null;
  targetClaimStatement: string | null;
  sourceDocumentId: string | null;
  sourceDocumentFilename: string | null;
  targetDocumentId: string | null;
  targetDocumentFilename: string | null;
  evidenceId: string | null;
  targetEvidenceQuote: string | null;
  provenance: {
    documentId: string | null;
    documentVersionNumber: number | null;
    sectionId: string | null;
    pageNo: number | null;
    verbatimQuote: string | null;
    charStart: number | null;
    charEnd: number | null;
  };
  validFrom: string | null;
  validUntil: string | null;
  observedAt: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  changeAnalysisId: string | null;
  analysisGeneration: number | null;
  sourceSection: string | null;
  targetSection: string | null;
  isHistoricalContext: boolean;
}

export interface KnowledgeSearchItemDto {
  claim: ClaimDto;
  temporalStatus: string;
  validFrom: string | null;
  validUntil: string | null;
  observedAt: string;
  supersededAt: string | null;
  supersededByClaimId: string | null;
  organizationId: string;
  score: number;
  ftsScore: number;
  vectorScore: number;
  entities: KnowledgeSearchHit["entities"];
}

export interface KnowledgeSearchResponseDto {
  items: KnowledgeSearchItemDto[];
  total: number;
  limit: number;
  offset: number;
  mode: "hybrid" | "fts" | "vector";
}

function toEntityDto(item: KnowledgeEntityWithStats): KnowledgeEntityDto {
  return {
    id: item.entity.id,
    organizationId: item.entity.organizationId,
    entityType: item.entity.entityType,
    canonicalName: item.entity.canonicalName,
    normalizedName: item.entity.normalizedName,
    description: item.entity.description,
    sourceDocumentId: item.entity.sourceDocumentId,
    aliases: item.aliases.map((a) => a.alias),
    relationshipCount: item.relationshipCount,
    createdAt: item.entity.createdAt.toISOString(),
  };
}

function toRelationshipDto(item: KnowledgeRelationshipWithMeta): KnowledgeRelationshipDto {
  const rel = item.relationship;
  return {
    id: rel.id,
    organizationId: rel.organizationId,
    relationType: rel.relationType,
    status: rel.status,
    confidence: rel.confidence,
    rationale: rel.rationale,
    sourceEntity: item.sourceEntity
      ? {
          id: item.sourceEntity.id,
          entityType: item.sourceEntity.entityType,
          canonicalName: item.sourceEntity.canonicalName,
        }
      : null,
    targetEntity: item.targetEntity
      ? {
          id: item.targetEntity.id,
          entityType: item.targetEntity.entityType,
          canonicalName: item.targetEntity.canonicalName,
        }
      : null,
    sourceClaimId: rel.sourceClaimId,
    sourceClaimStatement: item.sourceClaimStatement,
    targetClaimId: rel.targetClaimId,
    targetClaimStatement: item.targetClaimStatement,
    sourceDocumentId: rel.sourceDocumentId,
    sourceDocumentFilename: item.sourceDocumentFilename,
    targetDocumentId: rel.targetDocumentId,
    targetDocumentFilename: item.targetDocumentFilename,
    evidenceId: rel.evidenceId,
    targetEvidenceQuote: item.targetEvidenceQuote,
    provenance: {
      documentId: rel.documentId,
      documentVersionNumber: rel.documentVersionNumber,
      sectionId: rel.sectionId,
      pageNo: rel.pageNo,
      verbatimQuote: rel.verbatimQuote,
      charStart: rel.charStart,
      charEnd: rel.charEnd,
    },
    validFrom: rel.validFrom ? rel.validFrom.toISOString() : null,
    validUntil: rel.validUntil ? rel.validUntil.toISOString() : null,
    observedAt: rel.observedAt.toISOString(),
    reviewedBy: rel.reviewedBy,
    reviewedAt: rel.reviewedAt ? rel.reviewedAt.toISOString() : null,
    createdAt: rel.createdAt.toISOString(),
    changeAnalysisId: rel.changeAnalysisId ?? null,
    analysisGeneration: item.analysisGeneration ?? null,
    sourceSection: item.sourceSection ?? null,
    targetSection: item.targetSection ?? null,
    isHistoricalContext: item.isHistoricalContext ?? false,
  };
}

export class KnowledgeService {
  private readonly repository: DrizzleKnowledgeRepository;
  private readonly embeddingService: KnowledgeEmbeddingService;

  constructor(deps: {
    repository: DrizzleKnowledgeRepository;
    embeddingService: KnowledgeEmbeddingService;
  }) {
    this.repository = deps.repository;
    this.embeddingService = deps.embeddingService;
  }

  async searchKnowledge(filter: KnowledgeSearchFilter): Promise<KnowledgeSearchResponseDto> {
    const result: KnowledgeSearchResult = await this.repository.searchKnowledge(
      filter,
      this.embeddingService,
    );
    return {
      items: result.items.map((hit) => ({
        claim: toClaimDto(hit.claim),
        temporalStatus: hit.temporalStatus,
        validFrom: hit.validFrom,
        validUntil: hit.validUntil,
        observedAt: hit.observedAt,
        supersededAt: hit.supersededAt,
        supersededByClaimId: hit.supersededByClaimId,
        organizationId: hit.organizationId,
        score: hit.score,
        ftsScore: hit.ftsScore,
        vectorScore: hit.vectorScore,
        entities: hit.entities,
      })),
      total: result.total,
      limit: result.limit,
      offset: result.offset,
      mode: result.mode,
    };
  }

  async listEntities(filter?: {
    organizationId?: string;
    entityType?: KnowledgeEntityType;
    query?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: KnowledgeEntityDto[]; total: number }> {
    const res = await this.repository.listEntities(filter);
    return {
      items: res.items.map(toEntityDto),
      total: res.total,
    };
  }

  async getEntityById(
    entityId: string,
    organizationId?: string,
  ): Promise<{
    entity: KnowledgeEntityDto;
    relationships: KnowledgeRelationshipDto[];
  }> {
    const detail: KnowledgeEntityDetail | null = await this.repository.getEntityById(entityId);
    if (!detail || (organizationId && detail.entity.organizationId !== organizationId)) {
      throw new AppError(404, "ENTITY_NOT_FOUND", "Organizational entity not found");
    }
    return {
      entity: toEntityDto({
        entity: detail.entity,
        aliases: detail.aliases,
        relationshipCount: detail.relationships.length,
      }),
      relationships: detail.relationships.map(toRelationshipDto),
    };
  }

  async listRelationships(filter?: {
    organizationId?: string;
    relationType?: KnowledgeRelationType;
    status?: KnowledgeRelationshipStatus;
    documentId?: string;
    claimId?: string;
    entityId?: string;
    analysisId?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: KnowledgeRelationshipDto[]; total: number }> {
    const res = await this.repository.listRelationships(filter);
    return {
      items: res.items.map(toRelationshipDto),
      total: res.total,
    };
  }

  async reviewRelationship(input: {
    relationshipId: string;
    decision: "confirmed" | "rejected";
    reviewerIdentity: string;
    organizationId?: string;
  }): Promise<KnowledgeRelationshipDto> {
    const reviewerIdentity = input.reviewerIdentity.trim();
    if (!reviewerIdentity) {
      throw new AppError(
        400,
        "REVIEWER_IDENTITY_REQUIRED",
        "Authenticated reviewer identity is required",
      );
    }
    const updated = await this.repository.decideRelationshipReview({
      relationshipId: input.relationshipId,
      newStatus: input.decision,
      reviewerIdentity,
    });
    if (
      !updated ||
      (input.organizationId && updated.relationship.organizationId !== input.organizationId)
    ) {
      throw new AppError(404, "RELATIONSHIP_NOT_FOUND", "Knowledge relationship not found");
    }
    return toRelationshipDto(updated);
  }

  async syncDocumentKnowledge(input: {
    documentId: string;
    extractionRunId?: string;
  }): Promise<KnowledgeSyncStats> {
    return this.repository.materializeDocumentKnowledge({
      documentId: input.documentId,
      extractionRunId: input.extractionRunId,
      embeddingService: this.embeddingService,
    });
  }

  async syncEmbeddings(input?: {
    organizationId?: string;
    documentId?: string;
    limit?: number;
  }): Promise<{ generated: number; skippedUnchanged: number }> {
    return this.repository.syncMissingEmbeddings({
      embeddingService: this.embeddingService,
      ...input,
    });
  }

  async scanContradictions(
    organizationId?: string,
  ): Promise<{ detected: number; inserted: number }> {
    return this.repository.detectAndPersistOrganizationContradictions({
      organizationId,
    });
  }
}
