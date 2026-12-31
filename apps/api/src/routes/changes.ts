import { Router } from "express";
import { z } from "zod";
import {
  CLAIM_REVIEW_STATUSES,
  IMPACT_CATEGORIES,
  IMPACT_CLASSIFICATIONS,
  IMPACT_RELATIONSHIP_TYPES,
  IMPACT_SEVERITY_LEVELS,
} from "../db/schema.js";
import {
  requirePermission,
  runAuthenticatedRoute,
  type RequestWithAuth,
  type TenantTransactionRunner,
} from "../middleware/auth.js";
import { AppError } from "../middleware/error-handler.js";
import {
  groupImpactFindingsByDocument,
  type ChangeAnalysisService,
} from "../services/change-service.js";

const CompareVersionsBodySchema = z.object({
  previousDocumentId: z.uuid("previousDocumentId must be a valid UUID"),
  newDocumentId: z.uuid("newDocumentId must be a valid UUID"),
  force: z.boolean().optional().default(false),
});

const AnalysisIdParamsSchema = z.object({
  analysisId: z.uuid("analysisId must be a valid UUID"),
});

const FindingIdParamsSchema = z.object({
  findingId: z.uuid("findingId must be a valid UUID"),
});

const ListAnalysesQuerySchema = z.object({
  logicalDocumentId: z.uuid("logicalDocumentId must be a valid UUID").optional(),
});

const BaseFindingsFilterSchema = z.object({
  documentId: z.uuid("documentId must be a valid UUID").optional(),
  impactCategory: z.enum(IMPACT_CATEGORIES).optional(),
  classification: z.enum(IMPACT_CLASSIFICATIONS).optional(),
  relationshipType: z.enum(IMPACT_RELATIONSHIP_TYPES).optional(),
  severity: z.enum(IMPACT_SEVERITY_LEVELS).optional(),
  reviewStatus: z.enum(CLAIM_REVIEW_STATUSES).optional(),
});

const ListAllFindingsQuerySchema = BaseFindingsFilterSchema.extend({
  analysisId: z.uuid("analysisId must be a valid UUID").optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const ReviewDecisionBodySchema = z.object({
  note: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().trim().min(1).max(120).optional(),
  expectedVersion: z.number().int().min(1).optional(),
});

export interface ChangesRouterOptions {
  changeService: ChangeAnalysisService;
  tenantRunner?: TenantTransactionRunner;
}

export function createChangesRouter({ changeService, tenantRunner }: ChangesRouterOptions): Router {
  const router = Router();

  router.post("/compare", requirePermission("change", "analyze"), async (req, res) => {
    const body = CompareVersionsBodySchema.parse(req.body ?? {});
    const authContext = (req as RequestWithAuth).authContext;
    if (!authContext) {
      throw new AppError(401, "AUTHENTICATION_REQUIRED", "Authentication is required");
    }
    const result = await changeService.triggerComparison({
      organizationId: authContext.organizationId,
      previousDocumentId: body.previousDocumentId,
      newDocumentId: body.newDocumentId,
      force: body.force,
      ...(tenantRunner
        ? {
            runInOrgScope: <T>(fn: () => Promise<T>): Promise<T> =>
              tenantRunner(authContext.organizationId, fn),
          }
        : {}),
    });
    res.status(result.skipped ? 200 : 202).json(result);
  });

  router.get("/", requirePermission("change", "read"), async (req, res) => {
    const query = ListAnalysesQuerySchema.parse(req.query);
    const items = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      changeService.listAnalyses({
        organizationId: auth.organizationId,
        ...(query.logicalDocumentId ? { logicalDocumentId: query.logicalDocumentId } : {}),
      }),
    );
    res.status(200).json({ items });
  });

  router.get("/:analysisId", requirePermission("change", "read"), async (req, res) => {
    const { analysisId } = AnalysisIdParamsSchema.parse(req.params);
    const analysis = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      changeService.getAnalysisById(analysisId, auth.organizationId),
    );
    res.status(200).json({ analysis });
  });

  router.get("/:analysisId/findings", requirePermission("change", "read"), async (req, res) => {
    const { analysisId } = AnalysisIdParamsSchema.parse(req.params);
    const query = BaseFindingsFilterSchema.parse(req.query);
    const items = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      changeService.listFindings(analysisId, {
        organizationId: auth.organizationId,
        ...(query.documentId ? { documentId: query.documentId } : {}),
        ...(query.impactCategory ? { impactCategory: query.impactCategory } : {}),
        ...(query.classification ? { classification: query.classification } : {}),
        ...(query.relationshipType ? { relationshipType: query.relationshipType } : {}),
        ...(query.severity ? { severity: query.severity } : {}),
        ...(query.reviewStatus ? { reviewStatus: query.reviewStatus } : {}),
      }),
    );
    res.status(200).json({ items, groupedItems: groupImpactFindingsByDocument(items) });
  });

  return router;
}

export function createImpactFindingsRouter({
  changeService,
  tenantRunner,
}: ChangesRouterOptions): Router {
  const router = Router();

  router.get("/", requirePermission("change", "read"), async (req, res) => {
    const query = ListAllFindingsQuerySchema.parse(req.query);
    const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      changeService.listAllFindings({
        organizationId: auth.organizationId,
        ...(query.analysisId ? { analysisId: query.analysisId } : {}),
        ...(query.documentId ? { documentId: query.documentId } : {}),
        ...(query.impactCategory ? { impactCategory: query.impactCategory } : {}),
        ...(query.classification ? { classification: query.classification } : {}),
        ...(query.relationshipType ? { relationshipType: query.relationshipType } : {}),
        ...(query.severity ? { severity: query.severity } : {}),
        ...(query.reviewStatus ? { reviewStatus: query.reviewStatus } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
        ...(query.offset !== undefined ? { offset: query.offset } : {}),
      }),
    );
    res.status(200).json({
      ...result,
      groupedItems: groupImpactFindingsByDocument(result.items),
    });
  });

  router.post("/:findingId/approve", requirePermission("change", "review"), async (req, res) => {
    const { findingId } = FindingIdParamsSchema.parse(req.params);
    const body = ReviewDecisionBodySchema.parse(req.body ?? {});
    const finding = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      changeService.reviewFinding({
        findingId,
        organizationId: auth.organizationId,
        decision: "approved",
        reviewerIdentity: auth.reviewerIdentity,
        ...(body.note ? { decisionNote: body.note } : {}),
        ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
        ...(body.expectedVersion !== undefined ? { expectedVersion: body.expectedVersion } : {}),
      }),
    );
    res.status(200).json({ finding });
  });

  router.post("/:findingId/reject", requirePermission("change", "review"), async (req, res) => {
    const { findingId } = FindingIdParamsSchema.parse(req.params);
    const body = ReviewDecisionBodySchema.parse(req.body ?? {});
    const finding = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      changeService.reviewFinding({
        findingId,
        organizationId: auth.organizationId,
        decision: "rejected",
        reviewerIdentity: auth.reviewerIdentity,
        ...(body.note ? { decisionNote: body.note } : {}),
        ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
        ...(body.expectedVersion !== undefined ? { expectedVersion: body.expectedVersion } : {}),
      }),
    );
    res.status(200).json({ finding });
  });

  router.get("/:findingId/decisions", requirePermission("change", "read"), async (req, res) => {
    const { findingId } = FindingIdParamsSchema.parse(req.params);
    const items = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      changeService.getFindingDecisions(findingId, auth.organizationId),
    );
    res.status(200).json({ findingId, items });
  });

  return router;
}
