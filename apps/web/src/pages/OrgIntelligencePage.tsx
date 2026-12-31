import { useCallback, useEffect, useState, type SyntheticEvent } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  GitBranch,
  Layers,
  Merge,
  Network,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  createOrgEntity,
  createOrgRelationship,
  fetchOrgDashboard,
  fetchOrgEntityDependencies,
  fetchOrgEntityDetail,
  listEntityResolutionCandidates,
  listGovernanceFindings,
  listOrgEntities,
  reviewEntityResolutionCandidate,
  reviewGovernanceFinding,
  reviewOrgRelationship,
  scanEntityResolutionCandidates,
  scanGovernanceFindings,
  type DependencyDirection,
  type DependencyTraversalResult,
  type GovernanceFindingItem,
  type GovernanceFindingStatus,
  type OrgDashboardSummary,
  type OrgEntityDetailRecord,
  type OrgEntityItem,
  type OrgEntityType,
  type ResolutionCandidateItem,
} from "@/lib/org-intelligence-api";

type OrgView = "dashboard" | "explorer" | "dependencies" | "governance" | "resolution";

const ENTITY_TYPE_OPTIONS: Array<{ value: OrgEntityType | ""; label: string }> = [
  { value: "", label: "All Types" },
  { value: "department", label: "Department" },
  { value: "team", label: "Team" },
  { value: "person", label: "Person" },
  { value: "role", label: "Role" },
  { value: "policy", label: "Policy" },
  { value: "process", label: "Process" },
  { value: "workflow", label: "Workflow" },
  { value: "system_application", label: "System / App" },
  { value: "document", label: "Document" },
  { value: "regulatory_authority", label: "Regulatory Authority" },
  { value: "product_service", label: "Product / Service" },
  { value: "domain_entity", label: "Domain Entity" },
  { value: "organization", label: "Organization" },
];

const RELATIONSHIP_TYPE_OPTIONS = [
  "owns",
  "owned_by",
  "has_department",
  "has_team",
  "has_member",
  "has_role",
  "contains_workflow",
  "uses_system",
  "describes_process",
  "supports_claim",
  "depends_on",
  "governs",
  "applies_to",
  "enforced_by",
  "affects_process",
  "affects_team",
  "belongs_to_document",
];

function lifecycleVariant(status: string): "success" | "destructive" | "warning" | "secondary" {
  const s = status.toLowerCase();
  if (s === "verified" || s === "confirmed" || s === "approved" || s === "resolved") {
    return "success";
  }
  if (s === "rejected" || s === "dismissed") return "destructive";
  if (s === "superseded" || s === "open" || s === "pending") return "warning";
  return "secondary";
}

function severityVariant(severity: string): "success" | "destructive" | "warning" | "secondary" {
  if (severity === "critical" || severity === "high") return "destructive";
  if (severity === "medium") return "warning";
  return "secondary";
}

function formatTypeLabel(raw: string): string {
  return raw.replace(/_/g, " ");
}

export function OrgIntelligencePage() {
  const [view, setView] = useState<OrgView>("dashboard");
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Dashboard
  const [dashboard, setDashboard] = useState<OrgDashboardSummary | null>(null);

  // Explorer
  const [entities, setEntities] = useState<OrgEntityItem[]>([]);
  const [entitiesTotal, setEntitiesTotal] = useState(0);
  const [filterType, setFilterType] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState("");
  const [newEntityName, setNewEntityName] = useState("");
  const [newEntityType, setNewEntityType] = useState<OrgEntityType>("team");
  const [newEntityDesc, setNewEntityDesc] = useState("");
  const [newEntityAliases, setNewEntityAliases] = useState("");

  // Detail
  const [entityDetail, setEntityDetail] = useState<OrgEntityDetailRecord | null>(null);
  const [reviewComment, setReviewComment] = useState("");
  const [relType, setRelType] = useState("depends_on");
  const [relTargetId, setRelTargetId] = useState("");
  const [relQuote, setRelQuote] = useState("");

  // Dependencies
  const [depRootId, setDepRootId] = useState("");
  const [depDirection, setDepDirection] = useState<DependencyDirection>("downstream");
  const [depMaxDepth, setDepMaxDepth] = useState(3);
  const [depIncludeUnverified, setDepIncludeUnverified] = useState(true);
  const [depAsOfDate, setDepAsOfDate] = useState("");
  const [depResult, setDepResult] = useState<DependencyTraversalResult | null>(null);

  // Governance
  const [findings, setFindings] = useState<GovernanceFindingItem[]>([]);
  const [govStatusFilter, setGovStatusFilter] = useState<GovernanceFindingStatus | "">("");

  // Resolution
  const [candidates, setCandidates] = useState<ResolutionCandidateItem[]>([]);
  const [resComment, setResComment] = useState("");

  const loadDashboard = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await fetchOrgDashboard(signal);
      if (!signal?.aborted) setDashboard(data);
    } catch (err: unknown) {
      if (!signal?.aborted) {
        setError(err instanceof Error ? err.message : "Failed to load dashboard");
      }
    }
  }, []);

  const loadEntities = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await listOrgEntities(
          {
            ...(filterType ? { entityType: filterType } : {}),
            ...(searchQuery.trim() ? { q: searchQuery.trim() } : {}),
            limit: 100,
          },
          signal,
        );
        if (!signal?.aborted) {
          setEntities(res.items);
          setEntitiesTotal(res.total);
        }
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : "Failed to load entities");
        }
      }
    },
    [filterType, searchQuery],
  );

  const loadEntityDetail = useCallback(async (id: string, signal?: AbortSignal) => {
    try {
      const detail = await fetchOrgEntityDetail(id, signal);
      if (!signal?.aborted) setEntityDetail(detail);
    } catch (err: unknown) {
      if (!signal?.aborted) {
        setError(err instanceof Error ? err.message : "Failed to load entity detail");
      }
    }
  }, []);

  const loadGovernance = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await listGovernanceFindings(
          govStatusFilter ? { status: govStatusFilter } : undefined,
          signal,
        );
        if (!signal?.aborted) setFindings(res.items);
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : "Failed to load governance findings");
        }
      }
    },
    [govStatusFilter],
  );

  const loadCandidates = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await listEntityResolutionCandidates(undefined, signal);
      if (!signal?.aborted) setCandidates(res.items);
    } catch (err: unknown) {
      if (!signal?.aborted) {
        setError(err instanceof Error ? err.message : "Failed to load resolution candidates");
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    if (view === "dashboard") {
      void loadDashboard(controller.signal);
    } else if (view === "explorer") {
      void loadEntities(controller.signal);
    } else if (view === "dependencies") {
      void loadEntities(controller.signal);
    } else if (view === "governance") {
      void loadGovernance(controller.signal);
    } else {
      void loadCandidates(controller.signal);
    }
    return () => {
      controller.abort();
    };
  }, [view, loadDashboard, loadEntities, loadGovernance, loadCandidates]);

  useEffect(() => {
    if (!selectedEntityId) {
      setEntityDetail(null);
      return;
    }
    const controller = new AbortController();
    void loadEntityDetail(selectedEntityId, controller.signal);
    return () => {
      controller.abort();
    };
  }, [selectedEntityId, loadEntityDetail]);

  const handleCreateEntity = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!newEntityName.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const aliases = newEntityAliases
        .split(",")
        .map((a) => a.trim())
        .filter(Boolean);
      await createOrgEntity({
        entityType: newEntityType,
        canonicalName: newEntityName.trim(),
        description: newEntityDesc.trim() || null,
        aliases,
      });
      setNewEntityName("");
      setNewEntityDesc("");
      setNewEntityAliases("");
      setNotice("Organizational entity created as CANDIDATE.");
      await loadEntities();
      await loadDashboard();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to create entity");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRelationship = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedEntityId || !relTargetId) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await createOrgRelationship({
        relationType: relType,
        sourceEntityId: selectedEntityId,
        targetEntityId: relTargetId,
        verbatimQuote: relQuote.trim() || null,
      });
      setRelQuote("");
      setNotice("Relationship added (pending review unless verified).");
      await loadEntityDetail(selectedEntityId);
      await loadDashboard();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to create relationship");
    } finally {
      setBusy(false);
    }
  };

  const handleReviewRelationship = async (
    relationshipId: string,
    action: "approve" | "reject" | "supersede",
  ) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await reviewOrgRelationship(relationshipId, {
        action,
        comment: reviewComment.trim() || null,
      });
      setReviewComment("");
      setNotice(`Relationship ${action} recorded in append-only audit log.`);
      if (selectedEntityId) await loadEntityDetail(selectedEntityId);
      await loadDashboard();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to review relationship");
    } finally {
      setBusy(false);
    }
  };

  const handleDiscoverDependencies = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!depRootId) return;
    setBusy(true);
    setError(null);
    try {
      const isoDate = depAsOfDate
        ? new Date(`${depAsOfDate}T23:59:59.999Z`).toISOString()
        : undefined;
      const result = await fetchOrgEntityDependencies(depRootId, {
        direction: depDirection,
        maxDepth: depMaxDepth,
        includeUnverified: depIncludeUnverified,
        ...(isoDate ? { asOfDate: isoDate } : {}),
      });
      setDepResult(result);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Dependency discovery failed");
    } finally {
      setBusy(false);
    }
  };

  const handleGovernanceScan = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await scanGovernanceFindings();
      setNotice(
        `Governance scan complete: ${String(res.detected)} detected, ${String(res.inserted)} newly recorded.`,
      );
      await loadGovernance();
      await loadDashboard();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Governance scan failed");
    } finally {
      setBusy(false);
    }
  };

  const handleGovernanceReview = async (findingId: string, status: GovernanceFindingStatus) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await reviewGovernanceFinding(findingId, { status });
      setNotice(`Governance finding marked ${status}.`);
      await loadGovernance();
      await loadDashboard();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to update governance finding");
    } finally {
      setBusy(false);
    }
  };

  const handleResolutionScan = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await scanEntityResolutionCandidates();
      setNotice(
        `Resolution scan complete: ${String(res.detected)} candidate pairs detected (${String(res.inserted)} new).`,
      );
      await loadCandidates();
      await loadDashboard();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Resolution scan failed");
    } finally {
      setBusy(false);
    }
  };

  const handleResolutionReview = async (candidateId: string, decision: "approved" | "rejected") => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await reviewEntityResolutionCandidate(candidateId, {
        decision,
        comment: resComment.trim() || null,
      });
      setResComment("");
      setNotice(
        decision === "approved"
          ? "Merge approved non-destructively (alias link preserved)."
          : "Duplicate candidate rejected.",
      );
      await loadCandidates();
      await loadDashboard();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to review candidate");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold">Organizational Intelligence &amp; Dependencies</h2>
          <p className="text-sm text-muted-foreground">
            Evidence-grounded entities, typed relationships, governance checks, and bounded BFS
            dependency discovery.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant={view === "dashboard" ? "default" : "outline"}
            onClick={() => {
              setSelectedEntityId(null);
              setView("dashboard");
            }}
          >
            <Layers className="h-4 w-4" />
            Dashboard
          </Button>
          <Button
            variant={view === "explorer" ? "default" : "outline"}
            onClick={() => {
              setView("explorer");
            }}
          >
            <Building2 className="h-4 w-4" />
            Explorer
          </Button>
          <Button
            variant={view === "dependencies" ? "default" : "outline"}
            onClick={() => {
              setSelectedEntityId(null);
              setView("dependencies");
            }}
          >
            <Network className="h-4 w-4" />
            Dependencies
          </Button>
          <Button
            variant={view === "governance" ? "default" : "outline"}
            onClick={() => {
              setSelectedEntityId(null);
              setView("governance");
            }}
          >
            <ShieldAlert className="h-4 w-4" />
            Governance
          </Button>
          <Button
            variant={view === "resolution" ? "default" : "outline"}
            onClick={() => {
              setSelectedEntityId(null);
              setView("resolution");
            }}
          >
            <Merge className="h-4 w-4" />
            Resolution
          </Button>
        </div>
      </div>

      {error && (
        <div
          className="flex items-center gap-2 rounded border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          role="alert"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="flex items-center gap-2 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {view === "dashboard" && (
        <div className="space-y-4">
          {!dashboard ? (
            <p className="text-sm text-muted-foreground">Loading organizational metrics...</p>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Card>
                  <CardHeader className="pb-2">
                    <CardDescription>Total Entities</CardDescription>
                    <CardTitle className="text-2xl">{dashboard.totalEntities}</CardTitle>
                  </CardHeader>
                  <CardContent className="text-xs text-muted-foreground">
                    {dashboard.departmentsCount} depts · {dashboard.teamsCount} teams ·{" "}
                    {dashboard.policiesCount} policies
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="pb-2">
                    <CardDescription>Verified Relationships</CardDescription>
                    <CardTitle className="text-2xl">{dashboard.verifiedRelationships}</CardTitle>
                  </CardHeader>
                  <CardContent className="text-xs text-muted-foreground">
                    {dashboard.unverifiedRelationships} pending · {dashboard.rejectedRelationships}{" "}
                    rejected
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="pb-2">
                    <CardDescription>Open Governance Gaps</CardDescription>
                    <CardTitle className="text-2xl">{dashboard.openGovernanceGaps}</CardTitle>
                  </CardHeader>
                  <CardContent className="text-xs text-muted-foreground">
                    {dashboard.processesCount} processes · {dashboard.workflowsCount} workflows ·{" "}
                    {dashboard.systemsCount} systems
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="pb-2">
                    <CardDescription>Pending Resolutions</CardDescription>
                    <CardTitle className="text-2xl">{dashboard.pendingEntityResolutions}</CardTitle>
                  </CardHeader>
                  <CardContent className="text-xs text-muted-foreground">
                    Duplicate merge candidates awaiting review
                  </CardContent>
                </Card>
              </div>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Recent Policy Change Analyses</CardTitle>
                  <CardDescription>
                    Latest analysis generations connected to the organizational knowledge graph.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {dashboard.recentChanges.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      No change analyses recorded yet.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {dashboard.recentChanges.map((item) => (
                        <div
                          key={item.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded border border-border px-3 py-2 text-xs"
                        >
                          <div className="flex items-center gap-2">
                            <GitBranch className="h-3.5 w-3.5 text-muted-foreground" />
                            <span className="font-medium">
                              Generation #{item.analysisGeneration}
                            </span>
                            <Badge variant={lifecycleVariant(item.executionStatus)}>
                              {item.executionStatus}
                            </Badge>
                          </div>
                          <div className="text-muted-foreground">
                            {item.findingsCount ?? 0} findings · {item.contradictionsCount ?? 0}{" "}
                            contradictions
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </div>
      )}

      {view === "explorer" && !selectedEntityId && (
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Add Organizational Entity</CardTitle>
              <CardDescription>
                New manual entities start in CANDIDATE state until verified by human review.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={(e) => {
                  void handleCreateEntity(e);
                }}
                className="grid gap-3 md:grid-cols-4"
              >
                <select
                  value={newEntityType}
                  onChange={(e) => {
                    setNewEntityType(e.target.value as OrgEntityType);
                  }}
                  className="rounded-md border border-border bg-background px-3 py-1.5 text-sm"
                >
                  {ENTITY_TYPE_OPTIONS.filter((o) => o.value !== "").map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  placeholder="Canonical name (e.g., Support Team)"
                  value={newEntityName}
                  onChange={(e) => {
                    setNewEntityName(e.target.value);
                  }}
                  className="rounded-md border border-border bg-background px-3 py-1.5 text-sm"
                  required
                />
                <input
                  type="text"
                  placeholder="Aliases (comma-separated)"
                  value={newEntityAliases}
                  onChange={(e) => {
                    setNewEntityAliases(e.target.value);
                  }}
                  className="rounded-md border border-border bg-background px-3 py-1.5 text-sm"
                />
                <Button type="submit" disabled={busy}>
                  <Plus className="h-4 w-4" />
                  Create Entity
                </Button>
                <input
                  type="text"
                  placeholder="Optional description"
                  value={newEntityDesc}
                  onChange={(e) => {
                    setNewEntityDesc(e.target.value);
                  }}
                  className="rounded-md border border-border bg-background px-3 py-1.5 text-sm md:col-span-4"
                />
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">
                    Organization Explorer ({entitiesTotal})
                  </CardTitle>
                  <CardDescription>
                    Click any entity to inspect evidence and audit history.
                  </CardDescription>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={filterType}
                    onChange={(e) => {
                      setFilterType(e.target.value);
                    }}
                    className="rounded-md border border-border bg-background px-2 py-1 text-xs"
                  >
                    {ENTITY_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.value || "all"} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-muted-foreground" />
                    <input
                      type="text"
                      placeholder="Filter name..."
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                      }}
                      className="rounded-md border border-border bg-background py-1 pl-7 pr-2 text-xs"
                    />
                  </div>
                  <Button
                    variant="outline"
                    onClick={() => {
                      void loadEntities();
                    }}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {entities.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No organizational entities found matching this filter.
                </p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {entities.map((entity) => (
                    <button
                      key={entity.id}
                      type="button"
                      onClick={() => {
                        setSelectedEntityId(entity.id);
                      }}
                      className="flex items-start justify-between rounded-md border border-border p-3 text-left transition hover:bg-muted/40"
                    >
                      <div className="space-y-1">
                        <div className="font-medium text-sm">{entity.canonicalName}</div>
                        <div className="text-xs text-muted-foreground">
                          {formatTypeLabel(entity.entityType)}
                          {entity.description ? ` · ${entity.description.slice(0, 80)}` : ""}
                        </div>
                      </div>
                      <Badge variant={lifecycleVariant(entity.verificationStatus)}>
                        {entity.lifecycleLabel ?? entity.verificationStatus.toUpperCase()}
                      </Badge>
                    </button>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {view === "explorer" && selectedEntityId && (
        <div className="space-y-4">
          <Button
            variant="outline"
            onClick={() => {
              setSelectedEntityId(null);
            }}
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Explorer
          </Button>
          {!entityDetail ? (
            <p className="text-sm text-muted-foreground">Loading entity details...</p>
          ) : (
            <>
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle>{entityDetail.entity.canonicalName}</CardTitle>
                      <CardDescription>
                        {formatTypeLabel(entityDetail.entity.entityType)}
                        {entityDetail.entity.description
                          ? ` — ${entityDetail.entity.description}`
                          : ""}
                      </CardDescription>
                    </div>
                    <Badge variant={lifecycleVariant(entityDetail.entity.verificationStatus)}>
                      {entityDetail.entity.lifecycleLabel ??
                        entityDetail.entity.verificationStatus.toUpperCase()}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  <div>
                    <span className="font-medium">Aliases: </span>
                    {entityDetail.aliases.length === 0
                      ? "None recorded"
                      : entityDetail.aliases.map((a) => a.alias).join(", ")}
                  </div>
                  <div>
                    <span className="font-medium">Owners: </span>
                    {entityDetail.owners.length === 0
                      ? "Not established from available evidence"
                      : entityDetail.owners.map((o) => o.canonicalName).join(", ")}
                  </div>
                  <div>
                    <span className="font-medium">Direct Dependencies: </span>
                    {entityDetail.dependencies.directCount} direct /{" "}
                    {entityDetail.dependencies.downstreamCount} total downstream
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Add Typed Relationship</CardTitle>
                </CardHeader>
                <CardContent>
                  <form
                    onSubmit={(e) => {
                      void handleCreateRelationship(e);
                    }}
                    className="grid gap-2 md:grid-cols-4"
                  >
                    <select
                      value={relType}
                      onChange={(e) => {
                        setRelType(e.target.value);
                      }}
                      className="rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                    >
                      {RELATIONSHIP_TYPE_OPTIONS.map((rt) => (
                        <option key={rt} value={rt}>
                          {formatTypeLabel(rt)}
                        </option>
                      ))}
                    </select>
                    <select
                      value={relTargetId}
                      onChange={(e) => {
                        setRelTargetId(e.target.value);
                      }}
                      className="rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                      required
                    >
                      <option value="">Select target entity...</option>
                      {entities
                        .filter((e) => e.id !== selectedEntityId)
                        .map((e) => (
                          <option key={e.id} value={e.id}>
                            {e.canonicalName} ({formatTypeLabel(e.entityType)})
                          </option>
                        ))}
                    </select>
                    <input
                      type="text"
                      placeholder="Supporting quote (optional)"
                      value={relQuote}
                      onChange={(e) => {
                        setRelQuote(e.target.value);
                      }}
                      className="rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                    />
                    <Button type="submit" disabled={busy}>
                      Link Entity
                    </Button>
                  </form>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">
                    Relationships &amp; Append-Only Audit ({entityDetail.relationships.length})
                  </CardTitle>
                  <CardDescription>
                    Human review records every status transition permanently.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <input
                    type="text"
                    placeholder="Optional review comment for approve / reject / supersede..."
                    value={reviewComment}
                    onChange={(e) => {
                      setReviewComment(e.target.value);
                    }}
                    className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-xs"
                  />
                  {entityDetail.relationships.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No relationships linked yet.</p>
                  ) : (
                    entityDetail.relationships.map(
                      ({ relationship, sourceEntity, targetEntity, reviewEvents }) => (
                        <div
                          key={relationship.id}
                          className="space-y-2 rounded border border-border p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium">
                                {sourceEntity?.canonicalName ?? "Unknown"}
                              </span>
                              <Badge variant="secondary">
                                {formatTypeLabel(relationship.relationType)}
                              </Badge>
                              <span className="font-medium">
                                {targetEntity?.canonicalName ?? "Unknown"}
                              </span>
                              <Badge variant={lifecycleVariant(relationship.status)}>
                                {relationship.lifecycleLabel ?? relationship.status.toUpperCase()}
                              </Badge>
                            </div>
                            <div className="flex gap-1">
                              <Button
                                variant="outline"
                                disabled={busy}
                                onClick={() => {
                                  void handleReviewRelationship(relationship.id, "approve");
                                }}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                                Approve
                              </Button>
                              <Button
                                variant="outline"
                                disabled={busy}
                                onClick={() => {
                                  void handleReviewRelationship(relationship.id, "reject");
                                }}
                              >
                                <XCircle className="h-3.5 w-3.5 text-destructive" />
                                Reject
                              </Button>
                              <Button
                                variant="outline"
                                disabled={busy}
                                onClick={() => {
                                  void handleReviewRelationship(relationship.id, "supersede");
                                }}
                              >
                                Supersede
                              </Button>
                            </div>
                          </div>
                          {relationship.verbatimQuote && (
                            <blockquote className="border-l-2 border-primary/40 pl-2 italic text-muted-foreground">
                              &ldquo;{relationship.verbatimQuote}&rdquo;
                            </blockquote>
                          )}
                          {reviewEvents.length > 0 && (
                            <div className="space-y-1 border-t border-border pt-2 text-[11px] text-muted-foreground">
                              <div className="font-medium text-foreground">Audit Trail:</div>
                              {reviewEvents.map((ev) => (
                                <div key={ev.id}>
                                  {ev.action.toUpperCase()}: {ev.previousStatus} → {ev.newStatus}
                                  {ev.comment ? ` — "${ev.comment}"` : ""}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ),
                    )
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </div>
      )}

      {view === "dependencies" && (
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Dependency Explorer (Bounded BFS)</CardTitle>
              <CardDescription>
                Trace multi-hop dependencies with cycle detection, confidence propagation, and
                optional temporal as-of filtering.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={(e) => {
                  void handleDiscoverDependencies(e);
                }}
                className="grid gap-3 md:grid-cols-5"
              >
                <select
                  value={depRootId}
                  onChange={(e) => {
                    setDepRootId(e.target.value);
                  }}
                  className="rounded-md border border-border bg-background px-2 py-1.5 text-sm md:col-span-2"
                  required
                >
                  <option value="">Select root entity...</option>
                  {entities.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.canonicalName} ({formatTypeLabel(e.entityType)})
                    </option>
                  ))}
                </select>
                <select
                  value={depDirection}
                  onChange={(e) => {
                    setDepDirection(e.target.value as DependencyDirection);
                  }}
                  className="rounded-md border border-border bg-background px-2 py-1.5 text-sm"
                >
                  <option value="downstream">Downstream</option>
                  <option value="upstream">Upstream</option>
                  <option value="both">Both</option>
                </select>
                <input
                  type="number"
                  min={1}
                  max={6}
                  value={depMaxDepth}
                  onChange={(e) => {
                    setDepMaxDepth(Number(e.target.value));
                  }}
                  className="rounded-md border border-border bg-background px-2 py-1.5 text-sm"
                  aria-label="Max Depth"
                />
                <Button type="submit" disabled={busy}>
                  <Network className="h-4 w-4" />
                  Trace
                </Button>
                <div className="flex flex-wrap items-center gap-4 md:col-span-5 text-xs">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={depIncludeUnverified}
                      onChange={(e) => {
                        setDepIncludeUnverified(e.target.checked);
                      }}
                    />
                    Include unverified candidate relationships
                  </label>
                  <label className="flex items-center gap-1.5">
                    <span>As-of date:</span>
                    <input
                      type="date"
                      value={depAsOfDate}
                      onChange={(e) => {
                        setDepAsOfDate(e.target.value);
                      }}
                      className="rounded border border-border bg-background px-2 py-0.5 text-xs"
                    />
                  </label>
                </div>
              </form>
            </CardContent>
          </Card>

          {depResult && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Paths from {depResult.rootEntityName} ({depResult.paths.length})
                </CardTitle>
                <CardDescription>
                  {depResult.directCount} direct · {depResult.downstreamCount} total reachable
                  {depResult.truncated ? " (truncated at max path limit)" : ""}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {depResult.paths.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No dependency paths found matching these filters.
                  </p>
                ) : (
                  depResult.paths.map((p, idx) => (
                    <div
                      key={`${p.targetEntityId}-${String(idx)}`}
                      className="space-y-1.5 rounded border border-border p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-medium">
                          {p.targetEntityName}{" "}
                          <span className="text-muted-foreground">
                            ({formatTypeLabel(p.targetEntityType)}, depth {p.depth})
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Badge variant={p.allVerified ? "success" : "warning"}>
                            {p.allVerified ? "ALL VERIFIED" : "HAS UNVERIFIED"}
                          </Badge>
                          <Badge variant="secondary">
                            conf {(p.propagatedConfidence * 100).toFixed(0)}%
                          </Badge>
                        </div>
                      </div>
                      <p className="text-muted-foreground">{p.explanation}</p>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {view === "governance" && (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">Governance Review ({findings.length})</CardTitle>
                <CardDescription>
                  Missing ownership, conflicting owners, undocumented workflows, and unverified
                  links.
                </CardDescription>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={govStatusFilter}
                  onChange={(e) => {
                    setGovStatusFilter(e.target.value as GovernanceFindingStatus | "");
                  }}
                  className="rounded-md border border-border bg-background px-2 py-1 text-xs"
                >
                  <option value="">All Statuses</option>
                  <option value="proposed">Proposed</option>
                  <option value="acknowledged">Acknowledged</option>
                  <option value="resolved">Resolved</option>
                  <option value="dismissed">Dismissed</option>
                </select>
                <Button
                  disabled={busy}
                  onClick={() => {
                    void handleGovernanceScan();
                  }}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
                  Run Governance Scan
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            {findings.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No governance findings recorded. Run a scan to inspect the current graph.
              </p>
            ) : (
              findings.map((f) => (
                <div key={f.id} className="space-y-2 rounded border border-border p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">{formatTypeLabel(f.findingType)}</span>
                      <Badge variant={severityVariant(f.severity)}>{f.severity}</Badge>
                      <Badge variant={lifecycleVariant(f.reviewStatus)}>{f.reviewStatus}</Badge>
                    </div>
                    <div className="flex gap-1">
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          void handleGovernanceReview(f.id, "acknowledged");
                        }}
                      >
                        Acknowledge
                      </Button>
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          void handleGovernanceReview(f.id, "resolved");
                        }}
                      >
                        Resolve
                      </Button>
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          void handleGovernanceReview(f.id, "dismissed");
                        }}
                      >
                        Dismiss
                      </Button>
                    </div>
                  </div>
                  <p className="text-muted-foreground">{f.explanation}</p>
                  <p className="text-[11px] text-muted-foreground">
                    Suggested: {f.suggestedRemediation}
                  </p>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      )}

      {view === "resolution" && (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">
                  Entity Resolution Queue ({candidates.length})
                </CardTitle>
                <CardDescription>
                  No automatic silent merges. Approved candidates create non-destructive alias
                  links.
                </CardDescription>
              </div>
              <Button
                disabled={busy}
                onClick={() => {
                  void handleResolutionScan();
                }}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
                Scan for Duplicates
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <input
              type="text"
              placeholder="Optional comment for approve / reject decision..."
              value={resComment}
              onChange={(e) => {
                setResComment(e.target.value);
              }}
              className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-xs"
            />
            {candidates.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No duplicate entity candidates found. Run a scan to check aliases and names.
              </p>
            ) : (
              candidates.map(({ candidate, canonicalEntity, duplicateEntity }) => (
                <div
                  key={candidate.id}
                  className="space-y-2 rounded border border-border p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">
                        {canonicalEntity?.canonicalName ?? candidate.canonicalEntityId}
                      </span>
                      <span className="text-muted-foreground">↔</span>
                      <span className="font-medium">
                        {duplicateEntity?.canonicalName ?? candidate.duplicateEntityId}
                      </span>
                      <Badge variant="secondary">
                        {(candidate.confidence * 100).toFixed(0)}% match
                      </Badge>
                      <Badge variant={lifecycleVariant(candidate.status)}>{candidate.status}</Badge>
                    </div>
                    {candidate.status === "candidate" && (
                      <div className="flex gap-1">
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => {
                            void handleResolutionReview(candidate.id, "approved");
                          }}
                        >
                          Approve Merge
                        </Button>
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => {
                            void handleResolutionReview(candidate.id, "rejected");
                          }}
                        >
                          Reject
                        </Button>
                      </div>
                    )}
                  </div>
                  <p className="text-muted-foreground">Reason: {candidate.matchReason}</p>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
