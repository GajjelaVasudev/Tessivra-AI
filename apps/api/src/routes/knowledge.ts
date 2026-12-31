import { Router } from "express";
import { z } from "zod";
import {
  CLAIM_CATEGORIES,
  KNOWLEDGE_ENTITY_TYPES,
  KNOWLEDGE_RELATION_TYPES,
  KNOWLEDGE_RELATIONSHIP_STATUSES,
} from "../db/schema.js";
import {
  requirePermission,
  runAuthenticatedRoute,
  type TenantTransactionRunner,
} from "../middleware/auth.js";
import type { KnowledgeService } from "../services/knowledge-service.js";

const EntityIdParamsSchema = z.object({
  id: z.uuid("Entity ID must be a valid UUID"),
});

const RelationshipIdParamsSchema = z.object({
  id: z.uuid("Relationship ID must be a valid UUID"),
});

const ListEntitiesQuerySchema = z.object({
  entityType: z.enum(KNOWLEDGE_ENTITY_TYPES).optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const ListRelationshipsQuerySchema = z.object({
  relationType: z.enum(KNOWLEDGE_RELATION_TYPES).optional(),
  status: z.enum(KNOWLEDGE_RELATIONSHIP_STATUSES).optional(),
  documentId: z.uuid("documentId must be a valid UUID").optional(),
  claimId: z.uuid("claimId must be a valid UUID").optional(),
  entityId: z.uuid("entityId must be a valid UUID").optional(),
  analysisId: z.uuid("analysisId must be a valid UUID").optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const SearchKnowledgeQuerySchema = z.object({
  q: z.string().trim().max(500).optional(),
  mode: z.enum(["hybrid", "fts", "vector"]).optional().default("hybrid"),
  documentId: z.uuid("documentId must be a valid UUID").optional(),
  entityId: z.uuid("entityId must be a valid UUID").optional(),
  category: z.enum(CLAIM_CATEGORIES).optional(),
  reviewStatus: z.enum(["approved", "proposed", "non_rejected"]).optional(),
  includeHistorical: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const SyncEmbeddingsBodySchema = z.object({
  documentId: z.uuid("documentId must be a valid UUID").optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export interface KnowledgeRouterOptions {
  knowledgeService: KnowledgeService;
  tenantRunner?: TenantTransactionRunner;
}

export function createKnowledgeRouter({
  knowledgeService,
  tenantRunner,
}: KnowledgeRouterOptions): Router {
  const router = Router();

  router.get("/entities", requirePermission("knowledge", "read"), async (req, res) => {
    const query = ListEntitiesQuerySchema.parse(req.query);
    const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      knowledgeService.listEntities({
        organizationId: auth.organizationId,
        ...(query.entityType ? { entityType: query.entityType } : {}),
        ...(query.q ? { query: query.q } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
        ...(query.offset !== undefined ? { offset: query.offset } : {}),
      }),
    );
    res.status(200).json(result);
  });

  router.get("/entities/:id", requirePermission("knowledge", "read"), async (req, res) => {
    const { id } = EntityIdParamsSchema.parse(req.params);
    const detail = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      knowledgeService.getEntityById(id, auth.organizationId),
    );
    res.status(200).json(detail);
  });

  router.get("/relationships", requirePermission("knowledge", "read"), async (req, res) => {
    const query = ListRelationshipsQuerySchema.parse(req.query);
    const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      knowledgeService.listRelationships({
        organizationId: auth.organizationId,
        ...(query.relationType ? { relationType: query.relationType } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.documentId ? { documentId: query.documentId } : {}),
        ...(query.claimId ? { claimId: query.claimId } : {}),
        ...(query.entityId ? { entityId: query.entityId } : {}),
        ...(query.analysisId ? { analysisId: query.analysisId } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
        ...(query.offset !== undefined ? { offset: query.offset } : {}),
      }),
    );
    res.status(200).json(result);
  });

  router.get("/contradictions", requirePermission("knowledge", "read"), async (req, res) => {
    const query = ListRelationshipsQuerySchema.parse(req.query);
    const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      knowledgeService.listRelationships({
        organizationId: auth.organizationId,
        relationType: "contradicts_claim",
        ...(query.status ? { status: query.status } : {}),
        ...(query.documentId ? { documentId: query.documentId } : {}),
        ...(query.analysisId ? { analysisId: query.analysisId } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
        ...(query.offset !== undefined ? { offset: query.offset } : {}),
      }),
    );
    res.status(200).json(result);
  });

  router.get("/supersessions", requirePermission("knowledge", "read"), async (req, res) => {
    const query = ListRelationshipsQuerySchema.parse(req.query);
    const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      knowledgeService.listRelationships({
        organizationId: auth.organizationId,
        relationType: "supersedes_claim",
        ...(query.status ? { status: query.status } : {}),
        ...(query.documentId ? { documentId: query.documentId } : {}),
        ...(query.analysisId ? { analysisId: query.analysisId } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
        ...(query.offset !== undefined ? { offset: query.offset } : {}),
      }),
    );
    res.status(200).json(result);
  });

  router.post(
    "/relationships/:id/approve",
    requirePermission("knowledge", "review"),
    async (req, res) => {
      const { id } = RelationshipIdParamsSchema.parse(req.params);
      const relationship = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        knowledgeService.reviewRelationship({
          relationshipId: id,
          organizationId: auth.organizationId,
          decision: "confirmed",
          reviewerIdentity: auth.reviewerIdentity,
        }),
      );
      res.status(200).json({ relationship });
    },
  );

  router.post(
    "/relationships/:id/reject",
    requirePermission("knowledge", "review"),
    async (req, res) => {
      const { id } = RelationshipIdParamsSchema.parse(req.params);
      const relationship = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        knowledgeService.reviewRelationship({
          relationshipId: id,
          organizationId: auth.organizationId,
          decision: "rejected",
          reviewerIdentity: auth.reviewerIdentity,
        }),
      );
      res.status(200).json({ relationship });
    },
  );

  router.get("/search", requirePermission("knowledge", "read"), async (req, res) => {
    const query = SearchKnowledgeQuerySchema.parse(req.query);
    const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      knowledgeService.searchKnowledge({
        organizationId: auth.organizationId,
        ...(query.q ? { query: query.q } : {}),
        mode: query.mode,
        ...(query.documentId ? { documentId: query.documentId } : {}),
        ...(query.entityId ? { entityId: query.entityId } : {}),
        ...(query.category ? { category: query.category } : {}),
        ...(query.reviewStatus ? { reviewStatus: query.reviewStatus } : {}),
        includeHistorical: query.includeHistorical,
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
        ...(query.offset !== undefined ? { offset: query.offset } : {}),
      }),
    );
    res.status(200).json(result);
  });

  router.post("/embeddings/sync", requirePermission("knowledge", "write"), async (req, res) => {
    const body = SyncEmbeddingsBodySchema.parse(req.body ?? {});
    const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      knowledgeService.syncEmbeddings({
        organizationId: auth.organizationId,
        ...(body.documentId ? { documentId: body.documentId } : {}),
        ...(body.limit !== undefined ? { limit: body.limit } : {}),
      }),
    );
    res.status(200).json(result);
  });

  router.post("/contradictions/scan", requirePermission("knowledge", "write"), async (req, res) => {
    const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      knowledgeService.scanContradictions(auth.organizationId),
    );
    res.status(200).json(result);
  });

  return router;
}
