import { Router } from "express";
import { z } from "zod";
import {
  CLAIM_CATEGORIES,
  CLAIM_REVIEW_STATUSES,
  CLAIM_VALIDATION_STATUSES,
} from "../db/schema.js";
import {
  requirePermission,
  runAuthenticatedRoute,
  type TenantTransactionRunner,
} from "../middleware/auth.js";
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
});

const ExtractionStatusQuerySchema = z.object({
  documentId: z.uuid("documentId must be a valid UUID").optional(),
});

export interface ClaimsRouterOptions {
  extractionService: ExtractionService;
  tenantRunner?: TenantTransactionRunner;
}

export function createClaimsRouter({
  extractionService,
  tenantRunner,
}: ClaimsRouterOptions): Router {
  const router = Router();

  router.get("/", requirePermission("claim", "read"), async (req, res) => {
    const query = ListClaimsQuerySchema.parse(req.query);
    const items = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      extractionService.listClaims({
        organizationId: auth.organizationId,
        ...(query.documentId ? { documentId: query.documentId } : {}),
        ...(query.reviewStatus ? { reviewStatus: query.reviewStatus } : {}),
        ...(query.validationStatus ? { validationStatus: query.validationStatus } : {}),
        ...(query.category ? { category: query.category } : {}),
        includeHistorical: query.includeHistorical,
      }),
    );
    res.status(200).json({ items });
  });

  router.get("/rejected", requirePermission("claim", "read"), async (req, res) => {
    const query = ListRejectedQuerySchema.parse(req.query);
    const items = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      extractionService.listRejectedCandidates({
        organizationId: auth.organizationId,
        ...(query.documentId ? { documentId: query.documentId } : {}),
        ...(query.runId ? { runId: query.runId } : {}),
      }),
    );
    res.status(200).json({ items });
  });

  router.get("/:id", requirePermission("claim", "read"), async (req, res) => {
    const { id } = ClaimIdParamsSchema.parse(req.params);
    const claim = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      extractionService.getClaimById(id, auth.organizationId),
    );
    res.status(200).json({ claim });
  });

  router.get("/:id/evidence", requirePermission("claim", "read"), async (req, res) => {
    const { id } = ClaimIdParamsSchema.parse(req.params);
    const evidence = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      extractionService.getClaimEvidence(id, auth.organizationId),
    );
    res.status(200).json({ claimId: id, evidence });
  });

  router.post("/:id/approve", requirePermission("claim", "review"), async (req, res) => {
    const { id } = ClaimIdParamsSchema.parse(req.params);
    const body = ReviewDecisionBodySchema.parse(req.body ?? {});
    const claim = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      extractionService.reviewClaim({
        claimId: id,
        organizationId: auth.organizationId,
        decision: "approved",
        reviewerIdentity: auth.reviewerIdentity,
        ...(body.note ? { decisionNote: body.note } : {}),
      }),
    );
    res.status(200).json({ claim });
  });

  router.post("/:id/reject", requirePermission("claim", "review"), async (req, res) => {
    const { id } = ClaimIdParamsSchema.parse(req.params);
    const body = ReviewDecisionBodySchema.parse(req.body ?? {});
    const claim = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      extractionService.reviewClaim({
        claimId: id,
        organizationId: auth.organizationId,
        decision: "rejected",
        reviewerIdentity: auth.reviewerIdentity,
        ...(body.note ? { decisionNote: body.note } : {}),
      }),
    );
    res.status(200).json({ claim });
  });

  return router;
}

export function createExtractionStatusRouter({
  extractionService,
  tenantRunner,
}: ClaimsRouterOptions): Router {
  const router = Router();

  router.get("/status", requirePermission("claim", "read"), async (req, res) => {
    const query = ExtractionStatusQuerySchema.parse(req.query);
    const status = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      extractionService.getStatusAndUsage({
        organizationId: auth.organizationId,
        ...(query.documentId ? { documentId: query.documentId } : {}),
      }),
    );
    res.status(200).json(status);
  });

  return router;
}
