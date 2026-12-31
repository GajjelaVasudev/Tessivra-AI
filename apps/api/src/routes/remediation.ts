import { Router } from "express";
import { z } from "zod";
import { REMEDIATION_PROPOSAL_STATUSES, REMEDIATION_SKILL_IDS } from "../db/remediation-schema.js";
import {
  requirePermission,
  runAuthenticatedRoute,
  type TenantTransactionRunner,
} from "../middleware/auth.js";
import { AppError } from "../middleware/error-handler.js";
import type { RemediationService } from "../services/remediation-service.js";

const IdParamsSchema = z.object({
  id: z.uuid("ID must be a valid UUID"),
});

const RequestProposalBodySchema = z.object({
  findingId: z.uuid(),
  skillId: z.enum(REMEDIATION_SKILL_IDS),
});

const ListProposalsQuerySchema = z.object({
  findingId: z.uuid().optional(),
  status: z.enum(REMEDIATION_PROPOSAL_STATUSES).optional(),
  targetDocumentId: z.uuid().optional(),
});

const ApproveProposalBodySchema = z.object({
  expectedContentHash: z.string().regex(/^[0-9a-f]{64}$/, "Expected 64-char SHA-256 hex hash"),
  note: z.string().trim().max(1000).nullable().optional(),
});

const RejectProposalBodySchema = z.object({
  expectedContentHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/, "Expected 64-char SHA-256 hex hash")
    .optional(),
  note: z.string().trim().min(1, "Rejection reason is required").max(1000),
});

const MarkAppliedBodySchema = z.object({
  note: z.string().trim().max(1000).nullable().optional(),
});

export interface RemediationRouterOptions {
  remediationService: RemediationService;
  tenantRunner?: TenantTransactionRunner;
}

export function createRemediationRouter({
  remediationService,
  tenantRunner,
}: RemediationRouterOptions): Router {
  const router = Router();

  router.get("/skills", requirePermission("proposal", "read"), (_req, res) => {
    res.status(200).json({ skills: remediationService.listSkills() });
  });

  router.post("/proposals", requirePermission("skill", "run"), async (req, res) => {
    const body = RequestProposalBodySchema.parse(req.body ?? {});
    // Commit proposal row inside tenant transaction FIRST so fast pg-boss workers never race an uncommitted row
    const proposal = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      remediationService.createQueuedProposal({
        organizationId: auth.organizationId,
        findingId: body.findingId,
        skillId: body.skillId,
        requestedBy: auth.reviewerIdentity,
        requestedByUserId: auth.userId,
      }),
    );
    await remediationService.enqueueProposal(proposal);
    res.status(202).json({ proposal });
  });

  router.get("/proposals", requirePermission("proposal", "read"), async (req, res) => {
    const query = ListProposalsQuerySchema.parse(req.query);
    const items = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      remediationService.listProposals({
        organizationId: auth.organizationId,
        ...(query.findingId ? { findingId: query.findingId } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.targetDocumentId ? { targetDocumentId: query.targetDocumentId } : {}),
      }),
    );
    res.status(200).json({ items });
  });

  router.get("/proposals/:id", requirePermission("proposal", "read"), async (req, res) => {
    const { id } = IdParamsSchema.parse(req.params);
    const detail = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      remediationService.getProposalDetail(auth.organizationId, id),
    );
    if (!detail) {
      throw new AppError(404, "PROPOSAL_NOT_FOUND", "Remediation proposal not found");
    }
    res.status(200).json(detail);
  });

  router.post(
    "/proposals/:id/approve",
    requirePermission("proposal", "approve"),
    async (req, res) => {
      const { id } = IdParamsSchema.parse(req.params);
      const body = ApproveProposalBodySchema.parse(req.body ?? {});
      const outcome = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        remediationService
          .approveProposal({
            organizationId: auth.organizationId,
            proposalId: id,
            expectedContentHash: body.expectedContentHash,
            note: body.note ?? null,
            reviewerIdentity: auth.reviewerIdentity,
            reviewerUserId: auth.userId,
          })
          .then(
            (detail) => ({ kind: "ok" as const, detail }),
            (err: unknown) => {
              if (err instanceof AppError && err.code === "PROPOSAL_STALE") {
                return { kind: "stale" as const, error: err };
              }
              throw err;
            },
          ),
      );
      if (outcome.kind === "stale") {
        throw outcome.error;
      }
      res.status(200).json(outcome.detail);
    },
  );

  router.post(
    "/proposals/:id/reject",
    requirePermission("proposal", "reject"),
    async (req, res) => {
      const { id } = IdParamsSchema.parse(req.params);
      const body = RejectProposalBodySchema.parse(req.body ?? {});
      const detail = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        remediationService.rejectProposal({
          organizationId: auth.organizationId,
          proposalId: id,
          ...(body.expectedContentHash ? { expectedContentHash: body.expectedContentHash } : {}),
          note: body.note,
          reviewerIdentity: auth.reviewerIdentity,
          reviewerUserId: auth.userId,
        }),
      );
      res.status(200).json(detail);
    },
  );

  router.post(
    "/proposals/:id/mark-applied",
    requirePermission("proposal", "apply"),
    async (req, res) => {
      const { id } = IdParamsSchema.parse(req.params);
      const body = MarkAppliedBodySchema.parse(req.body ?? {});
      const detail = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        remediationService.markManuallyApplied({
          organizationId: auth.organizationId,
          proposalId: id,
          actorIdentity: auth.reviewerIdentity,
          actorUserId: auth.userId,
          note: body.note ?? null,
        }),
      );
      res.status(200).json(detail);
    },
  );

  return router;
}
