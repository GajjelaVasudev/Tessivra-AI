import { useCallback, useEffect, useState, type SyntheticEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Link2,
  PlugZap,
  RefreshCw,
  Shield,
  Unplug,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  createIntegrationConnection,
  disconnectIntegrationConnection,
  getIntegrationConnectionStatus,
  listConnectors,
  listIntegrationConnections,
  triggerIntegrationSync,
  type ConnectorCatalogItem,
  type IntegrationConnectionItem,
  type IntegrationEventItem,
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

export function IntegrationsPage({ canManage }: { canManage: boolean }) {
  const [connectors, setConnectors] = useState<ConnectorCatalogItem[]>([]);
  const [connections, setConnections] = useState<IntegrationConnectionItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [recentRuns, setRecentRuns] = useState<IntegrationSyncRunItem[]>([]);
  const [recentErrors, setRecentErrors] = useState<IntegrationEventItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [connectionName, setConnectionName] = useState("Corporate Policy Drive");
  const [oauthScopeProfile, setOauthScopeProfile] = useState<"drive.file" | "drive.readonly">(
    "drive.file",
  );
  const [includeSharedDrives, setIncludeSharedDrives] = useState(true);
  const [submitting, setSubmitting] = useState(false);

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
      const status = await getIntegrationConnectionStatus(connectionId, signal);
      if (signal?.aborted) return;
      setRecentRuns(status.recentRuns);
      setRecentErrors(status.recentErrors);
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
      return;
    }
    const controller = new AbortController();
    void loadConnectionStatus(selectedId, controller.signal);
    return () => {
      controller.abort();
    };
  }, [selectedId, loadConnectionStatus]);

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
        `Connection "${created.connectionName}" configured. Ready for M1 OAuth & sync activation.`,
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to configure connection");
    } finally {
      setSubmitting(false);
    }
  };

  const handleValidateSync = async (connectionId: string) => {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const result = await triggerIntegrationSync(connectionId, "validation");
      setStatusMessage(`Validation sync job (${result.run.status}) queued cleanly.`);
      await loadOverview();
      await loadConnectionStatus(connectionId);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to trigger synchronization");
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
              Registered connector adapters and Google Drive M1 readiness contracts.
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
                <Button type="submit" disabled={submitting} className="w-full">
                  <Link2 className="h-4 w-4" />
                  {submitting ? "Saving..." : "Add Google Drive Configuration"}
                </Button>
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
              Active organization connections, sync telemetry, and error diagnostics.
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
                          Type: {conn.connectorType} · Last sync:{" "}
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
                            void handleValidateSync(conn.id);
                          }}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Validate
                        </Button>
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

            {selectedId && (
              <div className="space-y-2 border-t border-border pt-3">
                <div className="text-xs font-medium text-muted-foreground">
                  Recent Sync Activity &amp; Errors
                </div>
                {recentRuns.length === 0 && recentErrors.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No sync runs recorded yet.</p>
                ) : (
                  <div className="space-y-1.5 text-xs">
                    {recentRuns.slice(0, 5).map((run) => (
                      <div
                        key={run.id}
                        className="flex items-center justify-between rounded bg-muted/40 px-2.5 py-1.5"
                      >
                        <span className="font-mono">
                          {run.syncMode} · {run.itemsIngested} ingested / {run.itemsFailed} failed
                        </span>
                        <Badge variant={statusBadgeVariant(run.status)}>{run.status}</Badge>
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
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
