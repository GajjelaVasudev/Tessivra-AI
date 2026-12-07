import { Router } from "express";
import { z } from "zod";
import {
  CLAIM_CATEGORIES,
  KNOWLEDGE_ENTITY_TYPES,
  KNOWLEDGE_RELATION_TYPES,
  KNOWLEDGE_RELATIONSHIP_STATUSES,
} from "../db/schema.js";
import type { KnowledgeService } from "../services/knowledge-service.js";

const EntityIdParamsSchema = z.object({
  id: z.uuid("Entity ID must be a valid UUID"),
});

const RelationshipIdParamsSchema = z.object({
  id: z.uuid("Relationship ID must be a valid UUID"),
});

const ListEntitiesQuerySchema = z.object({
  organizationId: z.string().trim().min(1).max(120).optional(),
  entityType: z.enum(KNOWLEDGE_ENTITY_TYPES).optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const ListRelationshipsQuerySchema = z.object({
  organizationId: z.string().trim().min(1).max(120).optional(),
  relationType: z.enum(KNOWLEDGE_RELATION_TYPES).optional(),
  status: z.enum(KNOWLEDGE_RELATIONSHIP_STATUSES).optional(),
  documentId: z.uuid("documentId must be a valid UUID").optional(),
  claimId: z.uuid("claimId must be a valid UUID").optional(),
  entityId: z.uuid("entityId must be a valid UUID").optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const SearchKnowledgeQuerySchema = z.object({
  q: z.string().trim().max(500).optional(),
  mode: z.enum(["hybrid", "fts", "vector"]).optional().default("hybrid"),
  organizationId: z.string().trim().min(1).max(120).optional(),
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
  organizationId: z.string().trim().min(1).max(120).optional(),
  documentId: z.uuid("documentId must be a valid UUID").optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const ReviewRelationshipBodySchema = z.object({
  reviewer: z.string().trim().min(1).max(120).optional(),
});

export interface KnowledgeRouterOptions {
  knowledgeService: KnowledgeService;
}

export function createKnowledgeRouter({ knowledgeService }: KnowledgeRouterOptions): Router {
  const router = Router();

  router.get("/entities", async (req, res) => {
    const query = ListEntitiesQuerySchema.parse(req.query);
    const result = await knowledgeService.listEntities({
      ...(query.organizationId ? { organizationId: query.organizationId } : {}),
      ...(query.entityType ? { entityType: query.entityType } : {}),
      ...(query.q ? { query: query.q } : {}),
      ...(query.limit !== undefined ? { limit: query.limit } : {}),
      ...(query.offset !== undefined ? { offset: query.offset } : {}),
    });
    res.status(200).json(result);
  });

  router.get("/entities/:id", async (req, res) => {
    const { id } = EntityIdParamsSchema.parse(req.params);
    const detail = await knowledgeService.getEntityById(id);
    res.status(200).json(detail);
  });

  router.get("/relationships", async (req, res) => {
    const query = ListRelationshipsQuerySchema.parse(req.query);
    const result = await knowledgeService.listRelationships({
      ...(query.organizationId ? { organizationId: query.organizationId } : {}),
      ...(query.relationType ? { relationType: query.relationType } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.documentId ? { documentId: query.documentId } : {}),
      ...(query.claimId ? { claimId: query.claimId } : {}),
      ...(query.entityId ? { entityId: query.entityId } : {}),
      ...(query.limit !== undefined ? { limit: query.limit } : {}),
      ...(query.offset !== undefined ? { offset: query.offset } : {}),
    });
    res.status(200).json(result);
  });

  router.get("/contradictions", async (req, res) => {
    const query = ListRelationshipsQuerySchema.parse(req.query);
    const result = await knowledgeService.listRelationships({
      relationType: "contradicts_claim",
      ...(query.organizationId ? { organizationId: query.organizationId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.documentId ? { documentId: query.documentId } : {}),
      ...(query.limit !== undefined ? { limit: query.limit } : {}),
      ...(query.offset !== undefined ? { offset: query.offset } : {}),
    });
    res.status(200).json(result);
  });

  router.get("/supersessions", async (req, res) => {
    const query = ListRelationshipsQuerySchema.parse(req.query);
    const result = await knowledgeService.listRelationships({
      relationType: "supersedes_claim",
      ...(query.organizationId ? { organizationId: query.organizationId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.documentId ? { documentId: query.documentId } : {}),
      ...(query.limit !== undefined ? { limit: query.limit } : {}),
      ...(query.offset !== undefined ? { offset: query.offset } : {}),
    });
    res.status(200).json(result);
  });

  router.post("/relationships/:id/approve", async (req, res) => {
    const { id } = RelationshipIdParamsSchema.parse(req.params);
    const body = ReviewRelationshipBodySchema.parse(req.body ?? {});
    const relationship = await knowledgeService.reviewRelationship({
      relationshipId: id,
      decision: "confirmed",
      ...(body.reviewer ? { reviewerIdentity: body.reviewer } : {}),
    });
    res.status(200).json({ relationship });
  });

  router.post("/relationships/:id/reject", async (req, res) => {
    const { id } = RelationshipIdParamsSchema.parse(req.params);
    const body = ReviewRelationshipBodySchema.parse(req.body ?? {});
    const relationship = await knowledgeService.reviewRelationship({
      relationshipId: id,
      decision: "rejected",
      ...(body.reviewer ? { reviewerIdentity: body.reviewer } : {}),
    });
    res.status(200).json({ relationship });
  });

  router.get("/search", async (req, res) => {
    const query = SearchKnowledgeQuerySchema.parse(req.query);
    const result = await knowledgeService.searchKnowledge({
      ...(query.q ? { query: query.q } : {}),
      mode: query.mode,
      ...(query.organizationId ? { organizationId: query.organizationId } : {}),
      ...(query.documentId ? { documentId: query.documentId } : {}),
      ...(query.entityId ? { entityId: query.entityId } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.reviewStatus ? { reviewStatus: query.reviewStatus } : {}),
      includeHistorical: query.includeHistorical,
      ...(query.limit !== undefined ? { limit: query.limit } : {}),
      ...(query.offset !== undefined ? { offset: query.offset } : {}),
    });
    res.status(200).json(result);
  });

  router.post("/embeddings/sync", async (req, res) => {
    const body = SyncEmbeddingsBodySchema.parse(req.body ?? {});
    const result = await knowledgeService.syncEmbeddings({
      ...(body.organizationId ? { organizationId: body.organizationId } : {}),
      ...(body.documentId ? { documentId: body.documentId } : {}),
      ...(body.limit !== undefined ? { limit: body.limit } : {}),
    });
    res.status(200).json(result);
  });

  const ScanContradictionsBodySchema = z.object({
    organizationId: z.string().trim().min(1).max(120).optional(),
  });

  router.post("/contradictions/scan", async (req, res) => {
    const body = ScanContradictionsBodySchema.parse(req.body ?? {});
    const result = await knowledgeService.scanContradictions(body.organizationId);
    res.status(200).json(result);
  });

  return router;
}
