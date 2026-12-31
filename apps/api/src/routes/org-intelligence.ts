import { Router } from "express";
import { z } from "zod";
import {
  ENTITY_RESOLUTION_STATUSES,
  GOVERNANCE_FINDING_STATUSES,
  GOVERNANCE_FINDING_TYPES,
  KNOWLEDGE_ENTITY_TYPES,
  KNOWLEDGE_ENTITY_VERIFICATION_STATUSES,
  KNOWLEDGE_RELATION_TYPES,
} from "../db/schema.js";
import {
  requirePermission,
  runAuthenticatedRoute,
  type TenantTransactionRunner,
} from "../middleware/auth.js";
import type { OrgIntelligenceService } from "../services/org-intelligence-service.js";

const IdParamsSchema = z.object({
  id: z.uuid("ID must be a valid UUID"),
});

const ListEntitiesQuerySchema = z.object({
  entityType: z.enum(KNOWLEDGE_ENTITY_TYPES).optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const CreateEntityBodySchema = z.object({
  entityType: z.enum(KNOWLEDGE_ENTITY_TYPES),
  canonicalName: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  aliases: z.array(z.string().trim().min(1).max(200)).max(25).optional(),
  sourceDocumentId: z.uuid().nullable().optional(),
  sourceReferences: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
  confidence: z.number().min(0).max(1).nullable().optional(),
  verificationStatus: z.enum(KNOWLEDGE_ENTITY_VERIFICATION_STATUSES).optional(),
  validFrom: z.iso.datetime().nullable().optional(),
  validUntil: z.iso.datetime().nullable().optional(),
});

const UpdateEntityBodySchema = z.object({
  canonicalName: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  verificationStatus: z.enum(KNOWLEDGE_ENTITY_VERIFICATION_STATUSES).optional(),
  confidence: z.number().min(0).max(1).nullable().optional(),
  validFrom: z.iso.datetime().nullable().optional(),
  validUntil: z.iso.datetime().nullable().optional(),
  aliasesToAdd: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
});

const CreateRelationshipBodySchema = z.object({
  relationType: z.enum(KNOWLEDGE_RELATION_TYPES),
  sourceEntityId: z.uuid(),
  targetEntityId: z.uuid(),
  sourceDocumentId: z.uuid().nullable().optional(),
  verbatimQuote: z.string().trim().max(2000).nullable().optional(),
  rationale: z.string().trim().max(1000).nullable().optional(),
  confidence: z.number().min(0).max(1).nullable().optional(),
  validFrom: z.iso.datetime().nullable().optional(),
  validUntil: z.iso.datetime().nullable().optional(),
});

const DependenciesQuerySchema = z.object({
  direction: z.enum(["downstream", "upstream", "both"]).optional(),
  maxDepth: z.coerce.number().int().min(1).max(6).optional(),
  maxPaths: z.coerce.number().int().min(1).max(200).optional(),
  includeUnverified: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v !== "false"),
  asOfDate: z.iso.datetime().optional(),
  relationTypes: z
    .string()
    .trim()
    .optional()
    .transform((raw) =>
      raw
        ? raw
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean)
        : undefined,
    )
    .pipe(z.array(z.enum(KNOWLEDGE_RELATION_TYPES)).optional()),
});

const ReviewRelationshipBodySchema = z.object({
  action: z.enum(["approve", "reject", "supersede", "correct"]),
  comment: z.string().trim().max(1000).nullable().optional(),
  relationType: z.enum(KNOWLEDGE_RELATION_TYPES).optional(),
  rationale: z.string().trim().max(1000).nullable().optional(),
});

const ListResolutionQuerySchema = z.object({
  status: z.enum(ENTITY_RESOLUTION_STATUSES).optional(),
});

const ReviewResolutionBodySchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  comment: z.string().trim().max(1000).nullable().optional(),
});

const ListGovernanceQuerySchema = z.object({
  findingType: z.enum(GOVERNANCE_FINDING_TYPES).optional(),
  status: z.enum(GOVERNANCE_FINDING_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const ReviewGovernanceBodySchema = z.object({
  status: z.enum(GOVERNANCE_FINDING_STATUSES),
  comment: z.string().trim().max(1000).nullable().optional(),
});

export interface OrgIntelligenceRouterOptions {
  orgIntelligenceService: OrgIntelligenceService;
  tenantRunner?: TenantTransactionRunner;
}

export function createOrgIntelligenceRouter({
  orgIntelligenceService,
  tenantRunner,
}: OrgIntelligenceRouterOptions): Router {
  const router = Router();

  router.get("/dashboard", requirePermission("knowledge", "read"), async (req, res) => {
    const summary = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      orgIntelligenceService.getDashboardSummary(auth.organizationId),
    );
    res.status(200).json({ summary });
  });

  router.get("/entities", requirePermission("knowledge", "read"), async (req, res) => {
    const query = ListEntitiesQuerySchema.parse(req.query);
    const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      orgIntelligenceService.listEntities({
        organizationId: auth.organizationId,
        ...(query.entityType ? { entityType: query.entityType } : {}),
        ...(query.q ? { query: query.q } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
        ...(query.offset !== undefined ? { offset: query.offset } : {}),
      }),
    );
    res.status(200).json(result);
  });

  router.post("/entities", requirePermission("knowledge", "write"), async (req, res) => {
    const body = CreateEntityBodySchema.parse(req.body ?? {});
    const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      orgIntelligenceService.createEntity({
        organizationId: auth.organizationId,
        entityType: body.entityType,
        canonicalName: body.canonicalName,
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.aliases ? { aliases: body.aliases } : {}),
        ...(body.sourceDocumentId !== undefined ? { sourceDocumentId: body.sourceDocumentId } : {}),
        ...(body.sourceReferences ? { sourceReferences: body.sourceReferences } : {}),
        ...(body.confidence !== undefined ? { confidence: body.confidence } : {}),
        ...(body.verificationStatus ? { verificationStatus: body.verificationStatus } : {}),
        ...(body.validFrom ? { validFrom: new Date(body.validFrom) } : {}),
        ...(body.validUntil ? { validUntil: new Date(body.validUntil) } : {}),
      }),
    );
    res.status(201).json(result);
  });

  router.get("/entities/:id", requirePermission("knowledge", "read"), async (req, res) => {
    const { id } = IdParamsSchema.parse(req.params);
    const query = DependenciesQuerySchema.parse(req.query);
    const detail = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      orgIntelligenceService.getEntityDetail({
        organizationId: auth.organizationId,
        entityId: id,
        ...(query.maxDepth !== undefined ? { maxDepth: query.maxDepth } : {}),
        includeUnverified: query.includeUnverified,
        ...(query.asOfDate ? { asOfDate: new Date(query.asOfDate) } : {}),
      }),
    );
    res.status(200).json(detail);
  });

  router.patch("/entities/:id", requirePermission("knowledge", "write"), async (req, res) => {
    const { id } = IdParamsSchema.parse(req.params);
    const body = UpdateEntityBodySchema.parse(req.body ?? {});
    const entity = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      orgIntelligenceService.updateEntity({
        organizationId: auth.organizationId,
        entityId: id,
        ...(body.canonicalName !== undefined ? { canonicalName: body.canonicalName } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.verificationStatus ? { verificationStatus: body.verificationStatus } : {}),
        ...(body.confidence !== undefined ? { confidence: body.confidence } : {}),
        ...(body.validFrom !== undefined
          ? { validFrom: body.validFrom ? new Date(body.validFrom) : null }
          : {}),
        ...(body.validUntil !== undefined
          ? { validUntil: body.validUntil ? new Date(body.validUntil) : null }
          : {}),
        ...(body.aliasesToAdd ? { aliasesToAdd: body.aliasesToAdd } : {}),
      }),
    );
    res.status(200).json({ entity });
  });

  router.get(
    "/entities/:id/dependencies",
    requirePermission("knowledge", "read"),
    async (req, res) => {
      const { id } = IdParamsSchema.parse(req.params);
      const query = DependenciesQuerySchema.parse(req.query);
      const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        orgIntelligenceService.discoverDependencies({
          organizationId: auth.organizationId,
          rootEntityId: id,
          ...(query.direction ? { direction: query.direction } : {}),
          ...(query.maxDepth !== undefined ? { maxDepth: query.maxDepth } : {}),
          ...(query.maxPaths !== undefined ? { maxPaths: query.maxPaths } : {}),
          ...(query.relationTypes ? { relationTypes: query.relationTypes } : {}),
          includeUnverified: query.includeUnverified,
          ...(query.asOfDate ? { asOfDate: new Date(query.asOfDate) } : {}),
        }),
      );
      res.status(200).json(result);
    },
  );

  router.post("/relationships", requirePermission("knowledge", "write"), async (req, res) => {
    const body = CreateRelationshipBodySchema.parse(req.body ?? {});
    const relationship = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      orgIntelligenceService.createRelationship({
        organizationId: auth.organizationId,
        relationType: body.relationType,
        sourceEntityId: body.sourceEntityId,
        targetEntityId: body.targetEntityId,
        ...(body.sourceDocumentId !== undefined ? { sourceDocumentId: body.sourceDocumentId } : {}),
        ...(body.verbatimQuote !== undefined ? { verbatimQuote: body.verbatimQuote } : {}),
        ...(body.rationale !== undefined ? { rationale: body.rationale } : {}),
        ...(body.confidence !== undefined ? { confidence: body.confidence } : {}),
        ...(body.validFrom ? { validFrom: new Date(body.validFrom) } : {}),
        ...(body.validUntil ? { validUntil: new Date(body.validUntil) } : {}),
        status: "proposed",
      }),
    );
    res.status(201).json({ relationship });
  });

  router.post(
    "/relationships/:id/review",
    requirePermission("knowledge", "review"),
    async (req, res) => {
      const { id } = IdParamsSchema.parse(req.params);
      const body = ReviewRelationshipBodySchema.parse(req.body ?? {});
      const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        orgIntelligenceService.reviewRelationship({
          organizationId: auth.organizationId,
          relationshipId: id,
          action: body.action,
          reviewerIdentity: auth.reviewerIdentity,
          ...(body.comment !== undefined ? { comment: body.comment } : {}),
          ...(body.relationType ? { relationType: body.relationType } : {}),
          ...(body.rationale !== undefined ? { rationale: body.rationale } : {}),
        }),
      );
      res.status(200).json(result);
    },
  );

  router.get(
    "/relationships/:id/audit",
    requirePermission("knowledge", "read"),
    async (req, res) => {
      const { id } = IdParamsSchema.parse(req.params);
      const items = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        orgIntelligenceService.listRelationshipReviewEvents({
          organizationId: auth.organizationId,
          relationshipId: id,
        }),
      );
      res.status(200).json({ items });
    },
  );

  router.post("/resolution/scan", requirePermission("knowledge", "write"), async (req, res) => {
    const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      orgIntelligenceService.scanEntityResolution(auth.organizationId),
    );
    res.status(200).json(result);
  });

  router.get("/resolution/candidates", requirePermission("knowledge", "read"), async (req, res) => {
    const query = ListResolutionQuerySchema.parse(req.query);
    const items = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      orgIntelligenceService.listResolutionCandidates({
        organizationId: auth.organizationId,
        ...(query.status ? { status: query.status } : {}),
      }),
    );
    res.status(200).json({ items });
  });

  router.post(
    "/resolution/candidates/:id/review",
    requirePermission("knowledge", "review"),
    async (req, res) => {
      const { id } = IdParamsSchema.parse(req.params);
      const body = ReviewResolutionBodySchema.parse(req.body ?? {});
      const candidate = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        orgIntelligenceService.reviewResolutionCandidate({
          organizationId: auth.organizationId,
          candidateId: id,
          decision: body.decision,
          reviewerIdentity: auth.reviewerIdentity,
          ...(body.comment !== undefined ? { comment: body.comment } : {}),
        }),
      );
      res.status(200).json({ candidate });
    },
  );

  router.post("/governance/scan", requirePermission("knowledge", "write"), async (req, res) => {
    const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      orgIntelligenceService.runGovernanceScan(auth.organizationId),
    );
    res.status(200).json(result);
  });

  router.get("/governance/findings", requirePermission("knowledge", "read"), async (req, res) => {
    const query = ListGovernanceQuerySchema.parse(req.query);
    const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      orgIntelligenceService.listGovernanceFindings({
        organizationId: auth.organizationId,
        ...(query.findingType ? { findingType: query.findingType } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
        ...(query.offset !== undefined ? { offset: query.offset } : {}),
      }),
    );
    res.status(200).json(result);
  });

  router.post(
    "/governance/findings/:id/review",
    requirePermission("knowledge", "review"),
    async (req, res) => {
      const { id } = IdParamsSchema.parse(req.params);
      const body = ReviewGovernanceBodySchema.parse(req.body ?? {});
      const finding = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        orgIntelligenceService.reviewGovernanceFinding({
          organizationId: auth.organizationId,
          findingId: id,
          status: body.status,
          reviewerIdentity: auth.reviewerIdentity,
          ...(body.comment !== undefined ? { comment: body.comment } : {}),
        }),
      );
      res.status(200).json({ finding });
    },
  );

  return router;
}
