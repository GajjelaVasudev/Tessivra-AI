import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Database,
  FileText,
  GitCompare,
  ListChecks,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  fetchApiHealth,
  fetchDbHealth,
  type ApiHealthPayload,
  type DbHealthPayload,
} from "@/lib/api";
import { ClaimsReviewPage } from "@/pages/ClaimsReviewPage";
import { DocumentsPage } from "@/pages/DocumentsPage";
import { PolicyChangesPage } from "@/pages/PolicyChangesPage";

type ActiveTab = "documents" | "claims" | "changes" | "health";

type LoadState<T> =
  { status: "loading" } | { status: "success"; data: T } | { status: "error"; message: string };

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("documents");
  const [apiState, setApiState] = useState<LoadState<ApiHealthPayload>>({ status: "loading" });
  const [dbState, setDbState] = useState<LoadState<DbHealthPayload>>({ status: "loading" });

  const refreshHealth = useCallback(async (signal?: AbortSignal) => {
    setApiState({ status: "loading" });
    setDbState({ status: "loading" });

    const [apiResult, dbResult] = await Promise.allSettled([
      fetchApiHealth(signal),
      fetchDbHealth(signal),
    ]);

    if (signal?.aborted) return;

    if (apiResult.status === "fulfilled") {
      setApiState({ status: "success", data: apiResult.value });
    } else {
      setApiState({
        status: "error",
        message:
          apiResult.reason instanceof Error ? apiResult.reason.message : "Backend unreachable",
      });
    }

    if (dbResult.status === "fulfilled") {
      setDbState({ status: "success", data: dbResult.value });
    } else {
      setDbState({
        status: "error",
        message:
          dbResult.reason instanceof Error ? dbResult.reason.message : "Database check failed",
      });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refreshHealth(controller.signal);
    return () => {
      controller.abort();
    };
  }, [refreshHealth]);

  const isRefreshing = apiState.status === "loading" || dbState.status === "loading";

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-semibold tracking-tight">Tessivra AI</h1>
              <p className="text-xs text-muted-foreground">
                Organizational Change Impact Intelligence Platform
              </p>
            </div>
          </div>

          <nav className="flex items-center gap-2" aria-label="Primary navigation">
            <Button
              variant={activeTab === "documents" ? "default" : "outline"}
              onClick={() => {
                setActiveTab("documents");
              }}
            >
              <FileText className="h-4 w-4" />
              Documents
            </Button>
            <Button
              variant={activeTab === "claims" ? "default" : "outline"}
              onClick={() => {
                setActiveTab("claims");
              }}
            >
              <ListChecks className="h-4 w-4" />
              Claims Review
            </Button>
            <Button
              variant={activeTab === "changes" ? "default" : "outline"}
              onClick={() => {
                setActiveTab("changes");
              }}
            >
              <GitCompare className="h-4 w-4" />
              Policy Changes
            </Button>
            <Button
              variant={activeTab === "health" ? "default" : "outline"}
              onClick={() => {
                setActiveTab("health");
              }}
            >
              <Activity className="h-4 w-4" />
              System Health
            </Button>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-8">
        {activeTab === "documents" ? (
          <DocumentsPage />
        ) : activeTab === "claims" ? (
          <ClaimsReviewPage />
        ) : activeTab === "changes" ? (
          <PolicyChangesPage />
        ) : (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-xl font-semibold">System Health &amp; Connectivity</h2>
                <p className="text-sm text-muted-foreground">
                  Live status across the Express API and PostgreSQL + pgvector runtime.
                </p>
              </div>
              <Button
                variant="outline"
                onClick={() => {
                  void refreshHealth();
                }}
                disabled={isRefreshing}
              >
                <RefreshCw className={`h-4 w-4 ${isRefreshing ? "animate-spin" : ""}`} />
                {isRefreshing ? "Checking..." : "Refresh Health"}
              </Button>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <Card>
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <CardTitle className="flex items-center gap-2">
                      <Activity className="h-4 w-4 text-primary" />
                      Backend API
                    </CardTitle>
                    {apiState.status === "loading" && (
                      <Badge variant="secondary">Checking...</Badge>
                    )}
                    {apiState.status === "success" && <Badge variant="success">Connected</Badge>}
                    {apiState.status === "error" && (
                      <Badge variant="destructive">Unavailable</Badge>
                    )}
                  </div>
                  <CardDescription>Endpoint: /api/health</CardDescription>
                </CardHeader>
                <CardContent className="text-sm">
                  {apiState.status === "loading" && (
                    <p className="text-muted-foreground">Connecting to backend service...</p>
                  )}
                  {apiState.status === "error" && (
                    <p className="text-destructive" role="alert">
                      {apiState.message}
                    </p>
                  )}
                  {apiState.status === "success" && (
                    <dl className="space-y-1.5">
                      <div className="flex justify-between">
                        <dt className="text-muted-foreground">Service</dt>
                        <dd className="font-mono text-xs">{apiState.data.service}</dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-muted-foreground">Version</dt>
                        <dd className="font-mono text-xs">{apiState.data.version}</dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-muted-foreground">Uptime</dt>
                        <dd className="font-mono text-xs">{apiState.data.uptimeSeconds}s</dd>
                      </div>
                    </dl>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <CardTitle className="flex items-center gap-2">
                      <Database className="h-4 w-4 text-primary" />
                      PostgreSQL &amp; pgvector
                    </CardTitle>
                    {dbState.status === "loading" && <Badge variant="secondary">Checking...</Badge>}
                    {dbState.status === "success" && dbState.data.status === "ok" && (
                      <Badge variant="success">Ready</Badge>
                    )}
                    {dbState.status === "success" && dbState.data.status === "degraded" && (
                      <Badge variant="warning">Degraded</Badge>
                    )}
                    {dbState.status === "error" && <Badge variant="destructive">Error</Badge>}
                  </div>
                  <CardDescription>Endpoint: /api/health/db</CardDescription>
                </CardHeader>
                <CardContent className="text-sm">
                  {dbState.status === "loading" && (
                    <p className="text-muted-foreground">
                      Verifying database query &amp; extensions...
                    </p>
                  )}
                  {dbState.status === "error" && (
                    <p className="text-destructive" role="alert">
                      {dbState.message}
                    </p>
                  )}
                  {dbState.status === "success" && (
                    <dl className="space-y-1.5">
                      <div className="flex justify-between">
                        <dt className="text-muted-foreground">Database</dt>
                        <dd className="font-mono text-xs">{dbState.data.database}</dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-muted-foreground">pgvector</dt>
                        <dd className="font-mono text-xs">
                          {dbState.data.pgvector?.installed
                            ? `enabled (v${dbState.data.pgvector.version ?? "unknown"})`
                            : "not installed"}
                        </dd>
                      </div>
                      {dbState.data.latencyMs !== undefined && (
                        <div className="flex justify-between">
                          <dt className="text-muted-foreground">Query latency</dt>
                          <dd className="font-mono text-xs">{dbState.data.latencyMs} ms</dd>
                        </div>
                      )}
                    </dl>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
