const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "";

export type ExecutionStatus =
  | "requested"
  | "validating"
  | "queued"
  | "creating_branch"
  | "creating_commit"
  | "creating_pull_request"
  | "completed"
  | "failed"
  | "needs_review"
  | "cancelled";

export interface RemediationExecutionItem {
  id: string;
  organizationId: string;
  proposalId: string;
  approvalId: string;
  initiatedBy: string;
  initiatedByUserId: string;
  executionType: string;
  executionStatus: ExecutionStatus;
  idempotencyKey: string;
  snapshotHash: string;
  approvedContentHash: string;
  repositoryOwner: string;
  repositoryName: string;
  githubInstallationId: string;
  targetBranch: string;
  targetFilePath: string;
  expectedBaseSha: string | null;
  expectedOriginalContentHash: string;
  proposedContentHash: string;
  githubBranch: string | null;
  githubCommitSha: string | null;
  githubPullRequestNumber: number | null;
  githubPullRequestUrl: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RemediationExecutionEventItem {
  id: string;
  executionId: string;
  eventType: string;
  actorType: string;
  actorId: string;
  eventPayload: Record<string, unknown>;
  createdAt: string;
}

export interface RemediationExecutionArtifactItem {
  id: string;
  executionId: string;
  artifactType: "branch" | "commit" | "pull_request";
  externalIdentifier: string;
  artifactUrl: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface RemediationExecutionDetail {
  execution: RemediationExecutionItem;
  artifacts: RemediationExecutionArtifactItem[];
  events: RemediationExecutionEventItem[];
}

export interface CreateExecutionPayload {
  proposalId: string;
  expectedContentHash: string;
  repositoryOwner: string;
  repositoryName: string;
  targetBranch: string;
  targetFilePath: string;
  confirmDraftPullRequest: true;
}

async function executionFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has("Content-Type") && init?.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    credentials: "include",
    headers,
  });
  if (!response.ok) {
    let message = `Request failed (HTTP ${String(response.status)})`;
    try {
      const body = (await response.json()) as { error?: { message?: string }; message?: string };
      message = body.error?.message ?? body.message ?? message;
    } catch {
      // ignore non-JSON body
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

export function listExecutions(
  params?: { proposalId?: string; status?: ExecutionStatus },
  signal?: AbortSignal,
): Promise<{ items: RemediationExecutionItem[] }> {
  const qs = new URLSearchParams();
  if (params?.proposalId) qs.set("proposalId", params.proposalId);
  if (params?.status) qs.set("status", params.status);
  const query = qs.toString();
  return executionFetch(`/api/executions${query ? `?${query}` : ""}`, { signal });
}

export function createExecution(
  payload: CreateExecutionPayload,
): Promise<{ execution: RemediationExecutionItem; reused: boolean }> {
  return executionFetch("/api/executions", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function fetchExecutionDetail(
  executionId: string,
  signal?: AbortSignal,
): Promise<RemediationExecutionDetail> {
  return executionFetch(`/api/executions/${encodeURIComponent(executionId)}`, { signal });
}

export function retryExecution(
  executionId: string,
): Promise<{ execution: RemediationExecutionItem }> {
  return executionFetch(`/api/executions/${encodeURIComponent(executionId)}/retry`, {
    method: "POST",
  });
}

export function cancelExecution(
  executionId: string,
  reason?: string,
): Promise<{ execution: RemediationExecutionItem }> {
  return executionFetch(`/api/executions/${encodeURIComponent(executionId)}/cancel`, {
    method: "POST",
    body: JSON.stringify(reason ? { reason } : {}),
  });
}
