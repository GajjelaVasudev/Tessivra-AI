import { useCallback, useEffect, useState, type SyntheticEvent } from "react";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  FolderOpen,
  Link2,
  PlugZap,
  RefreshCw,
  Shield,
  Unplug,
} from "lucide-react";
import { GitHubIntegrationPanel } from "@/components/GitHubIntegrationPanel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  createIntegrationConnection,
  disconnectIntegrationConnection,
  getIntegrationConnectionDetail,
  getIntegrationConnectionStatus,
  listConnectors,
  listGoogleDriveFolders,
  listIntegrationConnections,
  registerGoogleDriveWatch,
  startGoogleDriveOAuth,
  triggerIntegrationSync,
  updateGoogleDriveFolders,
  type ConnectorCatalogItem,
  type DriveFolderItem,
  type IntegrationCheckpointSummary,
  type IntegrationConnectionItem,
  type IntegrationEventItem,
  type IntegrationResourceCounts,
  type IntegrationResourceMappingItem,
  type IntegrationSyncRunItem,
} from "@/lib/api";

function statusBadgeVariant(
  status: string,
): "default" | "secondary" | "success" | "warning" | "destructive" {
  if (status === "active" || status === "succeeded") return "success";
  if (status === "pending" || status === "queued" || status === "running") return "secondary";
  if (status === "partial_failure" || status === "paused" || status === "suspended")
    return "warning";
  if (
    status === "error" ||
    status === "failed" ||
    status === "revoked" ||
    status === "dead_lettered"
  ) {
    return "destructive";
  }
  return "secondary";
}

interface SelectedFolderEntry {
  id: string;
  name?: string;
  driveId?: string | null;
}

function readSelectedFolders(config: Record<string, unknown>): SelectedFolderEntry[] {
  const rawSelected: unknown = config.selectedFolders;
  if (Array.isArray(rawSelected) && rawSelected.length > 0) {
    const out: SelectedFolderEntry[] = [];
    for (const item of rawSelected as unknown[]) {
      if (item && typeof item === "object" && "id" in item && typeof item.id === "string") {
        const entry = item as { id: string; name?: unknown; driveId?: unknown };
        out.push({
          id: entry.id,
          ...(typeof entry.name === "string" ? { name: entry.name } : {}),
          driveId: typeof entry.driveId === "string" ? entry.driveId : null,
        });
      }
    }
    return out;
  }
  const allowList = config.folderAllowList;
  if (Array.isArray(allowList)) {
    return allowList
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      .map((id) => ({ id }));
  }
  return [];
}

export function IntegrationsPage({ canManage }: { canManage: boolean }) {
  const [connectors, setConnectors] = useState<ConnectorCatalogItem[]>([]);
  const [connections, setConnections] = useState<IntegrationConnectionItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [recentRuns, setRecentRuns] = useState<IntegrationSyncRunItem[]>([]);
  const [recentErrors, setRecentErrors] = useState<IntegrationEventItem[]>([]);
  const [checkpointSummary, setCheckpointSummary] = useState<IntegrationCheckpointSummary | null>(
    null,
  );
  const [resourceCounts, setResourceCounts] = useState<IntegrationResourceCounts | null>(null);
  const [syncedResources, setSyncedResources] = useState<IntegrationResourceMappingItem[]>([]);

  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [connectionName, setConnectionName] = useState("Corporate Policy Drive");
  const [oauthScopeProfile, setOauthScopeProfile] = useState<"drive.file" | "drive.readonly">(
    "drive.file",
  );
  const [includeSharedDrives, setIncludeSharedDrives] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  // Google Drive Folder Browser states
  const [folders, setFolders] = useState<DriveFolderItem[]>([]);
  const [foldersNextToken, setFoldersNextToken] = useState<string | null>(null);
  const [folderQuery, setFolderQuery] = useState("");
  const [loadingFolders, setLoadingFolders] = useState(false);
  const [selectedFolderIds, setSelectedFolderIds] = useState<string[]>([]);
  const [manualFolderId, setManualFolderId] = useState("");
  const [includeSubfolders, setIncludeSubfolders] = useState(true);
  const [savingFolders, setSavingFolders] = useState(false);

  const selectedConnection = connections.find((c) => c.id === selectedId) ?? null;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const oauthState = params.get("oauth");
    const oauthConnId = params.get("connectionId");
    const reason = params.get("reason");
    if (oauthState === "connected") {
      setStatusMessage("Google Drive account connected cleanly via OAuth.");
      if (oauthConnId) {
        setSelectedId(oauthConnId);
      }
    } else if (oauthState === "error") {
      setErrorMessage(
        `Google Drive OAuth was not completed (${reason ?? "authorization rejected"}).`,
      );
    }
  }, []);

  const loadOverview = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setErrorMessage(null);
      try {
        const [catalog, conns] = await Promise.all([
          listConnectors(signal),
          listIntegrationConnections(signal),
        ]);
        if (signal?.aborted) return;
        setConnectors(catalog);
        setConnections(conns);
        if (conns[0] && !selectedId) {
          setSelectedId(conns[0].id);
        }
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setErrorMessage(err instanceof Error ? err.message : "Failed to load integrations");
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [selectedId],
  );

  const loadConnectionStatus = useCallback(async (connectionId: string, signal?: AbortSignal) => {
    try {
      const [status, detail] = await Promise.all([
        getIntegrationConnectionStatus(connectionId, signal),
        getIntegrationConnectionDetail(connectionId, signal).catch(() => null),
      ]);
      if (signal?.aborted) return;
      setConnections((prev) =>
        prev.map((c) => (c.id === status.connection.id ? status.connection : c)),
      );
      setRecentRuns(status.recentRuns);
      setRecentErrors(status.recentErrors);
      setCheckpointSummary(status.checkpointSummary ?? detail?.checkpointSummary ?? null);
      setResourceCounts(status.resourceCounts ?? null);
      setSyncedResources(detail?.syncedResources ?? []);
      const cfgFolders = readSelectedFolders(status.connection.config);
      setSelectedFolderIds(cfgFolders.map((f) => f.id));
      setIncludeSubfolders(
        typeof status.connection.config.includeSubfolders === "boolean"
          ? status.connection.config.includeSubfolders
          : true,
      );
    } catch {
      // Keep UI clean if connection was just disconnected or removed
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadOverview(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadOverview]);

  useEffect(() => {
    if (!selectedId) {
      setRecentRuns([]);
      setRecentErrors([]);
      setCheckpointSummary(null);
      setResourceCounts(null);
      setSyncedResources([]);
      setFolders([]);
      setFoldersNextToken(null);
      setSelectedFolderIds([]);
      return;
    }
    const controller = new AbortController();
    void loadConnectionStatus(selectedId, controller.signal);
    return () => {
      controller.abort();
    };
  }, [selectedId, loadConnectionStatus]);

  const hasActiveRun = recentRuns.some(
    (run) => run.status === "queued" || run.status === "running",
  );

  useEffect(() => {
    if (!selectedId || !hasActiveRun) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void loadConnectionStatus(selectedId, controller.signal);
    }, 1500);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [selectedId, hasActiveRun, loadConnectionStatus]);

  const handleConnectGoogleOAuth = async (reconnectConnectionId?: string) => {
    setSubmitting(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await startGoogleDriveOAuth({
        ...(reconnectConnectionId ? { connectionId: reconnectConnectionId } : {}),
        connectionName: connectionName.trim() || "Corporate Policy Drive",
        scopeProfile: oauthScopeProfile,
      });
      window.location.assign(res.authorizationUrl);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to start Google OAuth flow");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateGoogleDrive = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!connectionName.trim()) return;
    setSubmitting(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const created = await createIntegrationConnection({
        connectorType: "google_drive",
        connectionName: connectionName.trim(),
        grantedScopes:
          oauthScopeProfile === "drive.file"
            ? ["https://www.googleapis.com/auth/drive.file"]
            : ["https://www.googleapis.com/auth/drive.readonly"],
        config: {
          oauthScopeProfile,
          includeSharedDrives,
        },
      });
      setConnections((prev) => [created, ...prev]);
      setSelectedId(created.id);
      setStatusMessage(
        `Connection "${created.connectionName}" configured. Connect via Google OAuth to authorize folders and sync documents.`,
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to configure connection");
    } finally {
      setSubmitting(false);
    }
  };

  const handleBrowseFolders = async (appendPageToken?: string) => {
    if (!selectedId) return;
    setLoadingFolders(true);
    setErrorMessage(null);
    try {
      const res = await listGoogleDriveFolders(selectedId, {
        ...(folderQuery.trim() ? { query: folderQuery.trim() } : {}),
        ...(appendPageToken ? { pageToken: appendPageToken } : {}),
      });
      setFolders((prev) => (appendPageToken ? [...prev, ...res.folders] : res.folders));
      setFoldersNextToken(res.nextPageToken);
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to load accessible Google Drive folders",
      );
    } finally {
      setLoadingFolders(false);
    }
  };

  const handleToggleFolderSelection = (folderId: string) => {
    setSelectedFolderIds((prev) =>
      prev.includes(folderId) ? prev.filter((id) => id !== folderId) : [...prev, folderId],
    );
  };

  const handleSaveSelectedFolders = async () => {
    if (!selectedId) return;
    const merged = Array.from(
      new Set([...selectedFolderIds, ...(manualFolderId.trim() ? [manualFolderId.trim()] : [])]),
    );
    if (merged.length === 0) {
      setErrorMessage("Select or enter at least one Google Drive folder ID.");
      return;
    }
    setSavingFolders(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const updated = await updateGoogleDriveFolders(selectedId, {
        folderIds: merged,
        includeSubfolders,
        mode: "merge",
      });
      setConnections((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      const savedFolders = readSelectedFolders(updated.config);
      setSelectedFolderIds(savedFolders.map((f) => f.id));
      setManualFolderId("");
      setStatusMessage(
        `Saved ${String(savedFolders.length)} authorized folder(s) for synchronization.`,
      );
      await loadConnectionStatus(selectedId);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to save folder selection");
    } finally {
      setSavingFolders(false);
    }
  };

  const handleRemoveFolder = async (folderId: string) => {
    if (!selectedId || !selectedConnection) return;
    const remaining = readSelectedFolders(selectedConnection.config)
      .map((f) => f.id)
      .filter((id) => id !== folderId);
    if (remaining.length === 0) {
      setErrorMessage("At least one authorized folder must remain selected.");
      return;
    }
    setSavingFolders(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const updated = await updateGoogleDriveFolders(selectedId, {
        folderIds: remaining,
        includeSubfolders,
        mode: "replace",
      });
      setConnections((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      setSelectedFolderIds(readSelectedFolders(updated.config).map((f) => f.id));
      setStatusMessage("Removed folder from authorized synchronization scope.");
      await loadConnectionStatus(selectedId);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to remove folder");
    } finally {
      setSavingFolders(false);
    }
  };

  const handleSyncMode = async (
    connectionId: string,
    mode: "validation" | "initial" | "incremental",
  ) => {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const result = await triggerIntegrationSync(connectionId, mode);
      setStatusMessage(
        `Google Drive ${mode} sync job (${result.run.status}) queued; tracking live progress...`,
      );
      await loadOverview();
      await loadConnectionStatus(connectionId);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to trigger synchronization");
      await loadConnectionStatus(connectionId);
    }
  };

  const handleRegisterWatch = async (connectionId: string) => {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await registerGoogleDriveWatch(connectionId);
      setStatusMessage(
        `Registered push watch channel (${res.channelId}) expiring ${res.expiresAt ? new Date(res.expiresAt).toLocaleString() : "soon"}.`,
      );
      await loadConnectionStatus(connectionId);
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to register Google Drive watch channel",
      );
    }
  };

  const handleDisconnect = async (connectionId: string) => {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const updated = await disconnectIntegrationConnection(connectionId);
      setConnections((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      setStatusMessage(`Disconnected "${updated.connectionName}" and revoked credentials.`);
      await loadConnectionStatus(connectionId);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to disconnect integration");
    }
  };

  const latestFailedCount = recentRuns[0]?.itemsFailed ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold">Integrations</h2>
          <p className="text-sm text-muted-foreground">
            Connect external policy repositories and monitor organization-scoped synchronization.
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => {
            void loadOverview();
          }}
          disabled={loading}
        >
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {errorMessage && (
        <div
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
          role="alert"
        >
          {errorMessage}
        </div>
      )}

      {statusMessage && (
        <div className="rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-sm text-foreground">
          {statusMessage}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <PlugZap className="h-4 w-4 text-primary" />
              Available Integrations
            </CardTitle>
            <CardDescription>
              Registered connector adapters, Google OAuth scope guidance, and setup controls.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {connectors.length === 0 ? (
              <p className="text-sm text-muted-foreground">No connector adapters registered.</p>
            ) : (
              connectors.map((connector) => (
                <div key={connector.id} className="space-y-3 rounded-lg border border-border p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-medium">{connector.displayName}</div>
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary">{connector.authType}</Badge>
                      <Badge variant={connector.implementedInRuntime ? "success" : "warning"}>
                        {connector.implementedInRuntime ? "Runtime Active" : "M0 Readiness"}
                      </Badge>
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground">{connector.description}</p>
                  {connector.oauthScopeNotes && (
                    <div className="rounded bg-muted/50 p-2.5 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">OAuth Scope Note: </span>
                      {connector.oauthScopeNotes.verificationSummary}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {connector.supportedCapabilities.slice(0, 6).map((cap) => (
                      <Badge key={cap} variant="secondary" className="text-[11px]">
                        {cap}
                      </Badge>
                    ))}
                  </div>
                </div>
              ))
            )}

            {canManage && (
              <form
                onSubmit={(event) => {
                  void handleCreateGoogleDrive(event);
                }}
                className="space-y-3 rounded-lg border border-border bg-muted/20 p-4"
              >
                <div className="text-sm font-medium">Configure Google Drive Connection</div>
                <div className="space-y-2">
                  <label className="block text-xs text-muted-foreground" htmlFor="conn-name-input">
                    Connection Name
                  </label>
                  <input
                    id="conn-name-input"
                    type="text"
                    value={connectionName}
                    onChange={(e) => {
                      setConnectionName(e.target.value);
                    }}
                    className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm"
                    placeholder="Corporate Policy Drive"
                    required
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      className="mb-1 block text-xs text-muted-foreground"
                      htmlFor="drive-scope-select"
                    >
                      OAuth Scope Profile
                    </label>
                    <select
                      id="drive-scope-select"
                      value={oauthScopeProfile}
                      onChange={(e) => {
                        setOauthScopeProfile(e.target.value as "drive.file" | "drive.readonly");
                      }}
                      className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
                    >
                      <option value="drive.file">drive.file (Selected files/folders)</option>
                      <option value="drive.readonly">
                        drive.readonly (Org-wide read, restricted)
                      </option>
                    </select>
                  </div>
                  <label className="flex items-center gap-2 self-end pb-1.5 text-xs">
                    <input
                      type="checkbox"
                      checked={includeSharedDrives}
                      onChange={(e) => {
                        setIncludeSharedDrives(e.target.checked);
                      }}
                    />
                    Include Shared Drives
                  </label>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      void handleConnectGoogleOAuth();
                    }}
                  >
                    <Link2 className="h-4 w-4" />
                    Connect Google Drive
                  </Button>
                  <Button type="submit" variant="outline" disabled={submitting}>
                    {submitting ? "Saving..." : "Add Google Drive Configuration"}
                  </Button>
                </div>
              </form>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Shield className="h-4 w-4 text-primary" />
              Connected Applications
            </CardTitle>
            <CardDescription>
              Active organization connections, folder scope, sync telemetry, and error diagnostics.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {connections.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No integrations configured for this organization yet.
              </p>
            ) : (
              <div className="space-y-3">
                {connections.map((conn) => (
                  <div
                    key={conn.id}
                    className={`rounded-lg border p-3.5 transition-colors ${
                      selectedId === conn.id ? "border-primary bg-primary/5" : "border-border"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedId(conn.id);
                          }}
                          className="text-left text-sm font-medium hover:underline"
                        >
                          {conn.connectionName}
                        </button>
                        <div className="text-xs text-muted-foreground">
                          Type: {conn.connectorType}
                          {conn.externalAccountId ? ` · Account: ${conn.externalAccountId}` : ""}
                          {" · "}Last sync:{" "}
                          {conn.lastSyncAt ? new Date(conn.lastSyncAt).toLocaleString() : "Never"}
                        </div>
                      </div>
                      <Badge variant={statusBadgeVariant(conn.status)}>{conn.status}</Badge>
                    </div>

                    {conn.lastErrorMessage && (
                      <div className="mt-2 flex items-start gap-1.5 rounded bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>
                          {conn.lastErrorCode ? `${conn.lastErrorCode}: ` : ""}
                          {conn.lastErrorMessage}
                        </span>
                      </div>
                    )}

                    {canManage && conn.status !== "disconnected" && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button
                          variant="outline"
                          className="h-7 px-2.5 text-xs"
                          onClick={() => {
                            void handleSyncMode(conn.id, "validation");
                          }}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Validate
                        </Button>
                        {conn.hasActiveCredential && conn.status === "active" && (
                          <>
                            <Button
                              variant="outline"
                              className="h-7 px-2.5 text-xs"
                              onClick={() => {
                                void handleSyncMode(conn.id, "initial");
                              }}
                            >
                              Initial Sync
                            </Button>
                            <Button
                              variant="outline"
                              className="h-7 px-2.5 text-xs"
                              onClick={() => {
                                void handleSyncMode(conn.id, "incremental");
                              }}
                            >
                              Incremental Sync
                            </Button>
                            <Button
                              variant="outline"
                              className="h-7 px-2.5 text-xs"
                              onClick={() => {
                                void handleRegisterWatch(conn.id);
                              }}
                            >
                              <Bell className="h-3.5 w-3.5" />
                              Enable Watch
                            </Button>
                          </>
                        )}
                        {(!conn.hasActiveCredential || conn.status === "revoked") && (
                          <Button
                            variant="outline"
                            className="h-7 px-2.5 text-xs"
                            onClick={() => {
                              void handleConnectGoogleOAuth(conn.id);
                            }}
                          >
                            <Link2 className="h-3.5 w-3.5" />
                            Reconnect Google
                          </Button>
                        )}
                        <Button
                          variant="outline"
                          className="h-7 px-2.5 text-xs text-destructive hover:text-destructive"
                          onClick={() => {
                            void handleDisconnect(conn.id);
                          }}
                        >
                          <Unplug className="h-3.5 w-3.5" />
                          Disconnect
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {selectedConnection && (
              <div className="space-y-4 border-t border-border pt-4">
                <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                  <div className="rounded border border-border p-2">
                    <div className="text-muted-foreground">Incremental Cursor</div>
                    <div className="font-medium">
                      {checkpointSummary?.hasIncrementalCursor ? "Active" : "Pending Initial Sync"}
                    </div>
                  </div>
                  <div className="rounded border border-border p-2">
                    <div className="text-muted-foreground">Webhook Watch</div>
                    <div className="font-medium">
                      {checkpointSummary?.watchChannelActive ? "Subscribed" : "Off"}
                    </div>
                  </div>
                  <div className="rounded border border-border p-2">
                    <div className="text-muted-foreground">Imported Docs</div>
                    <div className="font-medium">{resourceCounts?.active ?? 0}</div>
                  </div>
                  <div className="rounded border border-border p-2">
                    <div className="text-muted-foreground">Failed Docs</div>
                    <div className="font-medium">{latestFailedCount}</div>
                  </div>
                </div>

                {selectedConnection.connectorType === "google_drive" &&
                  selectedConnection.status !== "disconnected" && (
                    <div className="space-y-3 rounded-lg border border-border p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-medium">
                          <FolderOpen className="h-3.5 w-3.5 text-primary" />
                          Authorized Google Drive Folders
                        </div>
                        {canManage && selectedConnection.hasActiveCredential && (
                          <Button
                            type="button"
                            variant="outline"
                            className="h-7 px-2.5 text-xs"
                            disabled={loadingFolders}
                            onClick={() => {
                              void handleBrowseFolders();
                            }}
                          >
                            {loadingFolders ? "Loading..." : "Browse Drive Folders"}
                          </Button>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {readSelectedFolders(selectedConnection.config).length === 0 ? (
                          <span className="text-xs text-muted-foreground">
                            No folders selected yet. Select at least one folder before syncing.
                          </span>
                        ) : (
                          readSelectedFolders(selectedConnection.config).map((f) => (
                            <Badge key={f.id} variant="secondary" className="gap-1.5 text-xs">
                              <span>{f.name ? `${f.name} (${f.id})` : f.id}</span>
                              {canManage &&
                                readSelectedFolders(selectedConnection.config).length > 1 && (
                                  <button
                                    type="button"
                                    aria-label={`Remove folder ${f.name ?? f.id}`}
                                    disabled={savingFolders}
                                    onClick={() => {
                                      void handleRemoveFolder(f.id);
                                    }}
                                    className="ml-0.5 rounded px-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                                  >
                                    ×
                                  </button>
                                )}
                            </Badge>
                          ))
                        )}
                      </div>

                      {canManage && selectedConnection.hasActiveCredential && (
                        <div className="space-y-2 border-t border-border/60 pt-2">
                          <div className="flex gap-2">
                            <input
                              type="text"
                              aria-label="Search Drive folders"
                              value={folderQuery}
                              onChange={(e) => {
                                setFolderQuery(e.target.value);
                              }}
                              placeholder="Filter folders by name..."
                              className="flex-1 rounded border border-border bg-background px-2.5 py-1 text-xs"
                            />
                            <Button
                              type="button"
                              variant="outline"
                              className="h-7 px-2.5 text-xs"
                              disabled={loadingFolders}
                              onClick={() => {
                                void handleBrowseFolders();
                              }}
                            >
                              Search
                            </Button>
                          </div>

                          {folders.length > 0 && (
                            <div className="max-h-40 space-y-1 overflow-y-auto rounded border border-border bg-background p-2">
                              {folders.map((folder) => (
                                <label
                                  key={folder.id}
                                  className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 text-xs hover:bg-muted/50"
                                >
                                  <span className="flex items-center gap-2">
                                    <input
                                      type="checkbox"
                                      checked={selectedFolderIds.includes(folder.id)}
                                      onChange={() => {
                                        handleToggleFolderSelection(folder.id);
                                      }}
                                    />
                                    <span>{folder.name}</span>
                                  </span>
                                  <span className="font-mono text-[10px] text-muted-foreground">
                                    {folder.id}
                                  </span>
                                </label>
                              ))}
                              {foldersNextToken && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  className="h-6 w-full text-xs"
                                  disabled={loadingFolders}
                                  onClick={() => {
                                    void handleBrowseFolders(foldersNextToken);
                                  }}
                                >
                                  Load More Folders
                                </Button>
                              )}
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              aria-label="Add Drive folder ID"
                              value={manualFolderId}
                              onChange={(e) => {
                                setManualFolderId(e.target.value);
                              }}
                              placeholder="Or paste Drive Folder ID..."
                              className="flex-1 rounded border border-border bg-background px-2.5 py-1 text-xs"
                            />
                            <label className="flex items-center gap-1.5 text-xs">
                              <input
                                type="checkbox"
                                checked={includeSubfolders}
                                onChange={(e) => {
                                  setIncludeSubfolders(e.target.checked);
                                }}
                              />
                              Include subfolders
                            </label>
                            <Button
                              type="button"
                              className="h-7 px-3 text-xs"
                              disabled={savingFolders}
                              onClick={() => {
                                void handleSaveSelectedFolders();
                              }}
                            >
                              {savingFolders ? "Saving..." : "Save Selected Folders"}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                <div className="space-y-2">
                  {selectedConnection.config.oauthScopeProfile === "drive.file" &&
                    (resourceCounts?.active ?? 0) === 0 &&
                    recentRuns.some(
                      (r) => r.syncMode === "initial" && r.status === "succeeded",
                    ) && (
                      <div className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
                        Zero documents imported under <span className="font-mono">drive.file</span>.
                        Google Drive restricts <span className="font-mono">drive.file</span> to
                        files created or opened by Tessivra. For existing folders, select{" "}
                        <span className="font-mono">drive.readonly</span> and click Reconnect
                        Google.
                      </div>
                    )}

                  <div className="text-xs font-medium text-muted-foreground">
                    Recent Sync Activity &amp; Errors
                    {hasActiveRun && (
                      <span className="ml-2 text-primary">
                        (Sync in progress — auto-refreshing...)
                      </span>
                    )}
                  </div>
                  {recentRuns.length === 0 && recentErrors.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No sync runs recorded yet.</p>
                  ) : (
                    <div className="space-y-1.5 text-xs">
                      {recentRuns.slice(0, 5).map((run) => (
                        <div key={run.id} className="space-y-1 rounded bg-muted/40 px-2.5 py-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono">
                              {run.syncMode} · {run.itemsSeen} seen · {run.itemsIngested} ingested ·{" "}
                              {run.itemsSkipped} skipped · {run.itemsFailed} failed
                            </span>
                            <div className="flex items-center gap-1.5">
                              {canManage &&
                                selectedConnection.hasActiveCredential &&
                                (run.status === "failed" || run.status === "partial_failure") &&
                                (run.syncMode === "validation" ||
                                  run.syncMode === "initial" ||
                                  run.syncMode === "incremental") && (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    className="h-5 px-2 text-[11px]"
                                    onClick={() => {
                                      void handleSyncMode(
                                        selectedConnection.id,
                                        run.syncMode as "validation" | "initial" | "incremental",
                                      );
                                    }}
                                  >
                                    Retry
                                  </Button>
                                )}
                              <Badge variant={statusBadgeVariant(run.status)}>{run.status}</Badge>
                            </div>
                          </div>
                          {run.errorMessage && (
                            <div className="text-[11px] text-destructive">
                              {run.errorCode ? `${run.errorCode}: ` : ""}
                              {run.errorMessage}
                            </div>
                          )}
                        </div>
                      ))}
                      {recentErrors.map((ev) => (
                        <div
                          key={ev.id}
                          className="rounded border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-destructive"
                        >
                          {ev.eventType}: {ev.errorCode ?? ev.status} — {ev.errorMessage ?? "Error"}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {syncedResources.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-muted-foreground">
                      Synchronized Drive Resources
                    </div>
                    <div className="max-h-36 space-y-1 overflow-y-auto text-xs">
                      {syncedResources.slice(0, 10).map((item) => (
                        <div
                          key={item.id}
                          className="flex items-center justify-between rounded border border-border/70 px-2.5 py-1"
                        >
                          <span className="truncate font-medium">
                            {item.title ?? item.externalResourceId}
                          </span>
                          <Badge variant={statusBadgeVariant(item.syncState)}>
                            {item.syncState}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <GitHubIntegrationPanel canManage={canManage} />
    </div>
  );
}
