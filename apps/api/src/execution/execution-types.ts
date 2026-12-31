import type { ExecutionStatus } from "../db/execution-schema.js";

export const EXECUTION_POLICY_VERSION = "2026-12-30.p11.v1";

export const ALLOWED_EXECUTION_TRANSITIONS: Readonly<
  Record<ExecutionStatus, readonly ExecutionStatus[]>
> = {
  requested: ["validating", "cancelled", "failed"],
  validating: ["queued", "needs_review", "failed", "cancelled"],
  queued: ["creating_branch", "failed", "cancelled"],
  creating_branch: ["creating_commit", "needs_review", "failed"],
  creating_commit: ["creating_pull_request", "needs_review", "failed"],
  creating_pull_request: ["completed", "needs_review", "failed"],
  completed: [],
  failed: ["queued", "cancelled"],
  needs_review: ["queued", "cancelled"],
  cancelled: [],
} as const;

export function canTransitionExecutionStatus(from: ExecutionStatus, to: ExecutionStatus): boolean {
  return ALLOWED_EXECUTION_TRANSITIONS[from].includes(to);
}

export function isTerminalExecutionStatus(status: ExecutionStatus): boolean {
  return status === "completed" || status === "cancelled";
}

export interface ExecutionJobPayload {
  executionId: string;
  organizationId: string;
  proposalId: string;
  idempotencyKey: string;
}
