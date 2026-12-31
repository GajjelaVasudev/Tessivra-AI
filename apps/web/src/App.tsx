import { useCallback, useEffect, useState, type SyntheticEvent } from "react";
import { Activity, Database, LogOut, RefreshCw } from "lucide-react";
import { LandingPage } from "@/components/landing/LandingPage";
import { TessivraLogo } from "@/components/landing/TessivraLogo";
import { AppSidebar, type WorkspaceTab } from "@/components/shell/AppSidebar";
import { AppTopBar } from "@/components/shell/AppTopBar";
import { GlassButton } from "@/components/shell/GlassButton";
import { StatusBadge } from "@/components/shell/StatusBadge";
import {
  fetchApiHealth,
  fetchDbHealth,
  fetchSessionContext,
  setActiveOrganizationHeader,
  type ApiHealthPayload,
  type DbHealthPayload,
  type KnowledgeSearchHitItem,
  type SessionContextPayload,
} from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import {
  fetchDashboardSummary,
  type DashboardActivityItem,
  type DashboardNotificationItem,
  type DashboardSummary,
} from "@/lib/dashboard-api";
import { ClaimsReviewPage } from "@/pages/ClaimsReviewPage";
import { DashboardOverviewPage } from "@/pages/DashboardOverviewPage";
import { DocumentsPage } from "@/pages/DocumentsPage";
import { ImpactAnalysisPage } from "@/pages/ImpactAnalysisPage";
import { IntegrationsPage } from "@/pages/IntegrationsPage";
import { KnowledgeBasePage } from "@/pages/KnowledgeBasePage";
import { OrgIntelligencePage } from "@/pages/OrgIntelligencePage";
import { PolicyChangesPage } from "@/pages/PolicyChangesPage";
import { RemediationPage } from "@/pages/RemediationPage";

type LoadState<T> =
  { status: "loading" } | { status: "success"; data: T } | { status: "error"; message: string };

const VALID_TABS: ReadonlySet<string> = new Set([
  "overview",
  "knowledge",
  "documents",
  "claims",
  "changes",
  "impact",
  "remediation",
  "org",
  "integrations",
  "health",
]);

function getInitialTab(): WorkspaceTab {
  if (typeof window === "undefined") return "overview";
  const pathname = window.location.pathname;
  if (pathname === "/integrations" || pathname.startsWith("/integrations/")) {
    return "integrations";
  }
  const tab = new URLSearchParams(window.location.search).get("tab");
  if (tab && VALID_TABS.has(tab)) {
    return tab as WorkspaceTab;
  }
  return "overview";
}

export function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>(getInitialTab);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // Cross-page deep-link state
  const [impactTargetAnalysisId, setImpactTargetAnalysisId] = useState<string | null>(null);
  const [impactTargetFindingId, setImpactTargetFindingId] = useState<string | null>(null);
  const [remediationTargetProposalId, setRemediationTargetProposalId] = useState<string | null>(
    null,
  );
  const [documentTargetId, setDocumentTargetId] = useState<string | null>(null);

  const [sessionState, setSessionState] = useState<LoadState<SessionContextPayload>>({
    status: "loading",
  });
  const [apiState, setApiState] = useState<LoadState<ApiHealthPayload>>({ status: "loading" });
  const [dbState, setDbState] = useState<LoadState<DbHealthPayload>>({ status: "loading" });
  const [dashboardSummary, setDashboardSummary] = useState<DashboardSummary | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [dashboardError, setDashboardError] = useState<string | null>(null);

  // Auth / org onboarding form states
  const [authMode, setAuthMode] = useState<"sign_in" | "sign_up">("sign_in");
  const [showAuthScreen, setShowAuthScreen] = useState(() => {
    if (typeof window === "undefined") return true;
    const params = new URLSearchParams(window.location.search);
    return (
      window.location.pathname !== "/" ||
      params.has("tab") ||
      params.has("auth") ||
      params.has("installation_id")
    );
  });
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

  const refreshDashboard = useCallback(async (signal?: AbortSignal) => {
    setDashboardLoading(true);
    setDashboardError(null);
    try {
      const data = await fetchDashboardSummary(signal);
      if (!signal?.aborted && "metrics" in data) {
        setDashboardSummary(data);
      }
    } catch (err: unknown) {
      if (!signal?.aborted) {
        setDashboardError(err instanceof Error ? err.message : "Failed to load dashboard summary");
      }
    } finally {
      if (!signal?.aborted) {
        setDashboardLoading(false);
      }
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

  const sessionData = sessionState.status === "success" ? sessionState.data : null;
  const isAuthenticated = Boolean(sessionData?.authenticated && sessionData.activeOrganization);
  const needsOrgSelection = Boolean(sessionData?.authenticated && !sessionData.activeOrganization);
  const canManageIntegrations = Boolean(sessionData?.permissions.integration?.includes("manage"));
  const canUploadDocuments = Boolean(sessionData?.permissions.document?.includes("write"));
  const isRefreshing = apiState.status === "loading" || dbState.status === "loading";

  useEffect(() => {
    if (!isAuthenticated) {
      setDashboardSummary(null);
      setDashboardError(null);
      return;
    }
    const controller = new AbortController();
    void refreshDashboard(controller.signal);
    return () => {
      controller.abort();
    };
  }, [isAuthenticated, sessionData?.activeOrganization?.id, refreshDashboard]);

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
    setDashboardSummary(null);
    await refreshSession();
  };

  const handleOrgSwitch = async (orgId: string) => {
    setActiveOrganizationHeader(orgId);
    await authClient.organization.setActive({ organizationId: orgId });
    await refreshSession();
  };

  const openImpact = (opts?: { analysisId?: string; findingId?: string }) => {
    setImpactTargetAnalysisId(opts?.analysisId ?? null);
    setImpactTargetFindingId(opts?.findingId ?? null);
    setActiveTab("impact");
  };

  const openRemediation = (proposalId?: string) => {
    setRemediationTargetProposalId(proposalId ?? null);
    setActiveTab("remediation");
  };

  const openDocument = (documentId: string) => {
    setDocumentTargetId(documentId);
    setActiveTab("documents");
  };

  const handleSelectNotification = (item: DashboardNotificationItem) => {
    if (item.kind === "impact_finding") {
      openImpact({ analysisId: item.analysisId, findingId: item.entityId });
    } else {
      openRemediation(item.entityId);
    }
  };

  const handleSelectActivity = (item: DashboardActivityItem) => {
    if (item.targetTab === "impact") {
      openImpact({
        analysisId: item.analysisId,
        findingId:
          item.kind === "impact_flagged" ||
          item.kind === "impact_ruled_out" ||
          item.kind === "impact_reviewed"
            ? (item.targetId ?? undefined)
            : undefined,
      });
    } else if (item.targetTab === "remediation") {
      openRemediation(item.targetId ?? undefined);
    } else {
      setActiveTab(item.targetTab);
    }
  };

  const handleSelectSearchHit = (hit: KnowledgeSearchHitItem) => {
    openDocument(hit.claim.documentId);
  };

  // Preserve public marketing landing page at `/` for unauthenticated visitors
  if (sessionState.status === "success" && !sessionData?.authenticated && !showAuthScreen) {
    return (
      <LandingPage
        onSignIn={() => {
          setAuthMode("sign_in");
          setShowAuthScreen(true);
        }}
        onGetStarted={() => {
          setAuthMode("sign_up");
          setShowAuthScreen(true);
        }}
      />
    );
  }

  const renderHealthSection = () => (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-[26px] font-bold tracking-[-0.4px] text-[#F0E8FF]">
            System Health &amp; Connectivity
          </h1>
          <p className="text-sm text-[#CDC2D6]">
            Live status across the Express API and PostgreSQL + pgvector runtime.
          </p>
        </div>
        <GlassButton
          variant="secondary"
          size="sm"
          onClick={() => {
            void refreshHealth();
          }}
          disabled={isRefreshing}
        >
          <RefreshCw className={`h-4 w-4 ${isRefreshing ? "animate-spin" : ""}`} />
          <span>{isRefreshing ? "Checking..." : "Refresh Health"}</span>
        </GlassButton>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="luminous-card rounded-2xl p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[#F0E8FF]">
              <Activity className="h-4 w-4 text-[#C2A4F4]" />
              Backend API
            </h2>
            {apiState.status === "loading" && <StatusBadge tone="muted">Checking...</StatusBadge>}
            {apiState.status === "success" && <StatusBadge tone="emerald">Connected</StatusBadge>}
            {apiState.status === "error" && <StatusBadge tone="red">Unavailable</StatusBadge>}
          </div>
          <p className="mt-1 font-app-mono text-[11px] text-[#CDC2D6]/75">Endpoint: /api/health</p>
          <div className="mt-4 text-sm">
            {apiState.status === "loading" && (
              <p className="text-xs text-[#CDC2D6]">Connecting to backend service...</p>
            )}
            {apiState.status === "error" && (
              <p className="text-xs text-[#FFA19B]" role="alert">
                {apiState.message}
              </p>
            )}
            {apiState.status === "success" && (
              <dl className="space-y-2 text-xs">
                <div className="flex justify-between">
                  <dt className="text-[#CDC2D6]/80">Service</dt>
                  <dd className="font-app-mono text-[#F0E8FF]">{apiState.data.service}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#CDC2D6]/80">Version</dt>
                  <dd className="font-app-mono text-[#F0E8FF]">{apiState.data.version}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#CDC2D6]/80">Uptime</dt>
                  <dd className="font-app-mono text-[#F0E8FF]">{apiState.data.uptimeSeconds}s</dd>
                </div>
              </dl>
            )}
          </div>
        </div>

        <div className="luminous-card rounded-2xl p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[#F0E8FF]">
              <Database className="h-4 w-4 text-[#C2A4F4]" />
              PostgreSQL &amp; pgvector
            </h2>
            {dbState.status === "loading" && <StatusBadge tone="muted">Checking...</StatusBadge>}
            {dbState.status === "success" && dbState.data.status === "ok" && (
              <StatusBadge tone="emerald">Ready</StatusBadge>
            )}
            {dbState.status === "success" && dbState.data.status === "degraded" && (
              <StatusBadge tone="amber">Degraded</StatusBadge>
            )}
            {dbState.status === "error" && <StatusBadge tone="red">Error</StatusBadge>}
          </div>
          <p className="mt-1 font-app-mono text-[11px] text-[#CDC2D6]/75">
            Endpoint: /api/health/db
          </p>
          <div className="mt-4 text-sm">
            {dbState.status === "loading" && (
              <p className="text-xs text-[#CDC2D6]">Verifying database query &amp; extensions...</p>
            )}
            {dbState.status === "error" && (
              <p className="text-xs text-[#FFA19B]" role="alert">
                {dbState.message}
              </p>
            )}
            {dbState.status === "success" && (
              <dl className="space-y-2 text-xs">
                <div className="flex justify-between">
                  <dt className="text-[#CDC2D6]/80">Database</dt>
                  <dd className="font-app-mono text-[#F0E8FF]">{dbState.data.database}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#CDC2D6]/80">pgvector</dt>
                  <dd className="font-app-mono text-[#F0E8FF]">
                    {dbState.data.pgvector?.installed
                      ? `enabled (v${dbState.data.pgvector.version ?? "unknown"})`
                      : "not installed"}
                  </dd>
                </div>
                {dbState.data.latencyMs !== undefined && (
                  <div className="flex justify-between">
                    <dt className="text-[#CDC2D6]/80">Query latency</dt>
                    <dd className="font-app-mono text-[#F0E8FF]">{dbState.data.latencyMs} ms</dd>
                  </div>
                )}
              </dl>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  // Unauthenticated / org-selection / loading Obsidian shell
  if (!isAuthenticated || !sessionData) {
    return (
      <div className="tessivra-app min-h-screen">
        <header className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-6 py-5">
          <div className="flex items-center gap-3">
            <TessivraLogo size={32} showWordmark={false} />
            <div>
              <h1 className="text-base font-bold tracking-tight text-[#F0E8FF]">Tessivra AI</h1>
              <p className="text-xs text-[#CDC2D6]/80">
                Organizational Change Impact Intelligence Platform
              </p>
            </div>
          </div>

          <nav className="flex items-center gap-2" aria-label="Utility navigation">
            <GlassButton
              variant={activeTab === "health" ? "primary" : "secondary"}
              size="sm"
              onClick={() => {
                setActiveTab("health");
              }}
            >
              <Activity className="h-3.5 w-3.5" />
              <span>System Health</span>
            </GlassButton>
            {sessionData?.authenticated && (
              <GlassButton
                variant="ghost"
                size="sm"
                onClick={() => {
                  void handleSignOut();
                }}
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Sign Out</span>
              </GlassButton>
            )}
          </nav>
        </header>

        <main className="mx-auto max-w-5xl px-6 py-8">
          {activeTab === "health" ? (
            renderHealthSection()
          ) : sessionState.status === "loading" ? (
            <p className="text-center text-sm text-[#CDC2D6]">Verifying authenticated session...</p>
          ) : !sessionData?.authenticated ? (
            <div className="luminous-card mx-auto max-w-md rounded-3xl p-7">
              <div className="space-y-1.5 pb-5">
                <h2 className="text-xl font-bold text-[#F0E8FF]">
                  {authMode === "sign_in" ? "Sign in to Tessivra AI" : "Create Tessivra Account"}
                </h2>
                <p className="text-xs leading-relaxed text-[#CDC2D6]">
                  Organization-isolated access protected by Better Auth sessions and PostgreSQL RLS.
                </p>
              </div>
              <div className="space-y-4">
                {authError && (
                  <div
                    className="rounded-xl border border-[#FF5449]/40 bg-[#FF5449]/10 px-3 py-2 text-xs text-[#FFA19B]"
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
                        <label className="mb-1 block text-xs text-[#CDC2D6]" htmlFor="auth-name">
                          Full Name
                        </label>
                        <input
                          id="auth-name"
                          type="text"
                          value={fullName}
                          onChange={(e) => {
                            setFullName(e.target.value);
                          }}
                          className="obsidian-input w-full rounded-xl px-3.5 py-2 text-sm"
                          required
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs text-[#CDC2D6]" htmlFor="auth-org">
                          Organization Name
                        </label>
                        <input
                          id="auth-org"
                          type="text"
                          value={orgName}
                          onChange={(e) => {
                            setOrgName(e.target.value);
                          }}
                          className="obsidian-input w-full rounded-xl px-3.5 py-2 text-sm"
                          placeholder="Acme Retail"
                        />
                      </div>
                    </>
                  )}
                  <div>
                    <label className="mb-1 block text-xs text-[#CDC2D6]" htmlFor="auth-email">
                      Email
                    </label>
                    <input
                      id="auth-email"
                      type="email"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                      }}
                      className="obsidian-input w-full rounded-xl px-3.5 py-2 text-sm"
                      required
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-[#CDC2D6]" htmlFor="auth-pass">
                      Password
                    </label>
                    <input
                      id="auth-pass"
                      type="password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                      }}
                      className="obsidian-input w-full rounded-xl px-3.5 py-2 text-sm"
                      required
                    />
                  </div>
                  <GlassButton
                    type="submit"
                    variant="primary"
                    disabled={authBusy}
                    className="w-full"
                  >
                    {authBusy
                      ? "Authenticating..."
                      : authMode === "sign_in"
                        ? "Sign In"
                        : "Create Account"}
                  </GlassButton>
                </form>
                <button
                  type="button"
                  className="w-full text-center text-xs font-medium text-[#C2A4F4] hover:underline"
                  onClick={() => {
                    setAuthMode(authMode === "sign_in" ? "sign_up" : "sign_in");
                    setAuthError(null);
                  }}
                >
                  {authMode === "sign_in"
                    ? "Need an account? Sign up"
                    : "Already have an account? Sign in"}
                </button>
              </div>
            </div>
          ) : needsOrgSelection ? (
            <div className="luminous-card mx-auto max-w-md rounded-3xl p-7">
              <div className="space-y-1.5 pb-4">
                <h2 className="text-xl font-bold text-[#F0E8FF]">
                  Create or Select an Organization
                </h2>
                <p className="text-xs text-[#CDC2D6]">
                  Every document, integration, and claim is scoped strictly to an organization.
                </p>
              </div>
              <div className="space-y-3">
                {sessionData.memberships.map((m) => (
                  <button
                    key={m.organizationId}
                    type="button"
                    onClick={() => {
                      void handleOrgSwitch(m.organizationId);
                    }}
                    className="luminous-row flex w-full items-center justify-between rounded-xl px-4 py-3 text-sm font-semibold text-[#F0E8FF]"
                  >
                    <span>{m.name}</span>
                    <StatusBadge tone="violet">{m.role}</StatusBadge>
                  </button>
                ))}
                <form
                  onSubmit={(event) => {
                    void handleCreateOrg(event);
                  }}
                  className="space-y-2.5 border-t border-[#342E3D]/70 pt-4"
                >
                  <label className="block text-xs text-[#CDC2D6]" htmlFor="new-org-input">
                    Create New Organization
                  </label>
                  <input
                    id="new-org-input"
                    type="text"
                    value={orgName}
                    onChange={(e) => {
                      setOrgName(e.target.value);
                    }}
                    className="obsidian-input w-full rounded-xl px-3.5 py-2 text-sm"
                    placeholder="Acme Compliance"
                    required
                  />
                  <GlassButton
                    type="submit"
                    variant="primary"
                    disabled={authBusy}
                    className="w-full"
                  >
                    Create Organization
                  </GlassButton>
                </form>
              </div>
            </div>
          ) : null}
        </main>
      </div>
    );
  }

  const openFindingsCount = dashboardSummary?.metrics.findingsToReviewCount ?? 0;
  const awaitingProposalsCount = dashboardSummary?.metrics.awaitingProposalsCount ?? 0;

  return (
    <div className="tessivra-app min-h-screen">
      <div className="mx-auto flex max-w-[1520px] gap-5 px-4 py-4">
        <AppSidebar
          activeTab={activeTab}
          onSelectTab={(tab) => {
            setActiveTab(tab);
          }}
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => {
            setSidebarCollapsed((prev) => !prev);
          }}
          openFindingsCount={openFindingsCount}
          awaitingProposalsCount={awaitingProposalsCount}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <AppTopBar
            session={sessionData}
            notifications={dashboardSummary?.notifications ?? []}
            onSwitchOrg={(orgId) => {
              void handleOrgSwitch(orgId);
            }}
            onSignOut={() => {
              void handleSignOut();
            }}
            onSelectNotification={handleSelectNotification}
            onSelectSearchHit={handleSelectSearchHit}
          />

          <main className="min-w-0 flex-1 pb-10">
            {activeTab === "overview" ? (
              <DashboardOverviewPage
                summary={dashboardSummary}
                loading={dashboardLoading}
                error={dashboardError}
                canUploadDocuments={canUploadDocuments}
                onRetry={() => {
                  void refreshDashboard();
                }}
                onUploadDocument={() => {
                  setActiveTab("documents");
                }}
                onOpenImpact={openImpact}
                onOpenActivity={handleSelectActivity}
              />
            ) : activeTab === "impact" ? (
              <ImpactAnalysisPage
                permissions={sessionData.permissions}
                initialAnalysisId={impactTargetAnalysisId}
                initialFindingId={impactTargetFindingId}
                onDataChanged={() => {
                  void refreshDashboard();
                }}
                onOpenRemediation={openRemediation}
                onOpenDocument={openDocument}
                onOpenPolicyChanges={() => {
                  setActiveTab("changes");
                }}
              />
            ) : activeTab === "remediation" ? (
              <RemediationPage
                currentUserId={sessionData.user?.id ?? ""}
                permissions={sessionData.permissions}
                initialProposalId={remediationTargetProposalId}
                onDataChanged={() => {
                  void refreshDashboard();
                }}
                onViewInImpactAnalysis={(findingId) => {
                  openImpact({ findingId });
                }}
              />
            ) : activeTab === "knowledge" ? (
              <KnowledgeBasePage />
            ) : activeTab === "documents" ? (
              <DocumentsPage initialDocumentId={documentTargetId} />
            ) : activeTab === "claims" ? (
              <ClaimsReviewPage />
            ) : activeTab === "changes" ? (
              <PolicyChangesPage permissions={sessionData.permissions} />
            ) : activeTab === "org" ? (
              <OrgIntelligencePage />
            ) : activeTab === "integrations" ? (
              <IntegrationsPage canManage={canManageIntegrations} />
            ) : (
              renderHealthSection()
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
