import { Router } from "express";
import { z } from "zod";
import { CLAIM_REVIEW_STATUSES, IMPACT_CLASSIFICATIONS } from "../db/schema.js";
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
});

const ListFindingsQuerySchema = z.object({
  classification: z.enum(IMPACT_CLASSIFICATIONS).optional(),
  reviewStatus: z.enum(CLAIM_REVIEW_STATUSES).optional(),
});

const ReviewDecisionBodySchema = z.object({
  note: z.string().trim().max(500).optional(),
  reviewer: z.string().trim().min(1).max(120).optional(),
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
    const items = await changeService.listAnalyses(
      query.logicalDocumentId ? { logicalDocumentId: query.logicalDocumentId } : undefined,
    );
    res.status(200).json({ items });
  });

  router.get("/:analysisId", async (req, res) => {
    const { analysisId } = AnalysisIdParamsSchema.parse(req.params);
    const analysis = await changeService.getAnalysisById(analysisId);
    res.status(200).json({ analysis });
  });

  router.get("/:analysisId/findings", async (req, res) => {
    const { analysisId } = AnalysisIdParamsSchema.parse(req.params);
    const query = ListFindingsQuerySchema.parse(req.query);
    const items = await changeService.listFindings(analysisId, {
      ...(query.classification ? { classification: query.classification } : {}),
      ...(query.reviewStatus ? { reviewStatus: query.reviewStatus } : {}),
    });
    res.status(200).json({ items });
  });

  return router;
}

export function createImpactFindingsRouter({ changeService }: ChangesRouterOptions): Router {
  const router = Router();

  router.post("/:findingId/approve", async (req, res) => {
    const { findingId } = FindingIdParamsSchema.parse(req.params);
    const body = ReviewDecisionBodySchema.parse(req.body ?? {});
    const finding = await changeService.reviewFinding({
      findingId,
      decision: "approved",
      ...(body.reviewer ? { reviewerIdentity: body.reviewer } : {}),
      ...(body.note ? { decisionNote: body.note } : {}),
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
    });
    res.status(200).json({ finding });
  });

  router.get("/:findingId/decisions", async (req, res) => {
    const { findingId } = FindingIdParamsSchema.parse(req.params);
    const items = await changeService.getFindingDecisions(findingId);
    res.status(200).json({ findingId, items });
  });

  return router;
}
