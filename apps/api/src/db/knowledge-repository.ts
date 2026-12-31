import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { AppDatabase } from "./client.js";
import { getActiveTenantOrganizationId } from "./tenant-context.js";
import type { ClaimDetailRecord, DrizzleExtractionRepository } from "./extraction-repository.js";
import {
  changeAnalyses,
  claimEvidence,
  claims,
  documentSections,
  documents,
  knowledgeEntities,
  knowledgeEntityAliases,
  knowledgeRelationships,
  type ClaimRow,
  type KnowledgeEntityAliasRow,
  type KnowledgeEntityRow,
  type KnowledgeEntityType,
  type KnowledgeRelationType,
  type KnowledgeRelationshipRow,
  type KnowledgeRelationshipStatus,
} from "./schema.js";
import { classifyClaimContext } from "../impact/rule-signals.js";
import {
  detectActiveContradictions,
  type ContradictionPairResult,
} from "../knowledge/contradiction-detector.js";
import {
  computeEmbeddingContentHash,
  formatClaimEmbeddingText,
  toHalfvecSqlLiteral,
  type KnowledgeEmbeddingService,
} from "../knowledge/embedding-service.js";
import {
  buildRelationshipFingerprint,
  entityLookupKey,
  extractGroundedKnowledgeForClaim,
  normalizeEntityName,
} from "../knowledge/entity-extractor.js";
import type { DetectedClaimChange } from "../impact/change-detector.js";

export interface KnowledgeSearchFilter {
  query?: string;
  mode?: "hybrid" | "fts" | "vector";
  organizationId?: string;
  documentId?: string;
  entityId?: string;
  category?: string;
  reviewStatus?: "approved" | "proposed" | "non_rejected";
  includeHistorical?: boolean;
  limit?: number;
  offset?: number;
}

export interface KnowledgeSearchHit {
  claim: ClaimDetailRecord;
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
  entities: Array<{
    id: string;
    entityType: string;
    canonicalName: string;
    relationType: string;
    relationshipStatus: string;
  }>;
}

export interface KnowledgeSearchResult {
  items: KnowledgeSearchHit[];
  total: number;
  limit: number;
  offset: number;
  mode: "hybrid" | "fts" | "vector";
}

export interface KnowledgeEntityWithStats {
  entity: KnowledgeEntityRow;
  aliases: KnowledgeEntityAliasRow[];
  relationshipCount: number;
}

export interface KnowledgeEntityDetail {
  entity: KnowledgeEntityRow;
  aliases: KnowledgeEntityAliasRow[];
  relationships: KnowledgeRelationshipWithMeta[];
}

export interface KnowledgeRelationshipWithMeta {
  relationship: KnowledgeRelationshipRow;
  sourceEntity: KnowledgeEntityRow | null;
  targetEntity: KnowledgeEntityRow | null;
  sourceClaimStatement: string | null;
  targetClaimStatement: string | null;
  sourceDocumentFilename: string | null;
  targetDocumentFilename: string | null;
  targetEvidenceQuote: string | null;
  analysisGeneration?: number | null;
  sourceSection?: string | null;
  targetSection?: string | null;
  isHistoricalContext?: boolean;
}

export interface KnowledgeSyncStats {
  entitiesUpserted: number;
  relationshipsUpserted: number;
  embeddingsGenerated: number;
  embeddingsSkippedUnchanged: number;
}

export class DrizzleKnowledgeRepository {
  private readonly db: AppDatabase;
  private readonly extractionRepo: DrizzleExtractionRepository;

  constructor(db: AppDatabase, extractionRepo: DrizzleExtractionRepository) {
    this.db = db;
    this.extractionRepo = extractionRepo;
  }

  /**
   * Resolves canonical organizational entities & aliases, creates evidence-backed relationships,
   * and computes idempotent pgvector embeddings for claims whose semantic content hash changed.
   */
  async materializeDocumentKnowledge(input: {
    documentId: string;
    extractionRunId?: string;
    embeddingService?: KnowledgeEmbeddingService;
  }): Promise<KnowledgeSyncStats> {
    const docRows = await this.db
      .select()
      .from(documents)
      .where(eq(documents.id, input.documentId))
      .limit(1);
    const doc = docRows[0];
    if (!doc) {
      return {
        entitiesUpserted: 0,
        relationshipsUpserted: 0,
        embeddingsGenerated: 0,
        embeddingsSkippedUnchanged: 0,
      };
    }

    const runId = input.extractionRunId ?? doc.activeExtractionRunId;
    if (!runId) {
      return {
        entitiesUpserted: 0,
        relationshipsUpserted: 0,
        embeddingsGenerated: 0,
        embeddingsSkippedUnchanged: 0,
      };
    }

    const claimRows = await this.db
      .select()
      .from(claims)
      .where(and(eq(claims.documentId, doc.id), eq(claims.extractionRunId, runId)));

    if (claimRows.length === 0) {
      return {
        entitiesUpserted: 0,
        relationshipsUpserted: 0,
        embeddingsGenerated: 0,
        embeddingsSkippedUnchanged: 0,
      };
    }

    const claimIds = claimRows.map((c) => c.id);
    const evRows = await this.db
      .select()
      .from(claimEvidence)
      .where(inArray(claimEvidence.claimId, claimIds))
      .orderBy(asc(claimEvidence.createdAt));

    const evByClaim = new Map<string, typeof evRows>();
    for (const ev of evRows) {
      const list = evByClaim.get(ev.claimId) ?? [];
      list.push(ev);
      evByClaim.set(ev.claimId, list);
    }

    let entitiesUpserted = 0;
    let relationshipsUpserted = 0;

    await this.db.transaction(async (tx) => {
      const entityIdCache = new Map<string, string>();

      const resolveOrInsertEntity = async (draft: {
        entityType: KnowledgeEntityType;
        canonicalName: string;
        normalizedName: string;
        aliases: string[];
        description: string | null;
        sourceDocumentId: string | null;
      }): Promise<string> => {
        const key = entityLookupKey(draft.entityType, draft.normalizedName);
        const cached = entityIdCache.get(key);
        if (cached) return cached;

        // Check existing by canonical normalized_name OR alias resolution
        const existing = await tx
          .select({ id: knowledgeEntities.id })
          .from(knowledgeEntities)
          .where(
            and(
              eq(knowledgeEntities.organizationId, doc.organizationId),
              eq(knowledgeEntities.entityType, draft.entityType),
              eq(knowledgeEntities.normalizedName, draft.normalizedName),
            ),
          )
          .limit(1);

        let entityId = existing[0]?.id;
        if (!entityId) {
          const aliasMatch = await tx
            .select({ entityId: knowledgeEntityAliases.entityId })
            .from(knowledgeEntityAliases)
            .innerJoin(knowledgeEntities, eq(knowledgeEntities.id, knowledgeEntityAliases.entityId))
            .where(
              and(
                eq(knowledgeEntityAliases.organizationId, doc.organizationId),
                eq(knowledgeEntityAliases.normalizedAlias, draft.normalizedName),
                eq(knowledgeEntities.entityType, draft.entityType),
              ),
            )
            .limit(1);
          entityId = aliasMatch[0]?.entityId;
        }

        if (!entityId) {
          const inserted = await tx
            .insert(knowledgeEntities)
            .values({
              organizationId: doc.organizationId,
              entityType: draft.entityType,
              canonicalName: draft.canonicalName,
              normalizedName: draft.normalizedName,
              description: draft.description,
              sourceDocumentId: draft.sourceDocumentId,
            })
            .onConflictDoNothing({
              target: [
                knowledgeEntities.organizationId,
                knowledgeEntities.entityType,
                knowledgeEntities.normalizedName,
              ],
            })
            .returning({ id: knowledgeEntities.id });

          entityId = inserted[0]?.id;
          if (!entityId) {
            const refetched = await tx
              .select({ id: knowledgeEntities.id })
              .from(knowledgeEntities)
              .where(
                and(
                  eq(knowledgeEntities.organizationId, doc.organizationId),
                  eq(knowledgeEntities.entityType, draft.entityType),
                  eq(knowledgeEntities.normalizedName, draft.normalizedName),
                ),
              )
              .limit(1);
            entityId = refetched[0]?.id;
          }
          if (entityId) entitiesUpserted += 1;
        }

        if (!entityId) {
          throw new Error(`Failed to resolve entity "${draft.canonicalName}"`);
        }

        const allAliases = new Set([draft.canonicalName, ...draft.aliases]);
        const aliasRows = [...allAliases]
          .map((a) => ({ alias: a.trim(), normalizedAlias: normalizeEntityName(a) }))
          .filter((a) => a.alias.length > 0 && a.normalizedAlias.length > 0);

        if (aliasRows.length > 0) {
          await tx
            .insert(knowledgeEntityAliases)
            .values(
              aliasRows.map((a) => ({
                organizationId: doc.organizationId,
                entityId,
                alias: a.alias,
                normalizedAlias: a.normalizedAlias,
                source: "extracted",
              })),
            )
            .onConflictDoNothing({
              target: [
                knowledgeEntityAliases.organizationId,
                knowledgeEntityAliases.normalizedAlias,
                knowledgeEntityAliases.entityId,
              ],
            });
        }

        entityIdCache.set(key, entityId);
        return entityId;
      };

      for (const claim of claimRows) {
        const evidence = evByClaim.get(claim.id) ?? [];
        if (evidence.length === 0) continue;

        const extracted = extractGroundedKnowledgeForClaim({
          document: doc,
          claim,
          evidence,
        });

        for (const ent of extracted.entities) {
          await resolveOrInsertEntity(ent);
        }

        const relValues = [];
        for (const rel of extracted.relationships) {
          const sourceEntityId = rel.sourceEntityKey
            ? (entityIdCache.get(rel.sourceEntityKey) ?? null)
            : null;
          const targetEntityId = rel.targetEntityKey
            ? (entityIdCache.get(rel.targetEntityKey) ?? null)
            : null;

          if (rel.sourceEntityKey && !sourceEntityId) continue;
          if (rel.targetEntityKey && !targetEntityId) continue;

          const fp = buildRelationshipFingerprint({
            organizationId: doc.organizationId,
            relationType: rel.relationType,
            sourceClaimId: rel.sourceClaimId ?? null,
            sourceDocumentId: rel.sourceDocumentId ?? null,
            sourceEntityId,
            targetEntityId,
            targetDocumentId: rel.targetDocumentId ?? null,
            evidenceId: rel.evidenceId ?? null,
          });

          relValues.push({
            organizationId: doc.organizationId,
            relationType: rel.relationType,
            sourceEntityId,
            targetEntityId,
            sourceClaimId: rel.sourceClaimId ?? null,
            targetClaimId: null,
            sourceDocumentId: rel.sourceDocumentId ?? null,
            targetDocumentId: rel.targetDocumentId ?? null,
            evidenceId: rel.evidenceId ?? null,
            status: rel.status,
            confidence: rel.confidence,
            rationale: rel.rationale,
            documentId: rel.documentId,
            documentVersionNumber: rel.documentVersionNumber,
            extractionRunId: rel.extractionRunId,
            sectionId: rel.sectionId,
            pageNo: rel.pageNo,
            verbatimQuote: rel.verbatimQuote,
            charStart: rel.charStart,
            charEnd: rel.charEnd,
            anchor: rel.anchor,
            relationshipFingerprint: fp,
            validFrom: rel.validFrom,
          });
        }

        if (relValues.length > 0) {
          const insertedRels = await tx
            .insert(knowledgeRelationships)
            .values(relValues)
            .onConflictDoNothing({
              target: [
                knowledgeRelationships.organizationId,
                knowledgeRelationships.relationshipFingerprint,
              ],
            })
            .returning({ id: knowledgeRelationships.id });
          relationshipsUpserted += insertedRels.length;
        }
      }
    });

    let embeddingsGenerated = 0;
    let embeddingsSkippedUnchanged = 0;
    if (input.embeddingService && input.embeddingService.mode !== "disabled") {
      const embStats = await this.syncEmbeddingsForClaims(claimRows, input.embeddingService);
      embeddingsGenerated = embStats.generated;
      embeddingsSkippedUnchanged = embStats.skippedUnchanged;
    }

    return {
      entitiesUpserted,
      relationshipsUpserted,
      embeddingsGenerated,
      embeddingsSkippedUnchanged,
    };
  }

  /**
   * Generates pgvector embeddings idempotently for claims whose content hash or embedding model
   * changed, skipping claims with an up-to-date vector so unchanged content is never re-embedded.
   */
  async syncMissingEmbeddings(input: {
    embeddingService: KnowledgeEmbeddingService;
    organizationId?: string;
    documentId?: string;
    limit?: number;
  }): Promise<{ generated: number; skippedUnchanged: number }> {
    const conditions = [ne(claims.reviewStatus, "rejected")];
    if (input.organizationId) {
      conditions.push(eq(claims.organizationId, input.organizationId));
    }
    if (input.documentId) {
      conditions.push(eq(claims.documentId, input.documentId));
    }
    const rows = await this.db
      .select()
      .from(claims)
      .where(and(...conditions))
      .orderBy(desc(claims.createdAt))
      .limit(input.limit ?? 500);

    return this.syncEmbeddingsForClaims(rows, input.embeddingService);
  }

  private async syncEmbeddingsForClaims(
    claimRows: ClaimRow[],
    embeddingService: KnowledgeEmbeddingService,
  ): Promise<{ generated: number; skippedUnchanged: number }> {
    const toEmbed: Array<{ row: ClaimRow; contentHash: string; text: string }> = [];
    let skippedUnchanged = 0;

    for (const row of claimRows) {
      if (row.reviewStatus === "rejected") continue;
      const hash = computeEmbeddingContentHash({
        claimId: row.id,
        category: row.category,
        subject: row.subject,
        predicate: row.predicate,
        objectValue: row.objectValue,
        claimStatement: row.claimStatement,
        conditions: row.conditions,
        applicabilityScope: row.applicabilityScope,
      });

      if (
        row.embedding !== null &&
        row.embeddingContentHash === hash &&
        row.embeddingModel === embeddingService.embeddingModel
      ) {
        skippedUnchanged += 1;
        continue;
      }

      toEmbed.push({
        row,
        contentHash: hash,
        text: formatClaimEmbeddingText({
          claimId: row.id,
          category: row.category,
          subject: row.subject,
          predicate: row.predicate,
          objectValue: row.objectValue,
          claimStatement: row.claimStatement,
          conditions: row.conditions,
          applicabilityScope: row.applicabilityScope,
        }),
      });
    }

    if (toEmbed.length === 0) {
      return { generated: 0, skippedUnchanged };
    }

    const vectors = await embeddingService.embedTexts(toEmbed.map((item) => item.text));
    const now = new Date();
    await this.db.transaction(async (tx) => {
      for (let i = 0; i < toEmbed.length; i++) {
        const item = toEmbed[i];
        const vec = vectors[i];
        if (!item || !vec) continue;
        await tx
          .update(claims)
          .set({
            embedding: vec,
            embeddingContentHash: item.contentHash,
            embeddingModel: embeddingService.embeddingModel,
            updatedAt: now,
          })
          .where(eq(claims.id, item.row.id));
      }
    });

    return { generated: toEmbed.length, skippedUnchanged };
  }

  /**
   * Transitions superseded prior-version claims to `superseded` history (without overwriting text
   * or human decisions) and persists document/claim supersessions & active contradictions cleanly.
   */
  async materializeAnalysisKnowledge(input: {
    analysisId: string;
    organizationId: string;
    previousDocumentId: string;
    previousDocumentVersionNumber: number;
    newDocumentId: string;
    newDocumentVersionNumber: number;
    changes: DetectedClaimChange[];
    contradictions: ContradictionPairResult[];
  }): Promise<{ supersessionsCount: number; contradictionsCount: number }> {
    let supersessionsCount = 0;
    let contradictionsCount = 0;

    await this.db.transaction(async (tx) => {
      const now = new Date();

      // 1. Document supersession link
      const docSupFp = buildRelationshipFingerprint({
        organizationId: input.organizationId,
        relationType: "supersedes_document",
        sourceDocumentId: input.newDocumentId,
        targetDocumentId: input.previousDocumentId,
      });
      await tx
        .insert(knowledgeRelationships)
        .values({
          organizationId: input.organizationId,
          relationType: "supersedes_document",
          sourceDocumentId: input.newDocumentId,
          targetDocumentId: input.previousDocumentId,
          status: "confirmed",
          confidence: 1,
          rationale: `Document v${String(input.newDocumentVersionNumber)} supersedes v${String(input.previousDocumentVersionNumber)} in version chain.`,
          documentId: input.newDocumentId,
          documentVersionNumber: input.newDocumentVersionNumber,
          changeAnalysisId: input.analysisId,
          relationshipFingerprint: docSupFp,
        })
        .onConflictDoNothing({
          target: [
            knowledgeRelationships.organizationId,
            knowledgeRelationships.relationshipFingerprint,
          ],
        });

      // 2. Claim supersession links + historical transition of modified/removed v1 claims
      for (const ch of input.changes) {
        if (!ch.previousClaimId || (ch.changeType !== "modified" && ch.changeType !== "removed")) {
          continue;
        }

        let effectiveEnd = now;
        if (ch.newClaimId) {
          const newClaimRows = await tx
            .select({ validFrom: claims.validFrom })
            .from(claims)
            .where(eq(claims.id, ch.newClaimId))
            .limit(1);
          if (newClaimRows[0]?.validFrom) {
            effectiveEnd = newClaimRows[0].validFrom;
          }
        }

        await tx
          .update(claims)
          .set({
            temporalStatus: "superseded",
            validUntil: effectiveEnd,
            supersededAt: now,
            supersededByClaimId: ch.newClaimId,
            isActive: false,
            updatedAt: now,
          })
          .where(eq(claims.id, ch.previousClaimId));

        if (ch.newClaimId) {
          const evSnap = ch.newEvidence[0] ?? ch.previousEvidence[0];
          const supFp = buildRelationshipFingerprint({
            organizationId: input.organizationId,
            relationType: "supersedes_claim",
            sourceClaimId: ch.newClaimId,
            targetClaimId: ch.previousClaimId,
          });
          const insertedSup = await tx
            .insert(knowledgeRelationships)
            .values({
              organizationId: input.organizationId,
              relationType: "supersedes_claim",
              sourceClaimId: ch.newClaimId,
              targetClaimId: ch.previousClaimId,
              sourceDocumentId: input.newDocumentId,
              targetDocumentId: input.previousDocumentId,
              status: "confirmed",
              confidence: ch.confidence,
              rationale: ch.explanation,
              documentId: input.newDocumentId,
              documentVersionNumber: input.newDocumentVersionNumber,
              changeAnalysisId: input.analysisId,
              sectionId: evSnap?.sectionId ?? null,
              pageNo: evSnap?.pageNo ?? null,
              verbatimQuote: evSnap?.verbatimQuote ?? null,
              anchor: evSnap?.anchor ?? null,
              relationshipFingerprint: supFp,
              validFrom: effectiveEnd,
            })
            .onConflictDoNothing({
              target: [
                knowledgeRelationships.organizationId,
                knowledgeRelationships.relationshipFingerprint,
              ],
            })
            .returning({ id: knowledgeRelationships.id });

          if (insertedSup.length > 0) supersessionsCount += 1;
        } else {
          // Removed claim: record supersession against the newer document version itself
          const evSnap = ch.previousEvidence[0];
          const remFp = buildRelationshipFingerprint({
            organizationId: input.organizationId,
            relationType: "supersedes_claim",
            sourceDocumentId: input.newDocumentId,
            targetClaimId: ch.previousClaimId,
          });
          const insertedRem = await tx
            .insert(knowledgeRelationships)
            .values({
              organizationId: input.organizationId,
              relationType: "supersedes_claim",
              sourceDocumentId: input.newDocumentId,
              targetDocumentId: input.previousDocumentId,
              targetClaimId: ch.previousClaimId,
              status: "confirmed",
              confidence: ch.confidence,
              rationale: ch.explanation,
              documentId: input.newDocumentId,
              documentVersionNumber: input.newDocumentVersionNumber,
              changeAnalysisId: input.analysisId,
              sectionId: evSnap?.sectionId ?? null,
              pageNo: evSnap?.pageNo ?? null,
              verbatimQuote: evSnap?.verbatimQuote ?? null,
              anchor: evSnap?.anchor ?? null,
              relationshipFingerprint: remFp,
              validFrom: effectiveEnd,
            })
            .onConflictDoNothing({
              target: [
                knowledgeRelationships.organizationId,
                knowledgeRelationships.relationshipFingerprint,
              ],
            })
            .returning({ id: knowledgeRelationships.id });

          if (insertedRem.length > 0) supersessionsCount += 1;
        }
      }

      // Transition any remaining unchanged v1 claims on the superseded document version to historical
      await tx
        .update(claims)
        .set({
          temporalStatus: "historical",
          validUntil: now,
          isActive: false,
          updatedAt: now,
        })
        .where(
          and(
            eq(claims.documentId, input.previousDocumentId),
            eq(claims.temporalStatus, "current"),
          ),
        );

      // 3. Active cross-document contradictions (always start in `proposed` status)
      for (const contra of input.contradictions) {
        const evSnap = contra.sourceEvidence[0] ?? contra.targetEvidence[0];
        const contraFp = buildRelationshipFingerprint({
          organizationId: input.organizationId,
          relationType: "contradicts_claim",
          sourceClaimId: contra.sourceClaimId,
          targetClaimId: contra.targetClaimId,
        });
        const insertedContra = await tx
          .insert(knowledgeRelationships)
          .values({
            organizationId: input.organizationId,
            relationType: "contradicts_claim",
            sourceClaimId: contra.sourceClaimId,
            targetClaimId: contra.targetClaimId,
            sourceDocumentId: contra.sourceDocumentId,
            targetDocumentId: contra.targetDocumentId,
            status: "proposed",
            confidence: contra.confidence,
            rationale: contra.rationale,
            documentId: contra.sourceDocumentId,
            documentVersionNumber: contra.sourceDocumentVersionNumber,
            changeAnalysisId: input.analysisId,
            sectionId: evSnap?.sectionId ?? null,
            pageNo: evSnap?.pageNo ?? null,
            verbatimQuote: evSnap?.verbatimQuote ?? null,
            anchor: evSnap?.anchor ?? null,
            relationshipFingerprint: contraFp,
            validFrom: contra.validFrom,
          })
          .onConflictDoNothing({
            target: [
              knowledgeRelationships.organizationId,
              knowledgeRelationships.relationshipFingerprint,
            ],
          })
          .returning({ id: knowledgeRelationships.id });

        if (insertedContra.length > 0) contradictionsCount += 1;
      }
    });

    return { supersessionsCount, contradictionsCount };
  }

  /**
   * Runs active contradiction detection across all non-superseded claims in an organization scope.
   */
  async detectAndPersistOrganizationContradictions(input?: {
    organizationId?: string;
    supersededClaimIds?: Set<string>;
  }): Promise<{ detected: number; inserted: number }> {
    const orgId = input?.organizationId ?? getActiveTenantOrganizationId();
    if (!orgId) {
      throw new Error("organizationId is required for detectAndPersistOrganizationContradictions");
    }
    const docRows = await this.db
      .select()
      .from(documents)
      .where(and(eq(documents.organizationId, orgId), ne(documents.status, "archived")));
    const docVersionMap = new Map(docRows.map((d) => [d.id, d.versionNumber]));

    const claimDetails = await this.extractionRepo.listClaims({ includeHistorical: false });
    const scopedClaims = claimDetails
      .filter((c) => docVersionMap.has(c.claim.documentId))
      .map((c) => ({
        ...c,
        documentVersionNumber: docVersionMap.get(c.claim.documentId) ?? 1,
      }));

    const contradictions = detectActiveContradictions({
      claims: scopedClaims,
      supersededClaimIds: input?.supersededClaimIds,
    });

    let inserted = 0;
    await this.db.transaction(async (tx) => {
      for (const contra of contradictions) {
        const evSnap = contra.sourceEvidence[0] ?? contra.targetEvidence[0];
        const fp = buildRelationshipFingerprint({
          organizationId: orgId,
          relationType: "contradicts_claim",
          sourceClaimId: contra.sourceClaimId,
          targetClaimId: contra.targetClaimId,
        });
        const rows = await tx
          .insert(knowledgeRelationships)
          .values({
            organizationId: orgId,
            relationType: "contradicts_claim",
            sourceClaimId: contra.sourceClaimId,
            targetClaimId: contra.targetClaimId,
            sourceDocumentId: contra.sourceDocumentId,
            targetDocumentId: contra.targetDocumentId,
            status: "proposed",
            confidence: contra.confidence,
            rationale: contra.rationale,
            documentId: contra.sourceDocumentId,
            documentVersionNumber: contra.sourceDocumentVersionNumber,
            sectionId: evSnap?.sectionId ?? null,
            pageNo: evSnap?.pageNo ?? null,
            verbatimQuote: evSnap?.verbatimQuote ?? null,
            anchor: evSnap?.anchor ?? null,
            relationshipFingerprint: fp,
            validFrom: contra.validFrom,
          })
          .onConflictDoNothing({
            target: [
              knowledgeRelationships.organizationId,
              knowledgeRelationships.relationshipFingerprint,
            ],
          })
          .returning({ id: knowledgeRelationships.id });
        inserted += rows.length;
      }
    });

    return { detected: contradictions.length, inserted };
  }

  /**
   * Hybrid PostgreSQL retrieval combining GIN `tsvector` full-text ranking, `pgvector` HNSW
   * halfvec cosine similarity, entity & organization filters, temporal validity guards, and
   * strict exclusion of rejected claims.
   */
  async searchKnowledge(
    filter: KnowledgeSearchFilter,
    embeddingService?: KnowledgeEmbeddingService,
  ): Promise<KnowledgeSearchResult> {
    const mode = filter.mode ?? "hybrid";
    const orgId = filter.organizationId ?? getActiveTenantOrganizationId();
    if (!orgId) {
      throw new Error("organizationId is required for searchKnowledge");
    }
    const limit = Math.max(1, Math.min(100, filter.limit ?? 20));
    const offset = Math.max(0, filter.offset ?? 0);
    const trimmedQuery = filter.query?.trim() ?? "";

    let queryVectorLiteral: string | null = null;
    if (
      trimmedQuery.length > 0 &&
      (mode === "vector" || mode === "hybrid") &&
      embeddingService &&
      embeddingService.mode !== "disabled"
    ) {
      const vec = await embeddingService.embedQuery(trimmedQuery);
      queryVectorLiteral = toHalfvecSqlLiteral(vec);
    }

    const whereParts: ReturnType<typeof sql>[] = [
      sql`c.organization_id = ${orgId}`,
      // Never return rejected claims in retrieval
      sql`c.review_status <> 'rejected'`,
    ];

    if (filter.reviewStatus === "approved") {
      whereParts.push(sql`c.review_status = 'approved'`);
    } else if (filter.reviewStatus === "proposed") {
      whereParts.push(sql`c.review_status = 'proposed'`);
    }

    if (!filter.includeHistorical) {
      whereParts.push(sql`c.is_active = true`);
      whereParts.push(sql`c.temporal_status IN ('current', 'future', 'unverified')`);
      whereParts.push(sql`(c.valid_until IS NULL OR c.valid_until > now())`);
    }

    if (filter.documentId) {
      whereParts.push(sql`c.document_id = ${filter.documentId}::uuid`);
    }

    if (filter.category) {
      whereParts.push(sql`c.category = ${filter.category}`);
    }

    if (filter.entityId) {
      whereParts.push(sql`
        EXISTS (
          SELECT 1 FROM knowledge_relationships kr
          WHERE kr.organization_id = ${orgId}
            AND (kr.source_claim_id = c.id OR kr.target_claim_id = c.id)
            AND (kr.source_entity_id = ${filter.entityId}::uuid OR kr.target_entity_id = ${filter.entityId}::uuid)
            AND kr.status <> 'rejected'
        )
      `);
    }

    if (trimmedQuery.length > 0) {
      if (mode === "fts") {
        whereParts.push(sql`c.search_tsv @@ websearch_to_tsquery('english', ${trimmedQuery})`);
      } else if (mode === "vector") {
        if (!queryVectorLiteral) {
          return { items: [], total: 0, limit, offset, mode };
        }
        whereParts.push(sql`c.embedding IS NOT NULL`);
      } else {
        // Hybrid requires either FTS match OR vector match (if embeddings exist)
        if (queryVectorLiteral) {
          whereParts.push(
            sql`(c.search_tsv @@ websearch_to_tsquery('english', ${trimmedQuery}) OR (c.embedding IS NOT NULL AND (1 - (c.embedding <=> ${queryVectorLiteral}::halfvec)) >= 0.15))`,
          );
        } else {
          whereParts.push(sql`c.search_tsv @@ websearch_to_tsquery('english', ${trimmedQuery})`);
        }
      }
    }

    const whereClause = sql.join(whereParts, sql` AND `);

    const ftsExpr =
      trimmedQuery.length > 0
        ? sql`COALESCE(ts_rank_cd(c.search_tsv, websearch_to_tsquery('english', ${trimmedQuery})), 0)::float8`
        : sql`0::float8`;

    const vecExpr =
      trimmedQuery.length > 0 && queryVectorLiteral
        ? sql`CASE WHEN c.embedding IS NOT NULL THEN GREATEST(0, 1 - (c.embedding <=> ${queryVectorLiteral}::halfvec))::float8 ELSE 0::float8 END`
        : sql`0::float8`;

    const scoreExpr =
      trimmedQuery.length === 0
        ? sql`1::float8`
        : mode === "fts"
          ? ftsExpr
          : mode === "vector"
            ? vecExpr
            : sql`((0.45 * LEAST(1, ${ftsExpr})) + (0.55 * ${vecExpr}))::float8`;

    const rawRows = await this.db.transaction(async (tx) => {
      if (queryVectorLiteral) {
        // Guarded savepoint: pgvector >= 0.8.0 supports hnsw.iterative_scan
        await tx
          .transaction(async (sp) => {
            await sp.execute(sql`SET LOCAL hnsw.iterative_scan = 'relaxed_order'`);
          })
          .catch(() => undefined);
      }

      return tx.execute(sql`
        SELECT
          c.id,
          c.temporal_status,
          c.valid_from,
          c.valid_until,
          c.observed_at,
          c.superseded_at,
          c.superseded_by_claim_id,
          c.organization_id,
          ${ftsExpr} AS fts_score,
          ${vecExpr} AS vector_score,
          ${scoreExpr} AS score,
          COUNT(*) OVER()::int AS total_count
        FROM claims c
        WHERE ${whereClause}
        ORDER BY score DESC, c.created_at DESC
        LIMIT ${limit}
        OFFSET ${offset}
      `);
    });

    interface ScoredRow {
      id: string;
      temporal_status: string;
      valid_from: Date | string | null;
      valid_until: Date | string | null;
      observed_at: Date | string;
      superseded_at: Date | string | null;
      superseded_by_claim_id: string | null;
      organization_id: string;
      fts_score: number;
      vector_score: number;
      score: number;
      total_count: number;
    }

    const rows = rawRows.rows as unknown as ScoredRow[];
    if (rows.length === 0) {
      return { items: [], total: 0, limit, offset, mode };
    }

    const total = rows[0]?.total_count ?? 0;
    const round4 = (value: number): number => Math.round(value * 10000) / 10000;
    const claimIds = rows.map((r) => r.id);

    const hydratedList = await Promise.all(
      claimIds.map((id) => this.extractionRepo.getClaimById(id)),
    );
    const hydratedMap = new Map<string, ClaimDetailRecord>();
    for (const item of hydratedList) {
      if (item) hydratedMap.set(item.claim.id, item);
    }

    const relRows = await this.db
      .select({
        sourceClaimId: knowledgeRelationships.sourceClaimId,
        relationType: knowledgeRelationships.relationType,
        status: knowledgeRelationships.status,
        entityId: knowledgeEntities.id,
        entityType: knowledgeEntities.entityType,
        canonicalName: knowledgeEntities.canonicalName,
      })
      .from(knowledgeRelationships)
      .innerJoin(knowledgeEntities, eq(knowledgeEntities.id, knowledgeRelationships.targetEntityId))
      .where(
        and(
          inArray(knowledgeRelationships.sourceClaimId, claimIds),
          ne(knowledgeRelationships.status, "rejected"),
        ),
      );

    const entitiesByClaim = new Map<string, KnowledgeSearchHit["entities"]>();
    for (const rel of relRows) {
      if (!rel.sourceClaimId) continue;
      const list = entitiesByClaim.get(rel.sourceClaimId) ?? [];
      list.push({
        id: rel.entityId,
        entityType: rel.entityType,
        canonicalName: rel.canonicalName,
        relationType: rel.relationType,
        relationshipStatus: rel.status,
      });
      entitiesByClaim.set(rel.sourceClaimId, list);
    }

    const toIso = (val: Date | string | null): string | null => {
      if (!val) return null;
      return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
    };

    const items: KnowledgeSearchHit[] = [];
    for (const r of rows) {
      const claim = hydratedMap.get(r.id);
      if (!claim) continue;
      items.push({
        claim,
        temporalStatus: r.temporal_status,
        validFrom: toIso(r.valid_from),
        validUntil: toIso(r.valid_until),
        observedAt: toIso(r.observed_at) ?? claim.claim.createdAt.toISOString(),
        supersededAt: toIso(r.superseded_at),
        supersededByClaimId: r.superseded_by_claim_id,
        organizationId: r.organization_id,
        score: round4(r.score),
        ftsScore: round4(r.fts_score),
        vectorScore: round4(r.vector_score),
        entities: entitiesByClaim.get(r.id) ?? [],
      });
    }

    return { items, total, limit, offset, mode };
  }

  async listEntities(filter?: {
    organizationId?: string;
    entityType?: KnowledgeEntityType;
    query?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: KnowledgeEntityWithStats[]; total: number }> {
    const orgId = filter?.organizationId ?? getActiveTenantOrganizationId();
    if (!orgId) {
      throw new Error("organizationId is required for listEntities");
    }
    const limit = Math.max(1, Math.min(100, filter?.limit ?? 50));
    const offset = Math.max(0, filter?.offset ?? 0);
    const conditions = [eq(knowledgeEntities.organizationId, orgId)];
    if (filter?.entityType) {
      conditions.push(eq(knowledgeEntities.entityType, filter.entityType));
    }
    if (filter?.query?.trim()) {
      const q = `%${normalizeEntityName(filter.query)}%`;
      const queryMatch = or(
        sql`${knowledgeEntities.normalizedName} LIKE ${q}`,
        sql`EXISTS (
            SELECT 1 FROM knowledge_entity_aliases a
            WHERE a.entity_id = ${knowledgeEntities.id}
              AND a.normalized_alias LIKE ${q}
          )`,
      );
      if (queryMatch) {
        conditions.push(queryMatch);
      }
    }

    const totalRes = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(knowledgeEntities)
      .where(and(...conditions));
    const total = totalRes[0]?.count ?? 0;

    const entityRows = await this.db
      .select()
      .from(knowledgeEntities)
      .where(and(...conditions))
      .orderBy(asc(knowledgeEntities.entityType), asc(knowledgeEntities.canonicalName))
      .limit(limit)
      .offset(offset);

    if (entityRows.length === 0) {
      return { items: [], total };
    }

    const ids = entityRows.map((e) => e.id);
    const [aliasRows, relCountRows] = await Promise.all([
      this.db
        .select()
        .from(knowledgeEntityAliases)
        .where(inArray(knowledgeEntityAliases.entityId, ids)),
      this.db
        .select({
          entityId: sql<string>`COALESCE(${knowledgeRelationships.sourceEntityId}, ${knowledgeRelationships.targetEntityId})`,
          count: sql<number>`count(*)::int`,
        })
        .from(knowledgeRelationships)
        .where(
          or(
            inArray(knowledgeRelationships.sourceEntityId, ids),
            inArray(knowledgeRelationships.targetEntityId, ids),
          ),
        )
        .groupBy(
          sql`COALESCE(${knowledgeRelationships.sourceEntityId}, ${knowledgeRelationships.targetEntityId})`,
        ),
    ]);

    const aliasByEntity = new Map<string, KnowledgeEntityAliasRow[]>();
    for (const a of aliasRows) {
      const list = aliasByEntity.get(a.entityId) ?? [];
      list.push(a);
      aliasByEntity.set(a.entityId, list);
    }
    const countByEntity = new Map(relCountRows.map((r) => [r.entityId, r.count]));

    return {
      items: entityRows.map((entity) => ({
        entity,
        aliases: aliasByEntity.get(entity.id) ?? [],
        relationshipCount: countByEntity.get(entity.id) ?? 0,
      })),
      total,
    };
  }

  async getEntityById(entityId: string): Promise<KnowledgeEntityDetail | null> {
    const rows = await this.db
      .select()
      .from(knowledgeEntities)
      .where(eq(knowledgeEntities.id, entityId))
      .limit(1);
    const entity = rows[0];
    if (!entity) return null;

    const aliases = await this.db
      .select()
      .from(knowledgeEntityAliases)
      .where(eq(knowledgeEntityAliases.entityId, entity.id));

    const relationships = await this.listRelationships({
      organizationId: entity.organizationId,
      entityId: entity.id,
      limit: 100,
    });

    return {
      entity,
      aliases,
      relationships: relationships.items,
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
  }): Promise<{ items: KnowledgeRelationshipWithMeta[]; total: number }> {
    const orgId = filter?.organizationId ?? getActiveTenantOrganizationId();
    if (!orgId) {
      throw new Error("organizationId is required for listRelationships");
    }
    const limit = Math.max(1, Math.min(200, filter?.limit ?? 50));
    const offset = Math.max(0, filter?.offset ?? 0);

    const conditions = [eq(knowledgeRelationships.organizationId, orgId)];
    if (filter?.relationType) {
      conditions.push(eq(knowledgeRelationships.relationType, filter.relationType));
    }
    if (filter?.status) {
      conditions.push(eq(knowledgeRelationships.status, filter.status));
    }
    if (filter?.analysisId) {
      conditions.push(eq(knowledgeRelationships.changeAnalysisId, filter.analysisId));
    }
    if (filter?.documentId) {
      const docMatch = or(
        eq(knowledgeRelationships.documentId, filter.documentId),
        eq(knowledgeRelationships.sourceDocumentId, filter.documentId),
        eq(knowledgeRelationships.targetDocumentId, filter.documentId),
      );
      if (docMatch) {
        conditions.push(docMatch);
      }
    }
    if (filter?.claimId) {
      const claimMatch = or(
        eq(knowledgeRelationships.sourceClaimId, filter.claimId),
        eq(knowledgeRelationships.targetClaimId, filter.claimId),
      );
      if (claimMatch) {
        conditions.push(claimMatch);
      }
    }
    if (filter?.entityId) {
      const entityMatch = or(
        eq(knowledgeRelationships.sourceEntityId, filter.entityId),
        eq(knowledgeRelationships.targetEntityId, filter.entityId),
      );
      if (entityMatch) {
        conditions.push(entityMatch);
      }
    }

    const totalRes = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(knowledgeRelationships)
      .where(and(...conditions));
    const total = totalRes[0]?.count ?? 0;

    const relRows = await this.db
      .select()
      .from(knowledgeRelationships)
      .where(and(...conditions))
      .orderBy(desc(knowledgeRelationships.createdAt))
      .limit(limit)
      .offset(offset);

    return {
      items: await this.hydrateRelationships(relRows),
      total,
    };
  }

  async decideRelationshipReview(input: {
    relationshipId: string;
    newStatus: "confirmed" | "rejected";
    reviewerIdentity: string;
  }): Promise<KnowledgeRelationshipWithMeta | null> {
    const now = new Date();
    const updated = await this.db
      .update(knowledgeRelationships)
      .set({
        status: input.newStatus,
        reviewedBy: input.reviewerIdentity,
        reviewedAt: now,
        updatedAt: now,
      })
      .where(eq(knowledgeRelationships.id, input.relationshipId))
      .returning();

    const row = updated[0];
    if (!row) return null;
    const hydrated = await this.hydrateRelationships([row]);
    return hydrated[0] ?? null;
  }

  private async hydrateRelationships(
    relRows: KnowledgeRelationshipRow[],
  ): Promise<KnowledgeRelationshipWithMeta[]> {
    if (relRows.length === 0) return [];

    const entityIds = new Set<string>();
    const claimIds = new Set<string>();
    const docIds = new Set<string>();
    const evIds = new Set<string>();
    const analysisIds = new Set<string>();

    for (const r of relRows) {
      if (r.sourceEntityId) entityIds.add(r.sourceEntityId);
      if (r.targetEntityId) entityIds.add(r.targetEntityId);
      if (r.sourceClaimId) claimIds.add(r.sourceClaimId);
      if (r.targetClaimId) claimIds.add(r.targetClaimId);
      if (r.sourceDocumentId) docIds.add(r.sourceDocumentId);
      if (r.targetDocumentId) docIds.add(r.targetDocumentId);
      if (r.evidenceId) evIds.add(r.evidenceId);
      if (r.changeAnalysisId) analysisIds.add(r.changeAnalysisId);
    }

    const [entRows, clmRows, claimEvRows, docRows, evRows, analysisRows] = await Promise.all([
      entityIds.size > 0
        ? this.db
            .select()
            .from(knowledgeEntities)
            .where(inArray(knowledgeEntities.id, [...entityIds]))
        : [],
      claimIds.size > 0
        ? this.db
            .select()
            .from(claims)
            .where(inArray(claims.id, [...claimIds]))
        : [],
      claimIds.size > 0
        ? this.db
            .select({
              evidence: claimEvidence,
              sectionHeading: documentSections.heading,
              sectionPath: documentSections.sectionPath,
              sectionPageNo: documentSections.pageNo,
            })
            .from(claimEvidence)
            .leftJoin(documentSections, eq(claimEvidence.sectionId, documentSections.id))
            .where(inArray(claimEvidence.claimId, [...claimIds]))
        : [],
      docIds.size > 0
        ? this.db
            .select({ id: documents.id, filename: documents.filename })
            .from(documents)
            .where(inArray(documents.id, [...docIds]))
        : [],
      evIds.size > 0
        ? this.db
            .select({ id: claimEvidence.id, verbatimQuote: claimEvidence.verbatimQuote })
            .from(claimEvidence)
            .where(inArray(claimEvidence.id, [...evIds]))
        : [],
      analysisIds.size > 0
        ? this.db
            .select({
              id: changeAnalyses.id,
              analysisGeneration: changeAnalyses.analysisGeneration,
            })
            .from(changeAnalyses)
            .where(inArray(changeAnalyses.id, [...analysisIds]))
        : [],
    ]);

    const entMap = new Map(entRows.map((e) => [e.id, e]));
    const docMap = new Map(docRows.map((d) => [d.id, d.filename]));
    const analysisGenMap = new Map(analysisRows.map((a) => [a.id, a.analysisGeneration]));
    const evByClaimId = new Map<string, ClaimDetailRecord["evidence"]>();
    for (const row of claimEvRows) {
      const list = evByClaimId.get(row.evidence.claimId) ?? [];
      list.push(row);
      evByClaimId.set(row.evidence.claimId, list);
    }

    const clmRowMap = new Map(clmRows.map((c) => [c.id, c]));
    const clmMap = new Map(clmRows.map((c) => [c.id, c.claimStatement]));
    const clmNonOperationalMap = new Map<string, boolean>();
    for (const c of clmRows) {
      const detail: ClaimDetailRecord = {
        claim: c,
        documentFilename: docMap.get(c.documentId) ?? "document",
        evidence: evByClaimId.get(c.id) ?? [],
        decisions: [],
      };
      clmNonOperationalMap.set(c.id, classifyClaimContext(detail).kind !== "operational");
    }

    const evMap = new Map(evRows.map((e) => [e.id, e.verbatimQuote]));

    return relRows.map((rel) => {
      const srcClaim = rel.sourceClaimId ? clmRowMap.get(rel.sourceClaimId) : undefined;
      const tgtClaim = rel.targetClaimId ? clmRowMap.get(rel.targetClaimId) : undefined;
      const srcNonOp = rel.sourceClaimId
        ? (clmNonOperationalMap.get(rel.sourceClaimId) ?? false)
        : false;
      const tgtNonOp = rel.targetClaimId
        ? (clmNonOperationalMap.get(rel.targetClaimId) ?? false)
        : false;
      return {
        relationship: rel,
        sourceEntity: rel.sourceEntityId ? (entMap.get(rel.sourceEntityId) ?? null) : null,
        targetEntity: rel.targetEntityId ? (entMap.get(rel.targetEntityId) ?? null) : null,
        sourceClaimStatement: rel.sourceClaimId ? (clmMap.get(rel.sourceClaimId) ?? null) : null,
        targetClaimStatement: rel.targetClaimId ? (clmMap.get(rel.targetClaimId) ?? null) : null,
        sourceDocumentFilename: rel.sourceDocumentId
          ? (docMap.get(rel.sourceDocumentId) ?? null)
          : null,
        targetDocumentFilename: rel.targetDocumentId
          ? (docMap.get(rel.targetDocumentId) ?? null)
          : null,
        targetEvidenceQuote: rel.evidenceId ? (evMap.get(rel.evidenceId) ?? null) : null,
        analysisGeneration: rel.changeAnalysisId
          ? (analysisGenMap.get(rel.changeAnalysisId) ?? null)
          : null,
        sourceSection:
          srcClaim?.sourceSection ??
          (rel.sourceClaimId
            ? (evByClaimId.get(rel.sourceClaimId)?.[0]?.sectionHeading ?? null)
            : null),
        targetSection:
          tgtClaim?.sourceSection ??
          (rel.targetClaimId
            ? (evByClaimId.get(rel.targetClaimId)?.[0]?.sectionHeading ?? null)
            : null),
        isHistoricalContext: srcNonOp || tgtNonOp,
      };
    });
  }

  /**
   * Lists historical claim lineage (superseded and active claims sharing a logical document or supersession chain).
   */
  async getClaimTemporalHistory(claimId: string): Promise<ClaimRow[]> {
    const startRows = await this.db.select().from(claims).where(eq(claims.id, claimId)).limit(1);
    const start = startRows[0];
    if (!start) return [];

    return this.db
      .select()
      .from(claims)
      .where(
        or(
          eq(claims.id, start.id),
          eq(claims.supersededByClaimId, start.id),
          ...(start.supersededByClaimId ? [eq(claims.id, start.supersededByClaimId)] : []),
          isNull(claims.id),
        ),
      )
      .orderBy(asc(claims.observedAt));
  }
}
