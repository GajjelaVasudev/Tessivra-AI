import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  disconnectGitHubConnection,
  getGitHubStatus,
  linkGitHubInstallation,
  listGitHubRepositories,
  recoverGitHubConnection,
  startGitHubInstallation,
  triggerGitHubSync,
  updateGitHubRepositories,
  type GitHubConnectionItem,
  type GitHubIntegrationStatus,
  type GitHubRepositorySummary,
  type GitHubSourceType,
} from "@/lib/github-api";

function isSafeHttpUrl(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

const ALL_SOURCE_TYPES: Array<{ id: GitHubSourceType; label: string }> = [
  { id: "docs", label: "Documentation (Markdown/TXT)" },
  { id: "pull_requests", label: "Pull Requests" },
  { id: "issues", label: "Issues" },
  { id: "commits", label: "Recent Commits" },
];

function readCallbackState(): {
  notice: string | null;
  error: string | null;
  pendingInstallationId: string | null;
  hasCallbackParams: boolean;
} {
  if (typeof window === "undefined") {
    return { notice: null, error: null, pendingInstallationId: null, hasCallbackParams: false };
  }
  const params = new URLSearchParams(window.location.search);
  const githubParam = params.get("github");
  const installationIdParam = params.get("installation_id");
  const isGitHubCallback =
    githubParam !== null || installationIdParam !== null || params.has("setup_action");
  const hasCallbackParams = isGitHubCallback;

  if (githubParam === "connected") {
    return {
      notice: "GitHub App installation connected. Select repositories to begin syncing.",
      error: null,
      pendingInstallationId: null,
      hasCallbackParams,
    };
  }
  if (githubParam === "pending_link" && installationIdParam && /^\d+$/.test(installationIdParam)) {
    return {
      notice: null,
      error: null,
      pendingInstallationId: installationIdParam,
      hasCallbackParams,
    };
  }
  if (githubParam === "pending_link") {
    return {
      notice: null,
      error:
        "GitHub redirected with an invalid or missing installation ID. Re-initiate installation from Tessivra.",
      pendingInstallationId: null,
      hasCallbackParams,
    };
  }
  if (githubParam === "error") {
    const reason = params.get("reason");
    return {
      notice: null,
      error: reason
        ? `GitHub installation callback failed (${reason}). Please retry from Tessivra.`
        : "GitHub installation callback failed. Please retry from Tessivra.",
      pendingInstallationId: null,
      hasCallbackParams,
    };
  }
  return { notice: null, error: null, pendingInstallationId: null, hasCallbackParams };
}

export function GitHubIntegrationPanel({ canManage }: { canManage: boolean }) {
  const [initialCallback] = useState(readCallbackState);
  const [status, setStatus] = useState<GitHubIntegrationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(initialCallback.error);
  const [notice, setNotice] = useState<string | null>(initialCallback.notice);
  const [pendingInstallationId, setPendingInstallationId] = useState<string | null>(
    initialCallback.pendingInstallationId,
  );
  const [manualInstallationId, setManualInstallationId] = useState("");
  const [linking, setLinking] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [editingConnId, setEditingConnId] = useState<string | null>(null);
  const [availableRepos, setAvailableRepos] = useState<GitHubRepositorySummary[]>([]);
  const [selectedRepoIds, setSelectedRepoIds] = useState<Set<number>>(new Set());
  const [selectedSources, setSelectedSources] = useState<Set<GitHubSourceType>>(
    new Set(["docs", "pull_requests", "issues"]),
  );
  const [historyWindowDays, setHistoryWindowDays] = useState(30);

  const loadStatus = useCallback(async (signal?: AbortSignal, silent = false) => {
    if (!silent) {
      setLoading(true);
    }
    setError(null);
    try {
      const data = await getGitHubStatus(signal);
      if (signal?.aborted) return;
      setStatus(data);
    } catch (err: unknown) {
      if (signal?.aborted) return;
      setError(err instanceof Error ? err.message : "Failed to load GitHub integration status.");
    } finally {
      if (!signal?.aborted && !silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadStatus(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadStatus]);

  const rawConnections: unknown = (status as { connections?: unknown } | null)?.connections;
  const connectionsList: GitHubConnectionItem[] = Array.isArray(rawConnections)
    ? (rawConnections as GitHubConnectionItem[])
    : [];
  const rawPermissions: unknown = (status as { requiredPermissions?: unknown } | null)
    ?.requiredPermissions;
  const requiredPermissionsList: string[] = Array.isArray(rawPermissions)
    ? (rawPermissions as string[])
    : [];
  const hasActiveRun = connectionsList.some((conn) =>
    (conn.recentRuns ?? []).some((run) => run.status === "queued" || run.status === "running"),
  );

  useEffect(() => {
    if (!hasActiveRun) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void loadStatus(controller.signal, true);
    }, 1500);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [hasActiveRun, loadStatus]);

  useEffect(() => {
    if (!initialCallback.hasCallbackParams || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.searchParams.delete("github");
    url.searchParams.delete("connectionId");
    url.searchParams.delete("installation_id");
    url.searchParams.delete("setup_action");
    url.searchParams.delete("reason");
    const nextSearch = url.searchParams.toString();
    const nextUrl = `${url.pathname}${nextSearch ? `?${nextSearch}` : ""}${url.hash}`;
    window.history.replaceState({}, document.title, nextUrl);
  }, [initialCallback.hasCallbackParams]);

  const executeInstallationLink = async (
    rawInstallationId: string,
    options?: { clearPending?: boolean; clearManual?: boolean },
  ) => {
    if (linking) return;
    const trimmed = rawInstallationId.trim();
    if (!/^\d+$/.test(trimmed)) {
      setError("Enter a valid numeric GitHub App installation ID.");
      return;
    }

    setLinking(true);
    setError(null);
    setNotice(null);
    try {
      const { connection } = await linkGitHubInstallation(trimmed);
      if (options?.clearPending) {
        setPendingInstallationId(null);
      }
      if (options?.clearManual) {
        setManualInstallationId("");
      }
      setNotice(
        `Linked GitHub App installation #${connection.installationId ?? trimmed} (${connection.connectionName}). Select repositories to begin syncing.`,
      );
      await loadStatus(undefined, true);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to link GitHub App installation to this organization.",
      );
    } finally {
      setLinking(false);
    }
  };

  const handleConfirmPendingLink = async () => {
    if (!pendingInstallationId) return;
    await executeInstallationLink(pendingInstallationId, { clearPending: true });
  };

  const handleManualLink = async () => {
    await executeInstallationLink(manualInstallationId, { clearManual: true });
  };

  const handleConnect = async () => {
    setError(null);
    setNotice(null);
    try {
      const { installUrl } = await startGitHubInstallation();
      window.location.assign(installUrl);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to initiate GitHub App installation.");
    }
  };

  const openRepoSelector = async (conn: GitHubConnectionItem) => {
    setBusyId(conn.id);
    setError(null);
    setNotice(null);
    try {
      const { repositories } = await listGitHubRepositories(conn.id);
      setAvailableRepos(repositories);
      setSelectedRepoIds(new Set(conn.config.selectedRepositories.map((r) => r.id)));
      setSelectedSources(new Set(conn.config.sourceTypes));
      setHistoryWindowDays(conn.config.historyWindowDays);
      setEditingConnId(conn.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load installation repositories.");
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveRepos = async (connId: string) => {
    if (selectedSources.size === 0) {
      setError("Select at least one content type to synchronize.");
      return;
    }
    setBusyId(connId);
    setError(null);
    setNotice(null);
    try {
      const chosen = availableRepos
        .filter((r) => selectedRepoIds.has(r.id))
        .map((r) => ({
          id: r.id,
          owner: r.owner,
          name: r.name,
          fullName: r.fullName,
          defaultBranch: r.defaultBranch,
          private: r.private,
          visibility: r.visibility,
        }));
      await updateGitHubRepositories(connId, {
        selectedRepositories: chosen,
        sourceTypes: Array.from(selectedSources),
        historyWindowDays,
      });
      setEditingConnId(null);
      setNotice(`Saved ${String(chosen.length)} selected repository(ies).`);
      await loadStatus(undefined, true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to save repository selection.");
    } finally {
      setBusyId(null);
    }
  };

  const handleSync = async (connId: string, mode: "initial" | "incremental" | "validation") => {
    setBusyId(connId);
    setError(null);
    setNotice(null);
    try {
      const { run } = await triggerGitHubSync(connId, mode);
      setNotice(`Queued ${run.syncMode} GitHub sync (run ${run.id.slice(0, 8)}).`);
      await loadStatus(undefined, true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to queue GitHub sync.");
    } finally {
      setBusyId(null);
    }
  };

  const handleRecover = async (connId: string) => {
    setBusyId(connId);
    setError(null);
    setNotice(null);
    try {
      const { run } = await recoverGitHubConnection(connId);
      setNotice(`Queued GitHub recovery check (run ${run.id.slice(0, 8)}).`);
      await loadStatus(undefined, true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to queue GitHub recovery.");
    } finally {
      setBusyId(null);
    }
  };

  const handleDisconnect = async (connId: string) => {
    setBusyId(connId);
    setError(null);
    setNotice(null);
    try {
      await disconnectGitHubConnection(connId);
      setNotice("GitHub connection disconnected. Historical knowledge remains preserved.");
      await loadStatus(undefined, true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to disconnect GitHub connection.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">GitHub App (Read-Only)</CardTitle>
            <CardDescription>
              Connect selected repositories to ingest documentation, pull requests, issues, and
              recent commits into Tessivra&apos;s change-intelligence pipeline.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {status && (
              <Badge variant={status.configured ? "success" : "warning"}>
                {status.configured ? "Configured" : "Setup required"}
              </Badge>
            )}
            <Button
              disabled={!canManage || !status?.configured || loading}
              onClick={() => {
                void handleConnect();
              }}
            >
              Connect GitHub
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4 text-xs">
        {!canManage && (
          <p className="text-muted-foreground">
            Read-only view: organization owner or admin permissions are required to install,
            configure repositories, or trigger GitHub synchronization.
          </p>
        )}

        {error && (
          <div className="rounded border border-destructive/40 bg-destructive/10 p-2 text-destructive">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded border border-border bg-muted/40 p-2 text-foreground">
            {notice}
          </div>
        )}

        {pendingInstallationId && (
          <div className="space-y-2 rounded border border-amber-500/40 bg-amber-500/10 p-3 text-foreground">
            <p className="font-medium">Confirm GitHub App installation link</p>
            <p className="text-muted-foreground">
              GitHub redirected back with installation{" "}
              <code className="font-mono text-foreground">#{pendingInstallationId}</code> without a
              signed state token. For tenant security, Tessivra does not automatically attach
              installations completed directly on GitHub.
            </p>
            {canManage ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  disabled={linking || !status?.configured}
                  onClick={() => {
                    void handleConfirmPendingLink();
                  }}
                >
                  {linking ? "Linking..." : "Confirm & link installation"}
                </Button>
                <Button
                  variant="outline"
                  disabled={linking}
                  onClick={() => {
                    setPendingInstallationId(null);
                  }}
                >
                  Dismiss
                </Button>
              </div>
            ) : (
              <p className="text-muted-foreground">
                An organization owner or admin must confirm linking this installation.
              </p>
            )}
          </div>
        )}

        {loading && !status && (
          <p className="text-muted-foreground">Loading GitHub integration status...</p>
        )}

        {status && !status.configured && (
          <div className="space-y-1 rounded border border-border bg-muted/20 p-3 text-muted-foreground">
            <p className="font-medium text-foreground">GitHub App credentials not configured</p>
            <p>
              Set <code>GITHUB_APP_ID</code>, <code>GITHUB_APP_SLUG</code>,{" "}
              <code>GITHUB_APP_PRIVATE_KEY</code>, and <code>GITHUB_WEBHOOK_SECRET</code> on the
              backend server.
            </p>
            <p>
              Callback URL: <code>{status.callbackUrl}</code>
            </p>
            <p>Required read-only permissions: {requiredPermissionsList.join(", ")}</p>
          </div>
        )}

        {status && connectionsList.length === 0 && status.configured && (
          <p className="text-muted-foreground">No GitHub App installations connected yet.</p>
        )}

        {status && (
          <form
            className="space-y-2 rounded-md border border-border bg-muted/10 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              void handleManualLink();
            }}
          >
            <div>
              <label
                htmlFor="github-manual-installation-id"
                className="font-medium text-foreground"
              >
                Link Existing GitHub Installation
              </label>
              <p className="text-muted-foreground">
                Already installed the GitHub App on GitHub? Enter its numeric installation ID to
                verify via the GitHub App API and connect it to this organization.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="github-manual-installation-id"
                type="text"
                inputMode="numeric"
                placeholder="GitHub installation ID (numeric)"
                value={manualInstallationId}
                onChange={(e) => {
                  setManualInstallationId(e.target.value);
                }}
                disabled={!canManage || !status.configured || linking}
                className="w-64 rounded border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
              />
              <Button
                type="submit"
                variant="outline"
                disabled={!canManage || !status.configured || linking || loading}
              >
                {linking ? "Verifying..." : "Verify and Connect"}
              </Button>
            </div>
          </form>
        )}

        {connectionsList.map((conn) => (
          <div key={conn.id} className="space-y-3 rounded-md border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-foreground">{conn.connectionName}</span>
                <Badge
                  variant={
                    conn.status === "active"
                      ? "success"
                      : conn.status === "revoked" || conn.status === "error"
                        ? "destructive"
                        : "secondary"
                  }
                >
                  {conn.status}
                </Badge>
                {conn.installationId && (
                  <span className="font-mono text-muted-foreground">
                    installation #{conn.installationId}
                  </span>
                )}
              </div>
              {canManage && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    disabled={busyId === conn.id || conn.status !== "active"}
                    onClick={() => {
                      void openRepoSelector(conn);
                    }}
                  >
                    Configure repos
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busyId === conn.id || conn.status !== "active"}
                    onClick={() => {
                      void handleSync(conn.id, "validation");
                    }}
                  >
                    Validate GitHub
                  </Button>
                  <Button
                    variant="outline"
                    disabled={
                      busyId === conn.id ||
                      conn.status !== "active" ||
                      conn.config.selectedRepositories.length === 0
                    }
                    onClick={() => {
                      void handleSync(conn.id, conn.lastSyncAt ? "incremental" : "initial");
                    }}
                  >
                    {conn.lastSyncAt ? "Sync incremental" : "Run initial sync"}
                  </Button>
                  {(conn.lastErrorMessage ||
                    (conn.resourceCounts?.failedDocuments ?? 0) > 0 ||
                    (conn.recentEvents ?? []).some(
                      (e) => e.status === "failed" || e.status === "dead_lettered",
                    )) && (
                    <Button
                      variant="outline"
                      disabled={busyId === conn.id || conn.status === "disconnected"}
                      onClick={() => {
                        void handleRecover(conn.id);
                      }}
                    >
                      {(conn.resourceCounts?.failedDocuments ?? 0) > 0
                        ? `Recover failed (${String(conn.resourceCounts?.failedDocuments)})`
                        : "Recover failed"}
                    </Button>
                  )}
                  {conn.status !== "disconnected" && (
                    <Button
                      variant="outline"
                      disabled={busyId === conn.id}
                      onClick={() => {
                        void handleDisconnect(conn.id);
                      }}
                    >
                      Disconnect GitHub
                    </Button>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-4 text-muted-foreground">
              <span>Selected repos: {String(conn.config.selectedRepositories.length)}</span>
              <span>Sources: {conn.config.sourceTypes.join(", ")}</span>
              <span>
                Last sync: {conn.lastSyncAt ? new Date(conn.lastSyncAt).toLocaleString() : "Never"}
              </span>
              {conn.checkpointSummary && (
                <span>
                  Checkpoint cursors: {String(conn.checkpointSummary.repoCursorCount)} repo(s)
                </span>
              )}
              {conn.resourceCounts && (
                <span>
                  Resources: {String(conn.resourceCounts.active)} active
                  {conn.resourceCounts.deleted > 0
                    ? ` · ${String(conn.resourceCounts.deleted)} deleted`
                    : ""}
                  {conn.resourceCounts.accessLost > 0
                    ? ` · ${String(conn.resourceCounts.accessLost)} access lost`
                    : ""}
                  {(conn.resourceCounts.failedDocuments ?? 0) > 0
                    ? ` · ${String(conn.resourceCounts.failedDocuments)} parse failed`
                    : ""}
                </span>
              )}
            </div>

            {conn.lastErrorMessage && (
              <p className="text-destructive">
                Last error ({conn.lastErrorCode ?? "unknown"}): {conn.lastErrorMessage}
              </p>
            )}

            {conn.config.selectedRepositories.length > 0 && editingConnId !== conn.id && (
              <div className="flex flex-wrap gap-1.5">
                {conn.config.selectedRepositories.map((repo) => (
                  <Badge key={repo.id} variant="secondary">
                    {repo.fullName} ({repo.visibility}, {repo.defaultBranch})
                  </Badge>
                ))}
              </div>
            )}

            {(conn.recentRuns?.length ?? 0) > 0 && (
              <div className="space-y-1">
                <p className="font-medium text-muted-foreground">
                  Recent GitHub Sync Runs
                  {hasActiveRun && <span className="ml-2 text-primary">(Sync in progress...)</span>}
                </p>
                {conn.recentRuns?.slice(0, 3).map((run) => (
                  <div key={run.id} className="space-y-0.5 rounded bg-muted/30 px-2 py-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono">
                        {run.syncMode} · {String(run.itemsSeen)} seen · {String(run.itemsIngested)}{" "}
                        ingested · {String(run.itemsSkipped)} skipped · {String(run.itemsFailed)}{" "}
                        failed
                      </span>
                      <div className="flex items-center gap-1.5">
                        {canManage &&
                          (run.status === "failed" || run.status === "partial_failure") &&
                          (run.syncMode === "initial" ||
                            run.syncMode === "incremental" ||
                            run.syncMode === "validation") && (
                            <Button
                              variant="outline"
                              className="h-5 px-2 text-[11px]"
                              onClick={() => {
                                void handleSync(
                                  conn.id,
                                  run.syncMode as "initial" | "incremental" | "validation",
                                );
                              }}
                            >
                              Retry
                            </Button>
                          )}
                        <Badge
                          variant={
                            run.status === "succeeded"
                              ? "success"
                              : run.status === "failed"
                                ? "destructive"
                                : run.status === "partial_failure"
                                  ? "warning"
                                  : "secondary"
                          }
                        >
                          {run.status}
                        </Badge>
                      </div>
                    </div>
                    {run.errorMessage && (
                      <p className="text-[11px] text-destructive">
                        {run.errorCode ? `${run.errorCode}: ` : ""}
                        {run.errorMessage}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}

            {(conn.recentEvents?.length ?? 0) > 0 && (
              <div className="space-y-1">
                <p className="font-medium text-muted-foreground">
                  Recent Webhook &amp; Event Deliveries ({String(conn.recentEvents?.length ?? 0)})
                </p>
                {conn.recentEvents?.slice(0, 4).map((ev) => (
                  <div
                    key={ev.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded bg-muted/20 px-2 py-1 text-[11px]"
                  >
                    <span className="truncate font-mono">
                      {ev.eventType} · {ev.externalResourceId ?? ev.externalEventId}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {ev.errorMessage && (
                        <span className="text-destructive">{ev.errorMessage}</span>
                      )}
                      <Badge
                        variant={
                          ev.status === "succeeded"
                            ? "success"
                            : ev.status === "failed" || ev.status === "dead_lettered"
                              ? "destructive"
                              : "secondary"
                        }
                      >
                        {ev.status}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {(conn.recentResources?.length ?? 0) > 0 && (
              <div className="space-y-1">
                <p className="font-medium text-muted-foreground">Synchronized GitHub Resources</p>
                <div className="max-h-32 space-y-1 overflow-y-auto">
                  {conn.recentResources?.slice(0, 6).map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded border border-border/70 px-2 py-1 text-[11px]"
                    >
                      <span className="truncate font-mono">
                        {item.externalResourceType}: {item.externalResourceId}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {isSafeHttpUrl(item.canonicalUri) && (
                          <a
                            href={item.canonicalUri}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-primary underline-offset-2 hover:underline"
                          >
                            GitHub
                          </a>
                        )}
                        <Badge
                          variant={
                            item.syncState === "active"
                              ? "success"
                              : item.syncState === "excluded"
                                ? "secondary"
                                : "destructive"
                          }
                        >
                          {item.syncState}
                        </Badge>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {editingConnId === conn.id && canManage && (
              <div className="space-y-3 rounded border border-border bg-muted/10 p-3">
                <div className="space-y-1">
                  <p className="font-semibold text-foreground">Select repositories</p>
                  <div className="max-h-48 space-y-1 overflow-y-auto">
                    {availableRepos.map((repo) => (
                      <label key={repo.id} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selectedRepoIds.has(repo.id)}
                          onChange={(e) => {
                            const next = new Set(selectedRepoIds);
                            if (e.target.checked) next.add(repo.id);
                            else next.delete(repo.id);
                            setSelectedRepoIds(next);
                          }}
                        />
                        <span>{repo.fullName}</span>
                        <span className="text-muted-foreground">
                          ({repo.visibility}, {repo.defaultBranch})
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <p className="font-semibold text-foreground">Content types</p>
                  <div className="flex flex-wrap gap-3">
                    {ALL_SOURCE_TYPES.map((st) => (
                      <label key={st.id} className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={selectedSources.has(st.id)}
                          onChange={(e) => {
                            const next = new Set(selectedSources);
                            if (e.target.checked) next.add(st.id);
                            else next.delete(st.id);
                            setSelectedSources(next);
                          }}
                        />
                        <span>{st.label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <label className="text-muted-foreground" htmlFor={`gh-days-${conn.id}`}>
                    History window (days):
                  </label>
                  <input
                    id={`gh-days-${conn.id}`}
                    type="number"
                    min={1}
                    max={365}
                    value={historyWindowDays}
                    onChange={(e) => {
                      setHistoryWindowDays(Number(e.target.value) || 30);
                    }}
                    className="w-20 rounded border border-border bg-background px-2 py-1"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    disabled={busyId === conn.id}
                    onClick={() => {
                      void handleSaveRepos(conn.id);
                    }}
                  >
                    Save selection
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setEditingConnId(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
