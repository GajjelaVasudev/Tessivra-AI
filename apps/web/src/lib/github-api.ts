const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "";

export type GitHubSourceType = "docs" | "pull_requests" | "issues" | "commits";

export interface GitHubRepoSelection {
  id: number;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  visibility: "public" | "private" | "internal";
}

export interface GitHubRepositorySummary extends GitHubRepoSelection {
  htmlUrl: string;
  archived: boolean;
  pushedAt: string | null;
}

export interface GitHubSyncRunSummary {
  id: string;
  syncMode: string;
  status: string;
  itemsSeen: number;
  itemsIngested: number;
  itemsSkipped: number;
  itemsFailed: number;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface GitHubEventSummary {
  id: string;
  eventType: string;
  externalEventId: string;
  externalResourceId: string | null;
  status: string;
  retryCount: number;
  errorCode: string | null;
  errorMessage: string | null;
  receivedAt: string;
  processedAt: string | null;
}

export interface GitHubResourceCounts {
  active: number;
  deleted: number;
  accessLost: number;
  excluded: number;
  failedDocuments?: number;
}

export interface GitHubResourceSummary {
  id: string;
  externalResourceId: string;
  externalResourceType: string;
  syncState: string;
  canonicalUri: string | null;
  lastIngestedAt: string | null;
}

export interface GitHubCheckpointSummary {
  scopeKey: string;
  lastSyncedAt: string | null;
  repoCursorCount: number;
}

export interface GitHubConnectionItem {
  id: string;
  organizationId: string;
  connectionName: string;
  installationId: string | null;
  status: string;
  config: {
    installationId?: string;
    selectedRepositories: GitHubRepoSelection[];
    sourceTypes: GitHubSourceType[];
    docExtensions: string[];
    includePaths: string[];
    excludePaths: string[];
    historyWindowDays: number;
    maxFileBytes: number;
    maxCommitsPerRepo: number;
  };
  lastSyncAt: string | null;
  lastSyncAttemptAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  recentRuns?: GitHubSyncRunSummary[];
  recentEvents?: GitHubEventSummary[];
  resourceCounts?: GitHubResourceCounts;
  recentResources?: GitHubResourceSummary[];
  checkpointSummary?: GitHubCheckpointSummary | null;
}

export interface GitHubIntegrationStatus {
  configured: boolean;
  webhookConfigured: boolean;
  appSlug: string | null;
  callbackUrl: string;
  requiredPermissions: string[];
  connections: GitHubConnectionItem[];
}

async function githubFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has("Content-Type")) {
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

export function getGitHubStatus(signal?: AbortSignal): Promise<GitHubIntegrationStatus> {
  return githubFetch<GitHubIntegrationStatus>("/api/integrations/github/status", { signal });
}

export function startGitHubInstallation(): Promise<{ installUrl: string }> {
  return githubFetch<{ installUrl: string }>("/api/integrations/github/install/start", {
    method: "POST",
  });
}

export function linkGitHubInstallation(
  installationId: string,
): Promise<{ connection: GitHubConnectionItem }> {
  return githubFetch<{ connection: GitHubConnectionItem }>(
    "/api/integrations/github/install/link",
    {
      method: "POST",
      body: JSON.stringify({ installationId }),
    },
  );
}

export function listGitHubRepositories(
  connectionId: string,
): Promise<{ repositories: GitHubRepositorySummary[] }> {
  return githubFetch<{ repositories: GitHubRepositorySummary[] }>(
    `/api/integrations/github/connections/${encodeURIComponent(connectionId)}/repositories`,
  );
}

export function updateGitHubRepositories(
  connectionId: string,
  payload: {
    selectedRepositories: GitHubRepoSelection[];
    sourceTypes: GitHubSourceType[];
    historyWindowDays: number;
  },
): Promise<{ connection: GitHubConnectionItem }> {
  return githubFetch<{ connection: GitHubConnectionItem }>(
    `/api/integrations/github/connections/${encodeURIComponent(connectionId)}/repositories`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export function triggerGitHubSync(
  connectionId: string,
  mode: "initial" | "incremental" | "validation",
): Promise<{ run: { id: string; status: string; syncMode: string } }> {
  return githubFetch<{ run: { id: string; status: string; syncMode: string } }>(
    `/api/integrations/github/connections/${encodeURIComponent(connectionId)}/sync`,
    {
      method: "POST",
      body: JSON.stringify({ mode }),
    },
  );
}

export function recoverGitHubConnection(
  connectionId: string,
): Promise<{ run: { id: string; status: string; syncMode: string } }> {
  return githubFetch<{ run: { id: string; status: string; syncMode: string } }>(
    `/api/integrations/github/connections/${encodeURIComponent(connectionId)}/recover`,
    {
      method: "POST",
    },
  );
}

export function disconnectGitHubConnection(
  connectionId: string,
): Promise<{ connection: GitHubConnectionItem }> {
  return githubFetch<{ connection: GitHubConnectionItem }>(
    `/api/integrations/github/connections/${encodeURIComponent(connectionId)}/disconnect`,
    {
      method: "POST",
    },
  );
}
