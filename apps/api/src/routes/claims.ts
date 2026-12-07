import { Router } from "express";
import { z } from "zod";
import {
  CLAIM_CATEGORIES,
  CLAIM_REVIEW_STATUSES,
  CLAIM_VALIDATION_STATUSES,
} from "../db/schema.js";
import type { ExtractionService } from "../services/extraction-service.js";

const ClaimIdParamsSchema = z.object({
  id: z.uuid("Claim ID must be a valid UUID"),
});

const ListClaimsQuerySchema = z.object({
  documentId: z.uuid("documentId must be a valid UUID").optional(),
  reviewStatus: z.enum(CLAIM_REVIEW_STATUSES).optional(),
  validationStatus: z.enum(CLAIM_VALIDATION_STATUSES).optional(),
  category: z.enum(CLAIM_CATEGORIES).optional(),
  includeHistorical: z
    .enum(["true", "false"])
    .optional()
    .transform((val) => val === "true"),
});

const ListRejectedQuerySchema = z.object({
  documentId: z.uuid("documentId must be a valid UUID").optional(),
  runId: z.uuid("runId must be a valid UUID").optional(),
});

const ReviewDecisionBodySchema = z.object({
  note: z.string().trim().max(500).optional(),
  reviewer: z.string().trim().min(1).max(120).optional(),
});

const ExtractionStatusQuerySchema = z.object({
  documentId: z.uuid("documentId must be a valid UUID").optional(),
});

export interface ClaimsRouterOptions {
  extractionService: ExtractionService;
}

export function createClaimsRouter({ extractionService }: ClaimsRouterOptions): Router {
  const router = Router();

  router.get("/", async (req, res) => {
    const query = ListClaimsQuerySchema.parse(req.query);
    const items = await extractionService.listClaims({
      ...(query.documentId ? { documentId: query.documentId } : {}),
      ...(query.reviewStatus ? { reviewStatus: query.reviewStatus } : {}),
      ...(query.validationStatus ? { validationStatus: query.validationStatus } : {}),
      ...(query.category ? { category: query.category } : {}),
      includeHistorical: query.includeHistorical,
    });
    res.status(200).json({ items });
  });

  router.get("/rejected", async (req, res) => {
    const query = ListRejectedQuerySchema.parse(req.query);
    const items = await extractionService.listRejectedCandidates({
      ...(query.documentId ? { documentId: query.documentId } : {}),
      ...(query.runId ? { runId: query.runId } : {}),
    });
    res.status(200).json({ items });
  });

  router.get("/:id", async (req, res) => {
    const { id } = ClaimIdParamsSchema.parse(req.params);
    const claim = await extractionService.getClaimById(id);
    res.status(200).json({ claim });
  });

  router.get("/:id/evidence", async (req, res) => {
    const { id } = ClaimIdParamsSchema.parse(req.params);
    const evidence = await extractionService.getClaimEvidence(id);
    res.status(200).json({ claimId: id, evidence });
  });

  router.post("/:id/approve", async (req, res) => {
    const { id } = ClaimIdParamsSchema.parse(req.params);
    const body = ReviewDecisionBodySchema.parse(req.body ?? {});
    const claim = await extractionService.reviewClaim({
      claimId: id,
      decision: "approved",
      ...(body.reviewer ? { reviewerIdentity: body.reviewer } : {}),
      ...(body.note ? { decisionNote: body.note } : {}),
    });
    res.status(200).json({ claim });
  });

  router.post("/:id/reject", async (req, res) => {
    const { id } = ClaimIdParamsSchema.parse(req.params);
    const body = ReviewDecisionBodySchema.parse(req.body ?? {});
    const claim = await extractionService.reviewClaim({
      claimId: id,
      decision: "rejected",
      ...(body.reviewer ? { reviewerIdentity: body.reviewer } : {}),
      ...(body.note ? { decisionNote: body.note } : {}),
    });
    res.status(200).json({ claim });
  });

  return router;
}

export function createExtractionStatusRouter({ extractionService }: ClaimsRouterOptions): Router {
  const router = Router();

  router.get("/status", async (req, res) => {
    const query = ExtractionStatusQuerySchema.parse(req.query);
    const status = await extractionService.getStatusAndUsage(
      query.documentId ? { documentId: query.documentId } : undefined,
    );
    res.status(200).json(status);
  });

  return router;
}
