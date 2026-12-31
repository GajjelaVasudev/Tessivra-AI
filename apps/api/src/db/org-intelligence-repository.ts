import crypto from "node:crypto";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import type { AppDatabase } from "./client.js";
import {
  changeAnalyses,
  documents,
  entityResolutionCandidates,
  governanceFindings,
  impactFindings,
  knowledgeEntities,
  knowledgeEntityAliases,
  knowledgeRelationshipReviewEvents,
  knowledgeRelationships,
  type EntityResolutionCandidateRow,
  type EntityResolutionStatus,
  type GovernanceFindingRow,
  type GovernanceFindingStatus,
  type GovernanceFindingType,
  type KnowledgeEntityAliasRow,
  type KnowledgeEntityRow,
  type KnowledgeEntityType,
  type KnowledgeEntityVerificationStatus,
  type KnowledgeRelationType,
  type KnowledgeRelationshipReviewEventRow,
  type KnowledgeRelationshipRow,
  type KnowledgeRelationshipStatus,
} from "./schema.js";
import {
  detectDuplicateEntityCandidates,
  normalizeOrgEntityName,
} from "../knowledge/entity-resolution.js";
import {
  traverseOrganizationalDependencies,
  type DependencyDirection,
  type DependencyTraversalResult,
} from "../knowledge/dependency-engine.js";
import { detectGovernanceFindings } from "../knowledge/governance-engine.js";

export interface OrgDashboardSummary {
  totalEntities: number;
  entitiesByType: Record<string, number>;
  verifiedRelationships: number;
  unverifiedRelationships: number;
  rejectedRelationships: number;
  supersededRelationships: number;
  departmentsCount: number;
  teamsCount: number;
  policiesCount: number;
  processesCount: number;
  workflowsCount: number;
  systemsCount: number;
  peopleCount: number;
  rolesCount: number;
  openGovernanceGaps: number;
  pendingEntityResolutions: number;
  recentChanges: Array<{
    id: string;
    analysisGeneration: number;
    executionStatus: string;
    findingsCount: number | null;
    contradictionsCount: number | null;
    createdAt: string;
  }>;
}

export interface OrgEntityDetailRecord {
  entity: KnowledgeEntityRow;
  aliases: KnowledgeEntityAliasRow[];
  relationships: Array<{
    relationship: KnowledgeRelationshipRow;
    sourceEntity: KnowledgeEntityRow | null;
    targetEntity: KnowledgeEntityRow | null;
    sourceDocumentFilename: string | null;
    targetDocumentFilename: string | null;
    reviewEvents: KnowledgeRelationshipReviewEventRow[];
  }>;
  owners: KnowledgeEntityRow[];
  dependencies: DependencyTraversalResult;
}

export interface ResolutionCandidateWithEntities {
  candidate: EntityResolutionCandidateRow;
  canonicalEntity: KnowledgeEntityRow | null;
  duplicateEntity: KnowledgeEntityRow | null;
}

function buildManualRelationshipFingerprint(input: {
  organizationId: string;
  relationType: string;
  sourceEntityId: string;
  targetEntityId: string;
}): string {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        organizationId: input.organizationId,
        relationType: input.relationType,
        sourceEntityId: input.sourceEntityId,
        targetEntityId: input.targetEntityId,
        kind: "org_entity_edge",
      }),
    )
    .digest("hex");
}

export class DrizzleOrgIntelligenceRepository {
  private readonly db: AppDatabase;

  constructor(db: AppDatabase) {
    this.db = db;
  }

  async getDashboardSummary(organizationId: string): Promise<OrgDashboardSummary> {
    const [entities, relationships, govRows, resRows, analyses] = await Promise.all([
      this.db
        .select()
        .from(knowledgeEntities)
        .where(eq(knowledgeEntities.organizationId, organizationId)),
      this.db
        .select()
        .from(knowledgeRelationships)
        .where(eq(knowledgeRelationships.organizationId, organizationId)),
      this.db
        .select({ status: governanceFindings.reviewStatus })
        .from(governanceFindings)
        .where(eq(governanceFindings.organizationId, organizationId)),
      this.db
        .select({ status: entityResolutionCandidates.status })
        .from(entityResolutionCandidates)
        .where(eq(entityResolutionCandidates.organizationId, organizationId)),
      this.db
        .select({
          id: changeAnalyses.id,
          analysisGeneration: changeAnalyses.analysisGeneration,
          executionStatus: changeAnalyses.executionStatus,
          findingsCount: changeAnalyses.findingsCount,
          contradictionsCount: changeAnalyses.contradictionsCount,
          createdAt: changeAnalyses.createdAt,
        })
        .from(changeAnalyses)
        .where(eq(changeAnalyses.organizationId, organizationId))
        .orderBy(desc(changeAnalyses.createdAt))
        .limit(5),
    ]);

    const entitiesByType: Record<string, number> = {};
    for (const e of entities) {
      if (e.verificationStatus === "rejected" || e.verificationStatus === "superseded") continue;
      entitiesByType[e.entityType] = (entitiesByType[e.entityType] ?? 0) + 1;
    }

    let verifiedRelationships = 0;
    let unverifiedRelationships = 0;
    let rejectedRelationships = 0;
    let supersededRelationships = 0;

    for (const r of relationships) {
      if (r.status === "confirmed") verifiedRelationships += 1;
      else if (r.status === "proposed") unverifiedRelationships += 1;
      else if (r.status === "rejected") rejectedRelationships += 1;
      else if (r.status === "superseded") supersededRelationships += 1;
    }

    const activeTotal = Object.values(entitiesByType).reduce((sum, n) => sum + n, 0);

    return {
      totalEntities: activeTotal,
      entitiesByType,
      verifiedRelationships,
      unverifiedRelationships,
      rejectedRelationships,
      supersededRelationships,
      departmentsCount: entitiesByType.department ?? 0,
      teamsCount: entitiesByType.team ?? 0,
      policiesCount: entitiesByType.policy ?? 0,
      processesCount: entitiesByType.process ?? 0,
      workflowsCount: entitiesByType.workflow ?? 0,
      systemsCount: entitiesByType.system_application ?? 0,
      peopleCount: entitiesByType.person ?? 0,
      rolesCount: entitiesByType.role ?? 0,
      openGovernanceGaps: govRows.filter(
        (g) => g.status === "proposed" || g.status === "acknowledged",
      ).length,
      pendingEntityResolutions: resRows.filter((c) => c.status === "candidate").length,
      recentChanges: analyses.map((a) => ({
        ...a,
        createdAt: a.createdAt.toISOString(),
      })),
    };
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
    const normalizedName = normalizeOrgEntityName(input.canonicalName);
    return this.db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(knowledgeEntities)
        .values({
          organizationId: input.organizationId,
          entityType: input.entityType,
          canonicalName: input.canonicalName.trim(),
          normalizedName,
          description: input.description ?? null,
          sourceDocumentId: input.sourceDocumentId ?? null,
          sourceReferences: input.sourceReferences ?? [],
          confidence: input.confidence ?? null,
          verificationStatus: input.verificationStatus ?? "candidate",
          validFrom: input.validFrom ?? null,
          validUntil: input.validUntil ?? null,
        })
        .returning();

      if (!inserted) {
        throw new Error("Failed to insert organizational entity");
      }

      const aliasValues = new Set<string>([input.canonicalName.trim(), ...(input.aliases ?? [])]);
      const toInsert = [...aliasValues]
        .map((a) => ({ alias: a.trim(), normalizedAlias: normalizeOrgEntityName(a) }))
        .filter((a) => a.alias.length > 0 && a.normalizedAlias.length > 0);

      if (toInsert.length > 0) {
        await tx
          .insert(knowledgeEntityAliases)
          .values(
            toInsert.map((a) => ({
              organizationId: input.organizationId,
              entityId: inserted.id,
              alias: a.alias,
              normalizedAlias: a.normalizedAlias,
              source: "manual",
            })),
          )
          .onConflictDoNothing();
      }

      const aliases = await tx
        .select()
        .from(knowledgeEntityAliases)
        .where(
          and(
            eq(knowledgeEntityAliases.organizationId, input.organizationId),
            eq(knowledgeEntityAliases.entityId, inserted.id),
          ),
        );

      return { entity: inserted, aliases };
    });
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
  }): Promise<KnowledgeEntityRow | null> {
    return this.db.transaction(async (tx) => {
      const updates: Partial<typeof knowledgeEntities.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (input.canonicalName !== undefined) {
        updates.canonicalName = input.canonicalName.trim();
        updates.normalizedName = normalizeOrgEntityName(input.canonicalName);
      }
      if (input.description !== undefined) updates.description = input.description;
      if (input.verificationStatus !== undefined) {
        updates.verificationStatus = input.verificationStatus;
      }
      if (input.confidence !== undefined) updates.confidence = input.confidence;
      if (input.validFrom !== undefined) updates.validFrom = input.validFrom;
      if (input.validUntil !== undefined) updates.validUntil = input.validUntil;

      const [updated] = await tx
        .update(knowledgeEntities)
        .set(updates)
        .where(
          and(
            eq(knowledgeEntities.organizationId, input.organizationId),
            eq(knowledgeEntities.id, input.entityId),
          ),
        )
        .returning();

      if (!updated) return null;

      if (input.aliasesToAdd && input.aliasesToAdd.length > 0) {
        const toInsert = input.aliasesToAdd
          .map((a) => ({ alias: a.trim(), normalizedAlias: normalizeOrgEntityName(a) }))
          .filter((a) => a.alias.length > 0 && a.normalizedAlias.length > 0);
        if (toInsert.length > 0) {
          await tx
            .insert(knowledgeEntityAliases)
            .values(
              toInsert.map((a) => ({
                organizationId: input.organizationId,
                entityId: updated.id,
                alias: a.alias,
                normalizedAlias: a.normalizedAlias,
                source: "manual",
              })),
            )
            .onConflictDoNothing();
        }
      }

      return updated;
    });
  }

  async createEntityRelationship(input: {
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
    const fp = buildManualRelationshipFingerprint({
      organizationId: input.organizationId,
      relationType: input.relationType,
      sourceEntityId: input.sourceEntityId,
      targetEntityId: input.targetEntityId,
    });

    const status = input.status ?? "proposed";
    const [inserted] = await this.db
      .insert(knowledgeRelationships)
      .values({
        organizationId: input.organizationId,
        relationType: input.relationType,
        sourceEntityId: input.sourceEntityId,
        targetEntityId: input.targetEntityId,
        sourceDocumentId: input.sourceDocumentId ?? null,
        documentId: input.sourceDocumentId ?? null,
        verbatimQuote: input.verbatimQuote ?? null,
        rationale: input.rationale ?? null,
        confidence: input.confidence ?? 0.85,
        status,
        validFrom: input.validFrom ?? null,
        validUntil: input.validUntil ?? null,
        relationshipFingerprint: fp,
        reviewedBy: status === "confirmed" ? (input.reviewerIdentity ?? null) : null,
        reviewedAt: status === "confirmed" ? new Date() : null,
      })
      .onConflictDoNothing({
        target: [
          knowledgeRelationships.organizationId,
          knowledgeRelationships.relationshipFingerprint,
        ],
      })
      .returning();

    if (inserted) return inserted;

    const [existing] = await this.db
      .select()
      .from(knowledgeRelationships)
      .where(
        and(
          eq(knowledgeRelationships.organizationId, input.organizationId),
          eq(knowledgeRelationships.relationshipFingerprint, fp),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new Error("Failed to create or fetch organizational relationship");
    }
    return existing;
  }

  async getEntityDetail(input: {
    organizationId: string;
    entityId: string;
    maxDepth?: number;
    includeUnverified?: boolean;
    asOfDate?: Date | null;
  }): Promise<OrgEntityDetailRecord | null> {
    const [entity] = await this.db
      .select()
      .from(knowledgeEntities)
      .where(
        and(
          eq(knowledgeEntities.organizationId, input.organizationId),
          eq(knowledgeEntities.id, input.entityId),
        ),
      )
      .limit(1);
    if (!entity) return null;

    const [aliases, allEntities, allRelationships] = await Promise.all([
      this.db
        .select()
        .from(knowledgeEntityAliases)
        .where(
          and(
            eq(knowledgeEntityAliases.organizationId, input.organizationId),
            eq(knowledgeEntityAliases.entityId, entity.id),
          ),
        ),
      this.db
        .select()
        .from(knowledgeEntities)
        .where(eq(knowledgeEntities.organizationId, input.organizationId)),
      this.db
        .select()
        .from(knowledgeRelationships)
        .where(eq(knowledgeRelationships.organizationId, input.organizationId)),
    ]);

    const directRels = allRelationships.filter(
      (r) => r.sourceEntityId === entity.id || r.targetEntityId === entity.id,
    );
    const relIds = directRels.map((r) => r.id);
    const docIds = new Set<string>();
    for (const r of directRels) {
      if (r.sourceDocumentId) docIds.add(r.sourceDocumentId);
      if (r.targetDocumentId) docIds.add(r.targetDocumentId);
    }

    const [docRows, reviewEventRows] = await Promise.all([
      docIds.size > 0
        ? this.db
            .select({ id: documents.id, filename: documents.filename })
            .from(documents)
            .where(
              and(
                eq(documents.organizationId, input.organizationId),
                inArray(documents.id, [...docIds]),
              ),
            )
        : [],
      relIds.length > 0
        ? this.db
            .select()
            .from(knowledgeRelationshipReviewEvents)
            .where(
              and(
                eq(knowledgeRelationshipReviewEvents.organizationId, input.organizationId),
                inArray(knowledgeRelationshipReviewEvents.relationshipId, relIds),
              ),
            )
            .orderBy(desc(knowledgeRelationshipReviewEvents.createdAt))
        : [],
    ]);

    const entityById = new Map(allEntities.map((e) => [e.id, e]));
    const docMap = new Map(docRows.map((d) => [d.id, d.filename]));
    const eventsByRel = new Map<string, KnowledgeRelationshipReviewEventRow[]>();
    for (const ev of reviewEventRows) {
      const list = eventsByRel.get(ev.relationshipId) ?? [];
      list.push(ev);
      eventsByRel.set(ev.relationshipId, list);
    }

    const ownerIds = new Set<string>();
    for (const r of directRels) {
      if (r.status === "rejected" || r.status === "superseded") continue;
      if (r.relationType === "owned_by" && r.sourceEntityId === entity.id && r.targetEntityId) {
        ownerIds.add(r.targetEntityId);
      } else if (r.relationType === "owns" && r.targetEntityId === entity.id && r.sourceEntityId) {
        ownerIds.add(r.sourceEntityId);
      }
    }

    const dependencies = traverseOrganizationalDependencies({
      organizationId: input.organizationId,
      rootEntityId: entity.id,
      entities: allEntities,
      relationships: allRelationships,
      direction: "downstream",
      maxDepth: input.maxDepth ?? 4,
      includeUnverified: input.includeUnverified ?? true,
      ...(input.asOfDate ? { asOfDate: input.asOfDate } : {}),
    });

    return {
      entity,
      aliases,
      relationships: directRels.map((relationship) => ({
        relationship,
        sourceEntity: relationship.sourceEntityId
          ? (entityById.get(relationship.sourceEntityId) ?? null)
          : null,
        targetEntity: relationship.targetEntityId
          ? (entityById.get(relationship.targetEntityId) ?? null)
          : null,
        sourceDocumentFilename: relationship.sourceDocumentId
          ? (docMap.get(relationship.sourceDocumentId) ?? null)
          : null,
        targetDocumentFilename: relationship.targetDocumentId
          ? (docMap.get(relationship.targetDocumentId) ?? null)
          : null,
        reviewEvents: eventsByRel.get(relationship.id) ?? [],
      })),
      owners: [...ownerIds]
        .map((id) => entityById.get(id))
        .filter((e): e is KnowledgeEntityRow => Boolean(e)),
      dependencies,
    };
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
  }): Promise<DependencyTraversalResult | null> {
    const [entities, relationships] = await Promise.all([
      this.db
        .select()
        .from(knowledgeEntities)
        .where(eq(knowledgeEntities.organizationId, input.organizationId)),
      this.db
        .select()
        .from(knowledgeRelationships)
        .where(eq(knowledgeRelationships.organizationId, input.organizationId)),
    ]);

    if (!entities.some((e) => e.id === input.rootEntityId)) {
      return null;
    }

    return traverseOrganizationalDependencies({
      organizationId: input.organizationId,
      rootEntityId: input.rootEntityId,
      entities,
      relationships,
      ...(input.direction ? { direction: input.direction } : {}),
      ...(input.maxDepth !== undefined ? { maxDepth: input.maxDepth } : {}),
      ...(input.maxPaths !== undefined ? { maxPaths: input.maxPaths } : {}),
      ...(input.relationTypes ? { relationTypes: input.relationTypes } : {}),
      ...(input.includeUnverified !== undefined
        ? { includeUnverified: input.includeUnverified }
        : {}),
      ...(input.asOfDate !== undefined ? { asOfDate: input.asOfDate } : {}),
    });
  }

  async scanEntityResolutionCandidates(organizationId: string): Promise<{
    detected: number;
    inserted: number;
  }> {
    const [entities, aliases] = await Promise.all([
      this.db
        .select()
        .from(knowledgeEntities)
        .where(eq(knowledgeEntities.organizationId, organizationId)),
      this.db
        .select()
        .from(knowledgeEntityAliases)
        .where(eq(knowledgeEntityAliases.organizationId, organizationId)),
    ]);

    const candidates = detectDuplicateEntityCandidates({ organizationId, entities, aliases });
    let inserted = 0;

    for (const cand of candidates) {
      const rows = await this.db
        .insert(entityResolutionCandidates)
        .values({
          organizationId,
          canonicalEntityId: cand.canonicalEntityId,
          duplicateEntityId: cand.duplicateEntityId,
          matchReason: cand.matchReason,
          confidence: cand.confidence,
          status: "candidate",
        })
        .onConflictDoNothing({
          target: [
            entityResolutionCandidates.organizationId,
            entityResolutionCandidates.canonicalEntityId,
            entityResolutionCandidates.duplicateEntityId,
          ],
        })
        .returning({ id: entityResolutionCandidates.id });
      inserted += rows.length;
    }

    return { detected: candidates.length, inserted };
  }

  async listResolutionCandidates(input: {
    organizationId: string;
    status?: EntityResolutionStatus;
  }): Promise<ResolutionCandidateWithEntities[]> {
    const conditions = [eq(entityResolutionCandidates.organizationId, input.organizationId)];
    if (input.status) {
      conditions.push(eq(entityResolutionCandidates.status, input.status));
    }

    const rows = await this.db
      .select()
      .from(entityResolutionCandidates)
      .where(and(...conditions))
      .orderBy(desc(entityResolutionCandidates.confidence));

    if (rows.length === 0) return [];
    const entityIds = new Set<string>();
    for (const r of rows) {
      entityIds.add(r.canonicalEntityId);
      entityIds.add(r.duplicateEntityId);
    }

    const entRows = await this.db
      .select()
      .from(knowledgeEntities)
      .where(
        and(
          eq(knowledgeEntities.organizationId, input.organizationId),
          inArray(knowledgeEntities.id, [...entityIds]),
        ),
      );
    const entMap = new Map(entRows.map((e) => [e.id, e]));

    return rows.map((candidate) => ({
      candidate,
      canonicalEntity: entMap.get(candidate.canonicalEntityId) ?? null,
      duplicateEntity: entMap.get(candidate.duplicateEntityId) ?? null,
    }));
  }

  async reviewResolutionCandidate(input: {
    organizationId: string;
    candidateId: string;
    decision: "approved" | "rejected";
    reviewerIdentity: string;
    comment?: string | null;
  }): Promise<EntityResolutionCandidateRow | null> {
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(entityResolutionCandidates)
        .where(
          and(
            eq(entityResolutionCandidates.organizationId, input.organizationId),
            eq(entityResolutionCandidates.id, input.candidateId),
          ),
        )
        .limit(1);
      if (!existing) return null;

      const now = new Date();
      const [updated] = await tx
        .update(entityResolutionCandidates)
        .set({
          status: input.decision,
          reviewComment: input.comment ?? null,
          reviewedBy: input.reviewerIdentity,
          reviewedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(entityResolutionCandidates.organizationId, input.organizationId),
            eq(entityResolutionCandidates.id, input.candidateId),
          ),
        )
        .returning();

      if (input.decision === "approved") {
        // Non-destructive merge: mark duplicate as superseded and preserve its name as an alias of canonical
        const [dupEntity] = await tx
          .select()
          .from(knowledgeEntities)
          .where(
            and(
              eq(knowledgeEntities.organizationId, input.organizationId),
              eq(knowledgeEntities.id, existing.duplicateEntityId),
            ),
          )
          .limit(1);

        if (dupEntity) {
          await tx
            .insert(knowledgeEntityAliases)
            .values({
              organizationId: input.organizationId,
              entityId: existing.canonicalEntityId,
              alias: dupEntity.canonicalName,
              normalizedAlias: normalizeOrgEntityName(dupEntity.canonicalName),
              source: "manual",
            })
            .onConflictDoNothing();

          await tx
            .update(knowledgeEntities)
            .set({
              verificationStatus: "superseded",
              validUntil: now,
              updatedAt: now,
            })
            .where(
              and(
                eq(knowledgeEntities.organizationId, input.organizationId),
                eq(knowledgeEntities.id, existing.duplicateEntityId),
              ),
            );
        }
      }

      return updated ?? null;
    });
  }

  async runGovernanceScan(organizationId: string): Promise<{
    detected: number;
    inserted: number;
  }> {
    const [entities, relationships, impacts] = await Promise.all([
      this.db
        .select()
        .from(knowledgeEntities)
        .where(eq(knowledgeEntities.organizationId, organizationId)),
      this.db
        .select()
        .from(knowledgeRelationships)
        .where(eq(knowledgeRelationships.organizationId, organizationId)),
      this.db
        .select()
        .from(impactFindings)
        .where(eq(impactFindings.organizationId, organizationId)),
    ]);

    const detected = detectGovernanceFindings({
      organizationId,
      entities,
      relationships,
      impactFindings: impacts,
    });

    let inserted = 0;
    for (const item of detected) {
      const rows = await this.db
        .insert(governanceFindings)
        .values({
          organizationId,
          findingType: item.findingType,
          entityId: item.entityId,
          documentId: item.documentId,
          relationshipId: item.relationshipId,
          explanation: item.explanation,
          evidenceSnapshot: item.evidenceSnapshot,
          confidence: item.confidence,
          severity: item.severity,
          suggestedRemediation: item.suggestedRemediation,
          reviewStatus: "proposed",
          findingFingerprint: item.findingFingerprint,
        })
        .onConflictDoNothing({
          target: [governanceFindings.organizationId, governanceFindings.findingFingerprint],
        })
        .returning({ id: governanceFindings.id });
      inserted += rows.length;
    }

    return { detected: detected.length, inserted };
  }

  async listGovernanceFindings(input: {
    organizationId: string;
    findingType?: GovernanceFindingType;
    status?: GovernanceFindingStatus;
    limit?: number;
    offset?: number;
  }): Promise<{ items: GovernanceFindingRow[]; total: number }> {
    const conditions = [eq(governanceFindings.organizationId, input.organizationId)];
    if (input.findingType) {
      conditions.push(eq(governanceFindings.findingType, input.findingType));
    }
    if (input.status) {
      conditions.push(eq(governanceFindings.reviewStatus, input.status));
    }
    const allMatching = await this.db
      .select()
      .from(governanceFindings)
      .where(and(...conditions))
      .orderBy(desc(governanceFindings.createdAt));
    const offset = Math.max(0, input.offset ?? 0);
    const limit = Math.max(1, Math.min(200, input.limit ?? 50));
    return {
      items: allMatching.slice(offset, offset + limit),
      total: allMatching.length,
    };
  }

  async reviewGovernanceFinding(input: {
    organizationId: string;
    findingId: string;
    status: GovernanceFindingStatus;
    reviewerIdentity: string;
    comment?: string | null;
  }): Promise<GovernanceFindingRow | null> {
    const now = new Date();
    const [updated] = await this.db
      .update(governanceFindings)
      .set({
        reviewStatus: input.status,
        reviewComment: input.comment ?? null,
        reviewedBy: input.reviewerIdentity,
        reviewedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(governanceFindings.organizationId, input.organizationId),
          eq(governanceFindings.id, input.findingId),
        ),
      )
      .returning();
    return updated ?? null;
  }

  async reviewRelationshipWithAudit(input: {
    organizationId: string;
    relationshipId: string;
    action: "approve" | "reject" | "supersede" | "correct";
    newStatus: KnowledgeRelationshipStatus;
    reviewerIdentity: string;
    comment?: string | null;
    relationType?: KnowledgeRelationType;
    rationale?: string | null;
  }): Promise<{
    relationship: KnowledgeRelationshipRow;
    event: KnowledgeRelationshipReviewEventRow;
  } | null> {
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(knowledgeRelationships)
        .where(
          and(
            eq(knowledgeRelationships.organizationId, input.organizationId),
            eq(knowledgeRelationships.id, input.relationshipId),
          ),
        )
        .limit(1);
      if (!existing) return null;

      const now = new Date();
      const [updated] = await tx
        .update(knowledgeRelationships)
        .set({
          status: input.newStatus,
          ...(input.relationType ? { relationType: input.relationType } : {}),
          ...(input.rationale !== undefined ? { rationale: input.rationale } : {}),
          ...(input.newStatus === "superseded" ? { supersededAt: now, validUntil: now } : {}),
          reviewedBy: input.reviewerIdentity,
          reviewedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(knowledgeRelationships.organizationId, input.organizationId),
            eq(knowledgeRelationships.id, input.relationshipId),
          ),
        )
        .returning();

      if (!updated) return null;

      const [event] = await tx
        .insert(knowledgeRelationshipReviewEvents)
        .values({
          organizationId: input.organizationId,
          relationshipId: input.relationshipId,
          action: input.action,
          previousStatus: existing.status,
          newStatus: input.newStatus,
          comment: input.comment ?? null,
          reviewerIdentity: input.reviewerIdentity,
        })
        .returning();

      if (!event) {
        throw new Error("Failed to insert relationship review audit event");
      }

      return { relationship: updated, event };
    });
  }

  async listRelationshipReviewEvents(input: {
    organizationId: string;
    relationshipId: string;
  }): Promise<KnowledgeRelationshipReviewEventRow[]> {
    return this.db
      .select()
      .from(knowledgeRelationshipReviewEvents)
      .where(
        and(
          eq(knowledgeRelationshipReviewEvents.organizationId, input.organizationId),
          eq(knowledgeRelationshipReviewEvents.relationshipId, input.relationshipId),
        ),
      )
      .orderBy(desc(knowledgeRelationshipReviewEvents.createdAt));
  }

  async listEntitiesForExplorer(input: {
    organizationId: string;
    entityType?: KnowledgeEntityType;
    query?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: KnowledgeEntityRow[]; total: number }> {
    const conditions = [eq(knowledgeEntities.organizationId, input.organizationId)];
    if (input.entityType) {
      conditions.push(eq(knowledgeEntities.entityType, input.entityType));
    }
    const rows = await this.db
      .select()
      .from(knowledgeEntities)
      .where(and(...conditions))
      .orderBy(desc(knowledgeEntities.updatedAt));

    const trimmedQuery = input.query?.trim().toLowerCase() ?? "";
    const filtered = trimmedQuery
      ? rows.filter(
          (r) =>
            r.canonicalName.toLowerCase().includes(trimmedQuery) ||
            (r.description?.toLowerCase().includes(trimmedQuery) ?? false),
        )
      : rows;

    const offset = Math.max(0, input.offset ?? 0);
    const limit = Math.max(1, Math.min(100, input.limit ?? 50));
    return {
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
    };
  }

  async searchRelationshipsByEntity(input: {
    organizationId: string;
    entityId: string;
  }): Promise<KnowledgeRelationshipRow[]> {
    return this.db
      .select()
      .from(knowledgeRelationships)
      .where(
        and(
          eq(knowledgeRelationships.organizationId, input.organizationId),
          or(
            eq(knowledgeRelationships.sourceEntityId, input.entityId),
            eq(knowledgeRelationships.targetEntityId, input.entityId),
          ),
        ),
      );
  }
}
