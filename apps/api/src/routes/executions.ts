import { Router } from "express";
import {
  CancelExecutionBodySchema,
  CreateExecutionBodySchema,
  ExecutionIdParamsSchema,
  ListExecutionsQuerySchema,
} from "../execution/execution-schemas.js";
import type { ExecutionService } from "../execution/execution-service.js";
import {
  requirePermission,
  runAuthenticatedRoute,
  type TenantTransactionRunner,
} from "../middleware/auth.js";
import { AppError } from "../middleware/error-handler.js";

export interface ExecutionsRouterOptions {
  executionService: ExecutionService;
  tenantRunner?: TenantTransactionRunner;
}

export function createExecutionsRouter({
  executionService,
  tenantRunner,
}: ExecutionsRouterOptions): Router {
  const router = Router();

  router.get("/", requirePermission("execution", "read"), async (req, res) => {
    const query = ListExecutionsQuerySchema.parse(req.query);
    const items = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      executionService.listExecutions({
        organizationId: auth.organizationId,
        ...(query.proposalId ? { proposalId: query.proposalId } : {}),
        ...(query.status ? { status: query.status } : {}),
      }),
    );
    res.status(200).json({ items });
  });

  router.post("/", requirePermission("execution", "run"), async (req, res) => {
    const body = CreateExecutionBodySchema.parse(req.body ?? {});

    // Step 1: Short tenant DB precheck (no GitHub HTTP calls inside DB transaction)
    const precheckOutcome = await runAuthenticatedRoute(req, tenantRunner, async (auth) => {
      const result = await executionService.validateAndPreparePrecheck({
        organizationId: auth.organizationId,
        proposalId: body.proposalId,
        expectedContentHash: body.expectedContentHash,
        repositoryOwner: body.repositoryOwner,
        repositoryName: body.repositoryName,
        targetBranch: body.targetBranch,
        targetFilePath: body.targetFilePath,
      });
      return {
        organizationId: auth.organizationId,
        reviewerIdentity: auth.reviewerIdentity,
        userId: auth.userId,
        ...result,
      };
    });

    if (precheckOutcome.existingExecution) {
      res.status(200).json({
        execution: precheckOutcome.existingExecution,
        reused: true,
      });
      return;
    }

    // Step 2: Fetch remote branch SHA + file content outside any DB transaction
    const snapshotData = await executionService.buildSnapshotFromRemote({
      organizationId: precheckOutcome.organizationId,
      initiatedByUserId: precheckOutcome.userId,
      precheck: precheckOutcome.precheck,
    });

    // Step 3: Commit immutable execution snapshot + audit events atomically
    const persisted = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      executionService.persistQueuedExecution({
        id: snapshotData.id,
        organizationId: auth.organizationId,
        proposalId: precheckOutcome.precheck.proposalId,
        approvalId: precheckOutcome.precheck.approvalId,
        initiatedBy: auth.reviewerIdentity,
        initiatedByUserId: auth.userId,
        idempotencyKey: precheckOutcome.precheck.idempotencyKey,
        snapshot: snapshotData.snapshot,
        snapshotHash: snapshotData.snapshotHash,
      }),
    );

    // Step 4: Enqueue pg-boss job strictly AFTER database commit
    if (persisted.created) {
      await executionService.enqueueExecution(persisted.execution);
    }

    res.status(persisted.created ? 202 : 200).json({
      execution: persisted.execution,
      reused: !persisted.created,
    });
  });

  router.get("/:id", requirePermission("execution", "read"), async (req, res) => {
    const { id } = ExecutionIdParamsSchema.parse(req.params);
    const detail = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      executionService.getExecutionDetail(auth.organizationId, id),
    );
    if (!detail) {
      throw new AppError(404, "EXECUTION_NOT_FOUND", "Execution not found");
    }
    res.status(200).json(detail);
  });

  router.get("/:id/events", requirePermission("execution", "read"), async (req, res) => {
    const { id } = ExecutionIdParamsSchema.parse(req.params);
    const detail = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      executionService.getExecutionDetail(auth.organizationId, id),
    );
    if (!detail) {
      throw new AppError(404, "EXECUTION_NOT_FOUND", "Execution not found");
    }
    res.status(200).json({ events: detail.events });
  });

  router.post("/:id/retry", requirePermission("execution", "run"), async (req, res) => {
    const { id } = ExecutionIdParamsSchema.parse(req.params);
    const execution = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      executionService.prepareRetry({
        organizationId: auth.organizationId,
        executionId: id,
        actorUserId: auth.userId,
      }),
    );
    // Enqueue strictly AFTER commit
    await executionService.enqueueExecution(execution);
    res.status(202).json({ execution });
  });

  router.post("/:id/cancel", requirePermission("execution", "run"), async (req, res) => {
    const { id } = ExecutionIdParamsSchema.parse(req.params);
    const body = CancelExecutionBodySchema.parse(req.body ?? {});
    const execution = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      executionService.cancelExecution({
        organizationId: auth.organizationId,
        executionId: id,
        actorUserId: auth.userId,
        ...(body.reason ? { reason: body.reason } : {}),
      }),
    );
    res.status(200).json({ execution });
  });

  return router;
}
