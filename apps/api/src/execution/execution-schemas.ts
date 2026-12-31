import { z } from "zod";
import { EXECUTION_STATUSES } from "../db/execution-schema.js";

export const CreateExecutionBodySchema = z.object({
  proposalId: z.uuid("proposalId must be a valid UUID"),
  expectedContentHash: z.string().regex(/^[0-9a-f]{64}$/, "Expected 64-char SHA-256 hex hash"),
  repositoryOwner: z.string().trim().min(1).max(100),
  repositoryName: z.string().trim().min(1).max(100),
  targetBranch: z.string().trim().min(1).max(200),
  targetFilePath: z.string().trim().min(1).max(500),
  confirmDraftPullRequest: z.literal(true, {
    error: "Explicit confirmation (confirmDraftPullRequest: true) is required",
  }),
});

export const ListExecutionsQuerySchema = z.object({
  proposalId: z.uuid().optional(),
  status: z.enum(EXECUTION_STATUSES).optional(),
});

export const ExecutionIdParamsSchema = z.object({
  id: z.uuid("Execution ID must be a valid UUID"),
});

export const CancelExecutionBodySchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
});

export type CreateExecutionBody = z.infer<typeof CreateExecutionBodySchema>;
