import { Router } from "express";
import { z } from "zod";
import {
  CLAIM_REVIEW_STATUSES,
  IMPACT_CATEGORIES,
  IMPACT_CLASSIFICATIONS,
  IMPACT_RELATIONSHIP_TYPES,
  IMPACT_SEVERITY_LEVELS,
} from "../db/schema.js";
import type { ChangeAnalysisService } from "../services/change-service.js";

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
  organizationId: z.string().trim().min(1).max(120).optional(),
});

const BaseFindingsFilterSchema = z.object({
  organizationId: z.string().trim().min(1).max(120).optional(),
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
  reviewer: z.string().trim().min(1).max(120).optional(),
  idempotencyKey: z.string().trim().min(1).max(120).optional(),
  expectedVersion: z.number().int().min(1).optional(),
  organizationId: z.string().trim().min(1).max(120).optional(),
});

const FindingDecisionsQuerySchema = z.object({
  organizationId: z.string().trim().min(1).max(120).optional(),
});

export interface ChangesRouterOptions {
  changeService: ChangeAnalysisService;
}

export function createChangesRouter({ changeService }: ChangesRouterOptions): Router {
  const router = Router();

  router.post("/compare", async (req, res) => {
    const body = CompareVersionsBodySchema.parse(req.body ?? {});
    const result = await changeService.triggerComparison({
      previousDocumentId: body.previousDocumentId,
      newDocumentId: body.newDocumentId,
      force: body.force,
    });
    res.status(result.skipped ? 200 : 202).json(result);
  });

  router.get("/", async (req, res) => {
    const query = ListAnalysesQuerySchema.parse(req.query);
    const items = await changeService.listAnalyses({
      ...(query.logicalDocumentId ? { logicalDocumentId: query.logicalDocumentId } : {}),
      ...(query.organizationId ? { organizationId: query.organizationId } : {}),
    });
    res.status(200).json({ items });
  });

  router.get("/:analysisId", async (req, res) => {
    const { analysisId } = AnalysisIdParamsSchema.parse(req.params);
    const query = FindingDecisionsQuerySchema.parse(req.query);
    const analysis = await changeService.getAnalysisById(analysisId, query.organizationId);
    res.status(200).json({ analysis });
  });

  router.get("/:analysisId/findings", async (req, res) => {
    const { analysisId } = AnalysisIdParamsSchema.parse(req.params);
    const query = BaseFindingsFilterSchema.parse(req.query);
    const items = await changeService.listFindings(analysisId, {
      ...(query.organizationId ? { organizationId: query.organizationId } : {}),
      ...(query.documentId ? { documentId: query.documentId } : {}),
      ...(query.impactCategory ? { impactCategory: query.impactCategory } : {}),
      ...(query.classification ? { classification: query.classification } : {}),
      ...(query.relationshipType ? { relationshipType: query.relationshipType } : {}),
      ...(query.severity ? { severity: query.severity } : {}),
      ...(query.reviewStatus ? { reviewStatus: query.reviewStatus } : {}),
    });
    res.status(200).json({ items });
  });

  return router;
}

export function createImpactFindingsRouter({ changeService }: ChangesRouterOptions): Router {
  const router = Router();

  router.get("/", async (req, res) => {
    const query = ListAllFindingsQuerySchema.parse(req.query);
    const result = await changeService.listAllFindings({
      ...(query.organizationId ? { organizationId: query.organizationId } : {}),
      ...(query.analysisId ? { analysisId: query.analysisId } : {}),
      ...(query.documentId ? { documentId: query.documentId } : {}),
      ...(query.impactCategory ? { impactCategory: query.impactCategory } : {}),
      ...(query.classification ? { classification: query.classification } : {}),
      ...(query.relationshipType ? { relationshipType: query.relationshipType } : {}),
      ...(query.severity ? { severity: query.severity } : {}),
      ...(query.reviewStatus ? { reviewStatus: query.reviewStatus } : {}),
      ...(query.limit !== undefined ? { limit: query.limit } : {}),
      ...(query.offset !== undefined ? { offset: query.offset } : {}),
    });
    res.status(200).json(result);
  });

  router.post("/:findingId/approve", async (req, res) => {
    const { findingId } = FindingIdParamsSchema.parse(req.params);
    const body = ReviewDecisionBodySchema.parse(req.body ?? {});
    const finding = await changeService.reviewFinding({
      findingId,
      decision: "approved",
      ...(body.reviewer ? { reviewerIdentity: body.reviewer } : {}),
      ...(body.note ? { decisionNote: body.note } : {}),
      ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
      ...(body.expectedVersion !== undefined ? { expectedVersion: body.expectedVersion } : {}),
      ...(body.organizationId ? { organizationId: body.organizationId } : {}),
    });
    res.status(200).json({ finding });
  });

  router.post("/:findingId/reject", async (req, res) => {
    const { findingId } = FindingIdParamsSchema.parse(req.params);
    const body = ReviewDecisionBodySchema.parse(req.body ?? {});
    const finding = await changeService.reviewFinding({
      findingId,
      decision: "rejected",
      ...(body.reviewer ? { reviewerIdentity: body.reviewer } : {}),
      ...(body.note ? { decisionNote: body.note } : {}),
      ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
      ...(body.expectedVersion !== undefined ? { expectedVersion: body.expectedVersion } : {}),
      ...(body.organizationId ? { organizationId: body.organizationId } : {}),
    });
    res.status(200).json({ finding });
  });

  router.get("/:findingId/decisions", async (req, res) => {
    const { findingId } = FindingIdParamsSchema.parse(req.params);
    const query = FindingDecisionsQuerySchema.parse(req.query);
    const items = await changeService.getFindingDecisions(findingId, query.organizationId);
    res.status(200).json({ findingId, items });
  });

  return router;
}
