import { useCallback, useEffect, useState, type SyntheticEvent } from "react";
import {
  Activity,
  Building2,
  Database,
  FileText,
  GitCompare,
  ListChecks,
  LogOut,
  PlugZap,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  fetchApiHealth,
  fetchDbHealth,
  fetchSessionContext,
  setActiveOrganizationHeader,
  type ApiHealthPayload,
  type DbHealthPayload,
  type SessionContextPayload,
} from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { ClaimsReviewPage } from "@/pages/ClaimsReviewPage";
import { DocumentsPage } from "@/pages/DocumentsPage";
import { IntegrationsPage } from "@/pages/IntegrationsPage";
import { PolicyChangesPage } from "@/pages/PolicyChangesPage";

type ActiveTab = "documents" | "claims" | "changes" | "integrations" | "health";

type LoadState<T> =
  { status: "loading" } | { status: "success"; data: T } | { status: "error"; message: string };

function getInitialTab(): ActiveTab {
  if (typeof window === "undefined") return "documents";
  const pathname = window.location.pathname;
  if (pathname === "/integrations" || pathname.startsWith("/integrations/")) {
    return "integrations";
  }
  const tab = new URLSearchParams(window.location.search).get("tab");
  if (
    tab === "documents" ||
    tab === "claims" ||
    tab === "changes" ||
    tab === "integrations" ||
    tab === "health"
  ) {
    return tab;
  }
  return "documents";
}

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>(getInitialTab);
  const [sessionState, setSessionState] = useState<LoadState<SessionContextPayload>>({
    status: "loading",
  });
  const [apiState, setApiState] = useState<LoadState<ApiHealthPayload>>({ status: "loading" });
  const [dbState, setDbState] = useState<LoadState<DbHealthPayload>>({ status: "loading" });

  // Auth / org onboarding form states
  const [authMode, setAuthMode] = useState<"sign_in" | "sign_up">("sign_in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [orgName, setOrgName] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const refreshSession = useCallback(async (signal?: AbortSignal) => {
    try {
      const ctx = await fetchSessionContext(signal);
      if (signal?.aborted) return;
      setActiveOrganizationHeader(ctx.activeOrganization?.id ?? null);
      setSessionState({ status: "success", data: ctx });
    } catch (err: unknown) {
      if (signal?.aborted) return;
      setSessionState({
        status: "error",
        message: err instanceof Error ? err.message : "Failed to load session",
      });
    }
  }, []);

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
    void refreshSession(controller.signal);
    void refreshHealth(controller.signal);
    return () => {
      controller.abort();
    };
  }, [refreshSession, refreshHealth]);

  const handleAuthSubmit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      if (authMode === "sign_in") {
        const res = await authClient.signIn.email({ email, password });
        if (res.error) throw new Error(res.error.message ?? "Sign in failed");
      } else {
        const res = await authClient.signUp.email({
          email,
          password,
          name: fullName.trim() || email.split("@")[0] || "User",
        });
        if (res.error) throw new Error(res.error.message ?? "Sign up failed");
        if (orgName.trim()) {
          const slug = `${orgName
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")}-${String(Date.now()).slice(-5)}`;
          const orgRes = await authClient.organization.create({
            name: orgName.trim(),
            slug,
          });
          if (orgRes.data?.id) {
            await authClient.organization.setActive({ organizationId: orgRes.data.id });
          }
        }
      }
      await refreshSession();
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleCreateOrg = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!orgName.trim()) return;
    setAuthBusy(true);
    setAuthError(null);
    try {
      const slug = `${orgName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")}-${String(Date.now()).slice(-5)}`;
      const res = await authClient.organization.create({
        name: orgName.trim(),
        slug,
      });
      if (res.error) throw new Error(res.error.message ?? "Organization creation failed");
      if (res.data.id) {
        await authClient.organization.setActive({ organizationId: res.data.id });
      }
      setOrgName("");
      await refreshSession();
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : "Failed to create organization");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    await authClient.signOut();
    setActiveOrganizationHeader(null);
    await refreshSession();
  };

  const handleOrgSwitch = async (orgId: string) => {
    setActiveOrganizationHeader(orgId);
    await authClient.organization.setActive({ organizationId: orgId });
    await refreshSession();
  };

  const sessionData = sessionState.status === "success" ? sessionState.data : null;
  const isAuthenticated = Boolean(sessionData?.authenticated && sessionData.activeOrganization);
  const needsOrgSelection = Boolean(sessionData?.authenticated && !sessionData.activeOrganization);
  const canManageIntegrations = Boolean(sessionData?.permissions.integration?.includes("manage"));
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

          <div className="flex flex-wrap items-center gap-3">
            {isAuthenticated && sessionData?.activeOrganization && (
              <div className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1 text-xs">
                <Building2 className="h-3.5 w-3.5 text-primary" />
                {sessionData.memberships.length > 1 ? (
                  <select
                    aria-label="Active organization"
                    value={sessionData.activeOrganization.id}
                    onChange={(e) => {
                      void handleOrgSwitch(e.target.value);
                    }}
                    className="bg-transparent font-medium outline-none"
                  >
                    {sessionData.memberships.map((m) => (
                      <option key={m.organizationId} value={m.organizationId}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="font-medium">{sessionData.activeOrganization.name}</span>
                )}
                <Badge variant="secondary">{sessionData.activeOrganization.role}</Badge>
              </div>
            )}

            <nav className="flex flex-wrap items-center gap-2" aria-label="Primary navigation">
              {isAuthenticated && (
                <>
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
                    variant={activeTab === "integrations" ? "default" : "outline"}
                    onClick={() => {
                      setActiveTab("integrations");
                    }}
                  >
                    <PlugZap className="h-4 w-4" />
                    Integrations
                  </Button>
                </>
              )}
              <Button
                variant={activeTab === "health" ? "default" : "outline"}
                onClick={() => {
                  setActiveTab("health");
                }}
              >
                <Activity className="h-4 w-4" />
                System Health
              </Button>
              {sessionData?.authenticated && (
                <Button
                  variant="outline"
                  onClick={() => {
                    void handleSignOut();
                  }}
                >
                  <LogOut className="h-4 w-4" />
                  Sign Out
                </Button>
              )}
            </nav>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-8">
        {activeTab === "health" ? (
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
        ) : sessionState.status === "loading" ? (
          <p className="text-sm text-muted-foreground">Verifying authenticated session...</p>
        ) : !sessionData?.authenticated ? (
          <Card className="mx-auto max-w-md">
            <CardHeader>
              <CardTitle>
                {authMode === "sign_in" ? "Sign in to Tessivra AI" : "Create Tessivra Account"}
              </CardTitle>
              <CardDescription>
                Organization-isolated access protected by Better Auth sessions and PostgreSQL RLS.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {authError && (
                <div
                  className="rounded border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  role="alert"
                >
                  {authError}
                </div>
              )}
              <form
                onSubmit={(event) => {
                  void handleAuthSubmit(event);
                }}
                className="space-y-3"
              >
                {authMode === "sign_up" && (
                  <>
                    <div>
                      <label
                        className="mb-1 block text-xs text-muted-foreground"
                        htmlFor="auth-name"
                      >
                        Full Name
                      </label>
                      <input
                        id="auth-name"
                        type="text"
                        value={fullName}
                        onChange={(e) => {
                          setFullName(e.target.value);
                        }}
                        className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm"
                        required
                      />
                    </div>
                    <div>
                      <label
                        className="mb-1 block text-xs text-muted-foreground"
                        htmlFor="auth-org"
                      >
                        Organization Name
                      </label>
                      <input
                        id="auth-org"
                        type="text"
                        value={orgName}
                        onChange={(e) => {
                          setOrgName(e.target.value);
                        }}
                        className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm"
                        placeholder="Acme Legal"
                      />
                    </div>
                  </>
                )}
                <div>
                  <label className="mb-1 block text-xs text-muted-foreground" htmlFor="auth-email">
                    Email
                  </label>
                  <input
                    id="auth-email"
                    type="email"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                    }}
                    className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm"
                    required
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-muted-foreground" htmlFor="auth-pass">
                    Password
                  </label>
                  <input
                    id="auth-pass"
                    type="password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                    }}
                    className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm"
                    required
                  />
                </div>
                <Button type="submit" disabled={authBusy} className="w-full">
                  {authBusy
                    ? "Authenticating..."
                    : authMode === "sign_in"
                      ? "Sign In"
                      : "Create Account"}
                </Button>
              </form>
              <button
                type="button"
                className="w-full text-center text-xs text-primary hover:underline"
                onClick={() => {
                  setAuthMode(authMode === "sign_in" ? "sign_up" : "sign_in");
                  setAuthError(null);
                }}
              >
                {authMode === "sign_in"
                  ? "Need an account? Sign up"
                  : "Already have an account? Sign in"}
              </button>
            </CardContent>
          </Card>
        ) : needsOrgSelection ? (
          <Card className="mx-auto max-w-md">
            <CardHeader>
              <CardTitle>Create or Select an Organization</CardTitle>
              <CardDescription>
                Every document, integration, and claim is scoped strictly to an organization.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {sessionData.memberships.map((m) => (
                <Button
                  key={m.organizationId}
                  variant="outline"
                  className="w-full justify-between"
                  onClick={() => {
                    void handleOrgSwitch(m.organizationId);
                  }}
                >
                  <span>{m.name}</span>
                  <Badge variant="secondary">{m.role}</Badge>
                </Button>
              ))}
              <form
                onSubmit={(event) => {
                  void handleCreateOrg(event);
                }}
                className="space-y-2 border-t border-border pt-3"
              >
                <label className="block text-xs text-muted-foreground" htmlFor="new-org-input">
                  Create New Organization
                </label>
                <input
                  id="new-org-input"
                  type="text"
                  value={orgName}
                  onChange={(e) => {
                    setOrgName(e.target.value);
                  }}
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm"
                  placeholder="Acme Compliance"
                  required
                />
                <Button type="submit" disabled={authBusy} className="w-full">
                  Create Organization
                </Button>
              </form>
            </CardContent>
          </Card>
        ) : activeTab === "documents" ? (
          <DocumentsPage />
        ) : activeTab === "claims" ? (
          <ClaimsReviewPage />
        ) : activeTab === "changes" ? (
          <PolicyChangesPage />
        ) : (
          <IntegrationsPage canManage={canManageIntegrations} />
        )}
      </main>
    </div>
  );
}
