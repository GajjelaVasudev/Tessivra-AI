import {
  groupImpactFindingsByDocument,
  partitionContradictionsForAnalysis,
  summarizeImpactFindings,
  type EnrichedContradictionItem,
  type GroupedImpactFindingItem,
} from "@/lib/impact-grouping";
import { RemediationProposalsPanel } from "@/components/RemediationProposalsPanel";
import { requestRemediationProposal } from "@/lib/remediation-api";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  GitCompare,
  History,
  Quote,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  comparePolicyVersions,
  decideImpactFinding,
  decideKnowledgeRelationship,
  getChangeAnalysisById,
  listChangeAnalyses,
  listDocuments,
  listKnowledgeRelationships,
  type ChangeAnalysisItem,
  type DocumentItem,
  type DocumentSourceProvenanceItem,
  type EvidenceSnapshotItem,
  type ImpactFindingItem,
  type KnowledgeRelationshipItem,
} from "@/lib/api";

const POLL_INTERVAL_MS = 2000;
const MAX_POLL_DURATION_MS = 120_000;

function analysisStatusVariant(status: string) {
  if (status === "succeeded") return "success" as const;
  if (status === "queued" || status === "processing") return "warning" as const;
  if (status === "failed") return "destructive" as const;
  return "secondary" as const;
}

function impactClassificationVariant(classification: string) {
  if (classification === "confirmed_outdated") return "destructive" as const;
  if (classification === "potentially_affected") return "warning" as const;
  return "success" as const;
}

function formatClassificationLabel(classification: string): string {
  if (classification === "confirmed_outdated") return "Confirmed Outdated";
  if (classification === "potentially_affected") return "Potentially Affected";
  if (classification === "related_unaffected") return "Related (Unaffected)";
  return classification;
}

function severityVariant(severity: string) {
  if (severity === "critical" || severity === "high") return "destructive" as const;
  if (severity === "medium") return "warning" as const;
  return "secondary" as const;
}

function relationshipVariant(relType: string) {
  if (relType === "direct") return "default" as const;
  if (relType === "indirect") return "secondary" as const;
  return "warning" as const;
}

function formatRelationshipLabel(relType: string): string {
  if (relType === "direct") return "Direct Impact";
  if (relType === "indirect") return "Indirect Impact";
  if (relType === "uncertain") return "Uncertain Link";
  return relType;
}

function reviewVariant(status: string) {
  if (status === "approved") return "success" as const;
  if (status === "rejected") return "destructive" as const;
  return "warning" as const;
}

function formatEvidenceLocation(ev: EvidenceSnapshotItem): string {
  const prefix = ev.sectionHeading ? `${ev.sectionHeading} · ` : "";
  if (ev.anchor.kind === "pdf_bbox") {
    const span =
      ev.anchor.charspan && ev.anchor.charspan[1] > ev.anchor.charspan[0]
        ? ` · chars ${String(ev.anchor.charspan[0])}–${String(ev.anchor.charspan[1])}`
        : "";
    return `${prefix}Page ${String(ev.anchor.pageNo)}${span}`;
  }
  const path = ev.anchor.sectionPath.join(" > ");
  return path ? `${prefix}${path}` : `${prefix}${ev.anchor.itemType}`;
}

function isSafeHttpUrl(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function formatSourceKindLabel(source?: DocumentSourceProvenanceItem): string {
  if (!source || source.sourceKind === "upload") return "Manual Upload";
  if (source.sourceKind === "github") {
    return source.externalResourceType ? `GitHub · ${source.externalResourceType}` : "GitHub";
  }
  return source.externalResourceType
    ? `Google Drive · ${source.externalResourceType}`
    : "Google Drive";
}

function SourceProvenanceBadges({
  source,
  labelPrefix,
}: {
  source?: DocumentSourceProvenanceItem;
  labelPrefix?: string;
}) {
  if (!source) return null;
  const kindLabel = formatSourceKindLabel(source);
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-[11px]">
      {labelPrefix && <span className="text-muted-foreground">{labelPrefix}:</span>}
      <Badge variant="secondary">{kindLabel}</Badge>
      {source.statusClassification === "proposed_change" && (
        <Badge variant="warning">Unmerged PR Proposal</Badge>
      )}
      {source.commitSha && (
        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          {source.commitSha.slice(0, 7)}
        </span>
      )}
      {isSafeHttpUrl(source.canonicalUri) && (
        <a
          href={source.canonicalUri}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline-offset-2 hover:underline"
        >
          View source
        </a>
      )}
    </span>
  );
}

function EvidenceQuoteList({ label, items }: { label: string; items: EvidenceSnapshotItem[] }) {
  if (items.length === 0) {
    return (
      <div className="rounded-md border border-border bg-muted/20 p-2.5 text-xs text-muted-foreground">
        <p className="font-semibold">{label}</p>
        <p className="mt-1">None (not present in this version).</p>
      </div>
    );
  }

  return (
    <div className="space-y-1.5 rounded-md border border-border bg-muted/20 p-2.5 text-xs">
      <p className="font-semibold text-foreground">{label}</p>
      {items.map((ev, idx) => (
        <div key={`${ev.sectionId}-${String(idx)}`} className="space-y-1">
          <span className="inline-block rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-secondary-foreground">
            {formatEvidenceLocation(ev)}
          </span>
          <blockquote className="border-l-2 border-primary/40 pl-2 italic text-foreground">
            &ldquo;{ev.verbatimQuote}&rdquo;
          </blockquote>
        </div>
      ))}
    </div>
  );
}

export function PolicyChangesPage({
  permissions,
}: {
  permissions?: Record<string, string[]>;
} = {}) {
  const canRunSkill = Boolean(permissions?.skill?.includes("run"));
  const proposalPermissions = {
    canApprove: Boolean(permissions?.proposal?.includes("approve")),
    canReject: Boolean(permissions?.proposal?.includes("reject")),
    canApply: Boolean(permissions?.proposal?.includes("apply")),
    canExecute: Boolean(permissions?.execution?.includes("run")),
  };
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [analyses, setAnalyses] = useState<ChangeAnalysisItem[]>([]);
  const [contradictions, setContradictions] = useState<KnowledgeRelationshipItem[]>([]);
  const [selectedAnalysis, setSelectedAnalysis] = useState<ChangeAnalysisItem | null>(null);
  const [previousDocId, setPreviousDocId] = useState<string>("");
  const [newDocId, setNewDocId] = useState<string>("");
  const [classificationFilter, setClassificationFilter] = useState<string>("all");
  const [relationshipFilter, setRelationshipFilter] = useState<string>("all");
  const [severityFilter, setSeverityFilter] = useState<string>("all");
  const [documentFilter, setDocumentFilter] = useState<string>("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [reviewFilter, setReviewFilter] = useState<string>("all");
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<Record<string, boolean>>({});
  const [showUnaffectedGroups, setShowUnaffectedGroups] = useState<boolean>(false);
  const [showHistoricalContradictions, setShowHistoricalContradictions] = useState<boolean>(false);
  const [proposalRefreshKey, setProposalRefreshKey] = useState<number>(0);
  const [proposingFindingId, setProposingFindingId] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [comparing, setComparing] = useState<boolean>(false);
  const [actingFindingId, setActingFindingId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadAll = useCallback(async (signal?: AbortSignal, silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [docs, list, contraList] = await Promise.all([
        listDocuments(signal),
        listChangeAnalyses(signal),
        listKnowledgeRelationships({ relationType: "contradicts_claim" }, signal).catch(() => []),
      ]);
      if (signal?.aborted) return;
      setDocuments(docs);
      setAnalyses(list);
      setContradictions(contraList);

      setSelectedAnalysis((prev) => {
        if (prev) {
          return list.find((a) => a.id === prev.id) ?? list[0] ?? null;
        }
        return list[0] ?? null;
      });
      setErrorMessage(null);
    } catch (err: unknown) {
      if (!signal?.aborted) {
        setErrorMessage(err instanceof Error ? err.message : "Unable to load policy changes");
      }
    } finally {
      if (!signal?.aborted && !silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadAll]);

  const hasActiveAnalysis = useMemo(
    () =>
      analyses.some((a) => a.executionStatus === "queued" || a.executionStatus === "processing") ||
      selectedAnalysis?.executionStatus === "queued" ||
      selectedAnalysis?.executionStatus === "processing",
    [analyses, selectedAnalysis],
  );

  const selectedAnalysisId = selectedAnalysis?.id ?? null;

  useEffect(() => {
    if (!hasActiveAnalysis) {
      return;
    }
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      if (Date.now() - startedAt > MAX_POLL_DURATION_MS) {
        window.clearInterval(timer);
        controller.abort();
        setErrorMessage(
          "Policy change analysis timed out waiting for completion. The background job may have failed or been delayed; please retry.",
        );
        return;
      }
      void loadAll(controller.signal, true);
      if (selectedAnalysisId) {
        void getChangeAnalysisById(selectedAnalysisId, controller.signal)
          .then((fresh) => {
            if (!controller.signal.aborted) {
              setSelectedAnalysis(fresh);
            }
          })
          .catch(() => undefined);
      }
    }, POLL_INTERVAL_MS);

    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [hasActiveAnalysis, loadAll, selectedAnalysisId]);

  const comparableDocs = useMemo(
    () => documents.filter((d) => Boolean(d.activeExtractionRunId)),
    [documents],
  );

  const handleCompare = async () => {
    if (!previousDocId || !newDocId) return;
    setErrorMessage(null);
    setStatusMessage(null);
    setComparing(true);
    try {
      const res = await comparePolicyVersions({
        previousDocumentId: previousDocId,
        newDocumentId: newDocId,
        force: true,
      });
      setSelectedAnalysis(res.analysis);
      setAnalyses((prev) => [res.analysis, ...prev.filter((a) => a.id !== res.analysis.id)]);
      setStatusMessage(
        res.skipped
          ? "Loaded existing completed policy change analysis."
          : "Queued policy change detection and organizational impact analysis.",
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to compare document versions");
    } finally {
      setComparing(false);
    }
  };

  const handleReviewDecision = async (
    finding: ImpactFindingItem,
    decision: "approved" | "rejected",
  ) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setActingFindingId(finding.id);
    try {
      const note = decisionNotes[finding.id]?.trim();
      const idempotencyKey =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${finding.id}-${decision}-${String(Date.now())}`;
      const updated = await decideImpactFinding(finding.id, decision, {
        idempotencyKey,
        ...(finding.version !== undefined ? { expectedVersion: finding.version } : {}),
        ...(note ? { note } : {}),
      });
      setSelectedAnalysis((prev) =>
        prev
          ? {
              ...prev,
              findings: prev.findings.map((f) => (f.id === finding.id ? updated : f)),
            }
          : null,
      );
      setStatusMessage(
        `Impact finding marked as ${updated.reviewStatus} by ${updated.reviewedBy ?? "authenticated reviewer"}.`,
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to record impact decision");
    } finally {
      setActingFindingId(null);
    }
  };

  const findingDocuments = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of selectedAnalysis?.findings ?? []) {
      map.set(f.affectedDocumentId, f.affectedDocumentFilename);
    }
    return [...map.entries()].map(([id, filename]) => ({ id, filename }));
  }, [selectedAnalysis]);

  const findingCategories = useMemo(() => {
    const cats = new Set<string>();
    for (const f of selectedAnalysis?.findings ?? []) {
      if (f.impactCategory) cats.add(f.impactCategory);
    }
    return [...cats];
  }, [selectedAnalysis]);

  const filteredFindings = useMemo(() => {
    const items: ImpactFindingItem[] = selectedAnalysis?.findings ?? [];
    return items.filter((f) => {
      if (classificationFilter !== "all" && f.impactClassification !== classificationFilter) {
        return false;
      }
      if (relationshipFilter !== "all" && (f.relationshipType ?? "direct") !== relationshipFilter) {
        return false;
      }
      if (severityFilter !== "all" && (f.severity ?? "medium") !== severityFilter) {
        return false;
      }
      if (documentFilter !== "all" && f.affectedDocumentId !== documentFilter) {
        return false;
      }
      if (
        categoryFilter !== "all" &&
        (f.impactCategory ?? "obligation_change") !== categoryFilter
      ) {
        return false;
      }
      if (reviewFilter !== "all" && f.reviewStatus !== reviewFilter) {
        return false;
      }
      return true;
    });
  }, [
    selectedAnalysis,
    classificationFilter,
    relationshipFilter,
    severityFilter,
    documentFilter,
    categoryFilter,
    reviewFilter,
  ]);

  const impactSummary = useMemo(
    () => summarizeImpactFindings(selectedAnalysis?.findings ?? []),
    [selectedAnalysis],
  );

  const groupedFilteredFindings = useMemo(
    () => groupImpactFindingsByDocument(filteredFindings),
    [filteredFindings],
  );

  const actionableGroups = useMemo(
    () => groupedFilteredFindings.filter((g) => g.impactClassification !== "related_unaffected"),
    [groupedFilteredFindings],
  );

  const unaffectedGroups = useMemo(
    () => groupedFilteredFindings.filter((g) => g.impactClassification === "related_unaffected"),
    [groupedFilteredFindings],
  );

  const unaffectedClaimsCount = useMemo(
    () => unaffectedGroups.reduce((acc, g) => acc + g.claimCount, 0),
    [unaffectedGroups],
  );

  const partitionedContradictions = useMemo(
    () =>
      partitionContradictionsForAnalysis(
        contradictions as EnrichedContradictionItem[],
        selectedAnalysis,
      ),
    [contradictions, selectedAnalysis],
  );

  const renderFindingCard = (finding: ImpactFindingItem) => (
    <div
      key={finding.id}
      data-testid={`impact-finding-${finding.id}`}
      className="space-y-3 rounded-md border border-border p-4 text-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold">{finding.affectedDocumentFilename}</span>
            <SourceProvenanceBadges source={finding.affectedSource} />
            <Badge variant={impactClassificationVariant(finding.impactClassification)}>
              {formatClassificationLabel(finding.impactClassification)}
            </Badge>
            {finding.relationshipType && (
              <Badge variant={relationshipVariant(finding.relationshipType)}>
                {formatRelationshipLabel(finding.relationshipType)}
              </Badge>
            )}
            {finding.severity && (
              <Badge variant={severityVariant(finding.severity)}>{finding.severity} severity</Badge>
            )}
            {finding.impactCategory && <Badge variant="secondary">{finding.impactCategory}</Badge>}
            <Badge variant={reviewVariant(finding.reviewStatus)}>{finding.reviewStatus}</Badge>
            {finding.findingVersion !== undefined && finding.findingVersion > 1 && (
              <Badge variant="secondary">v{String(finding.findingVersion)}</Badge>
            )}
            {finding.confidence !== null && (
              <span className="font-mono text-muted-foreground">
                {String(Math.round(finding.confidence * 100))}/100 heuristic score
              </span>
            )}
          </div>
          {finding.affectedClaimStatement && (
            <p className="font-medium text-foreground">
              Affected claim: {finding.affectedClaimStatement}
            </p>
          )}
        </div>

        <div className="flex items-center gap-2">
          {(finding.impactClassification === "confirmed_outdated" ||
            finding.impactClassification === "potentially_affected") && (
            <Button
              variant="outline"
              className="px-2.5 py-1 text-xs"
              disabled={
                !canRunSkill ||
                proposingFindingId === finding.id ||
                finding.reviewStatus === "rejected"
              }
              aria-label={`Propose remediation for finding ${finding.id}`}
              onClick={() => {
                const skillId =
                  finding.impactClassification === "confirmed_outdated"
                    ? "update_document_section_value"
                    : "flag_document_for_review";
                setProposingFindingId(finding.id);
                setErrorMessage(null);
                void requestRemediationProposal(finding.id, skillId)
                  .then(() => {
                    setProposalRefreshKey((k) => k + 1);
                  })
                  .catch((err: unknown) => {
                    setErrorMessage(
                      err instanceof Error ? err.message : "Failed to queue remediation proposal",
                    );
                  })
                  .finally(() => {
                    setProposingFindingId(null);
                  });
              }}
            >
              {proposingFindingId === finding.id ? "Queuing..." : "Propose Remediation"}
            </Button>
          )}
          <Button
            variant="outline"
            className="px-2.5 py-1 text-xs"
            disabled={actingFindingId === finding.id || finding.reviewStatus === "approved"}
            aria-label={`Approve finding ${finding.id}`}
            onClick={() => {
              void handleReviewDecision(finding, "approved");
            }}
          >
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
            Approve
          </Button>
          <Button
            variant="outline"
            className="px-2.5 py-1 text-xs"
            disabled={actingFindingId === finding.id || finding.reviewStatus === "rejected"}
            aria-label={`Reject finding ${finding.id}`}
            onClick={() => {
              void handleReviewDecision(finding, "rejected");
            }}
          >
            <XCircle className="h-3.5 w-3.5 text-red-600" />
            Reject
          </Button>
        </div>
      </div>

      <p className="text-muted-foreground">{finding.reason}</p>
      {finding.relationshipExplanation && (
        <p className="text-muted-foreground">
          <span className="font-semibold text-foreground">Relevance:</span>{" "}
          {finding.relationshipExplanation}
        </p>
      )}
      {(finding.previousRuleSummary || finding.revisedRuleSummary) && (
        <div className="grid gap-2 rounded border border-border bg-muted/20 p-2 md:grid-cols-2">
          <div>
            <span className="font-semibold text-muted-foreground">Previous Rule: </span>
            <span>{finding.previousRuleSummary ?? "N/A"}</span>
          </div>
          <div>
            <span className="font-semibold text-muted-foreground">Revised Rule: </span>
            <span>{finding.revisedRuleSummary ?? "N/A"}</span>
          </div>
        </div>
      )}
      {(finding.confidenceRationale || finding.severityRationale) && (
        <div className="space-y-1 rounded border border-border bg-muted/10 p-2 text-[11px] text-muted-foreground">
          {finding.confidenceRationale && (
            <p>
              <span className="font-semibold text-foreground">Heuristic Score:</span>{" "}
              {finding.confidenceRationale}
            </p>
          )}
          {finding.severityRationale && (
            <p>
              <span className="font-semibold text-foreground">Severity:</span>{" "}
              {finding.severityRationale}
            </p>
          )}
        </div>
      )}
      <p className="rounded bg-muted/40 px-2.5 py-1.5 text-foreground">
        <span className="font-semibold">Recommended Action:</span> {finding.recommendedAction}
      </p>

      {finding.affectedTeams.length > 0 || finding.affectedProcesses.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {finding.affectedTeams.map((team) => (
            <Badge key={team} variant="secondary">
              Team: {team}
            </Badge>
          ))}
          {finding.affectedProcesses.map((proc) => (
            <Badge key={proc} variant="secondary">
              Process: {proc}
            </Badge>
          ))}
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          Teams / Processes: Unlinked (none established from stored knowledge)
        </p>
      )}

      <div className="space-y-1.5 border-t border-border pt-2.5">
        <p className="flex items-center gap-1.5 font-semibold uppercase tracking-wide text-muted-foreground">
          <Quote className="h-3.5 w-3.5" />
          Side-by-Side Source Evidence Comparison
        </p>
        <div className="grid gap-2 md:grid-cols-3">
          <EvidenceQuoteList
            label="Previous Policy Evidence"
            items={finding.previousPolicyEvidence}
          />
          <EvidenceQuoteList
            label="Revised Policy Evidence"
            items={finding.updatedPolicyEvidence}
          />
          <EvidenceQuoteList
            label={`Affected: ${finding.affectedDocumentFilename}`}
            items={finding.affectedDocumentEvidence}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2.5">
        <input
          type="text"
          value={decisionNotes[finding.id] ?? ""}
          onChange={(event) => {
            const val = event.target.value;
            setDecisionNotes((prev) => ({ ...prev, [finding.id]: val }));
          }}
          placeholder="Optional review comment (e.g. Confirm SOP update ticket)"
          aria-label={`Review note for ${finding.id}`}
          className="min-w-64 flex-1 rounded-md border border-border bg-background px-2.5 py-1 text-xs"
        />
        {finding.reviewedBy && finding.reviewedAt && (
          <span className="text-[11px] text-muted-foreground">
            Reviewed by <span className="font-medium">{finding.reviewedBy}</span> at{" "}
            {new Date(finding.reviewedAt).toLocaleString()}
          </span>
        )}
      </div>

      {finding.decisions.length > 0 && (
        <div className="border-t border-border pt-2">
          <p className="mb-1 flex items-center gap-1 font-semibold text-muted-foreground">
            <History className="h-3 w-3" />
            Review History ({String(finding.decisions.length)})
          </p>
          <ul className="space-y-0.5 text-[11px] text-muted-foreground">
            {finding.decisions.map((dec) => (
              <li key={dec.id}>
                {dec.action ? `[${dec.action}] ` : ""}
                {dec.previousStatus} &rarr; {dec.newStatus}
                {dec.findingVersion !== undefined
                  ? ` (finding v${String(dec.findingVersion)})`
                  : ""}{" "}
                by <span className="font-medium text-foreground">{dec.reviewerIdentity}</span> (
                {new Date(dec.createdAt).toLocaleString()})
                {dec.decisionNote ? ` — "${dec.decisionNote}"` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );

  const renderGroupCard = (group: GroupedImpactFindingItem) => {
    if (group.claimCount === 1 && group.claims[0]) {
      return renderFindingCard(group.claims[0]);
    }
    const isCollapsed = collapsedGroupKeys[group.groupKey] ?? false;
    return (
      <div
        key={group.groupKey}
        data-testid={`impact-group-${group.groupKey}`}
        className="space-y-3 rounded-md border border-border bg-muted/5 p-3 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold">{group.affectedDocumentFilename}</span>
            <SourceProvenanceBadges source={group.affectedSource} />
            <Badge variant={impactClassificationVariant(group.impactClassification)}>
              {formatClassificationLabel(group.impactClassification)}
            </Badge>
            <Badge variant={severityVariant(group.highestSeverity)}>
              {group.highestSeverity} severity
            </Badge>
            <Badge variant="secondary">{String(group.claimCount)} claims grouped</Badge>
            <span className="text-[11px] text-muted-foreground">
              {String(group.pendingCount)} pending · {String(group.approvedCount)} approved ·{" "}
              {String(group.rejectedCount)} rejected
            </span>
          </div>
          <Button
            variant="outline"
            className="px-2 py-1 text-xs"
            onClick={() => {
              setCollapsedGroupKeys((prev) => ({
                ...prev,
                [group.groupKey]: !isCollapsed,
              }));
            }}
          >
            {isCollapsed ? (
              <>
                <ChevronRight className="h-3.5 w-3.5" />
                Expand {String(group.claimCount)} claims
              </>
            ) : (
              <>
                <ChevronDown className="h-3.5 w-3.5" />
                Collapse group
              </>
            )}
          </Button>
        </div>
        <p className="text-muted-foreground">{group.reason}</p>
        {!isCollapsed && (
          <div className="space-y-3 pl-2">{group.claims.map((f) => renderFindingCard(f))}</div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold">Policy Changes &amp; Impact Review</h2>
          <p className="text-sm text-muted-foreground">
            Compare document versions, inspect side-by-side rule evidence, and approve or reject
            organizational impact findings.
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>Reviewer identity is bound to your authenticated session.</span>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <GitCompare className="h-4 w-4 text-primary" />
            Compare Policy Versions
          </CardTitle>
          <CardDescription>
            Select two documents with completed claim extraction to detect rule changes and affected
            organizational documents.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 md:grid-cols-3">
            <div>
              <label
                className="mb-1 block text-xs text-muted-foreground"
                htmlFor="previous-version-select"
              >
                Previous Version
              </label>
              <select
                id="previous-version-select"
                value={previousDocId}
                onChange={(event) => {
                  setPreviousDocId(event.target.value);
                }}
                className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm"
              >
                <option value="">Select previous policy version...</option>
                {comparableDocs.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.filename}
                    {doc.logicalDocumentId ? ` (v${String(doc.versionNumber)})` : ""}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                className="mb-1 block text-xs text-muted-foreground"
                htmlFor="new-version-select"
              >
                Updated Version
              </label>
              <select
                id="new-version-select"
                value={newDocId}
                onChange={(event) => {
                  setNewDocId(event.target.value);
                }}
                className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm"
              >
                <option value="">Select updated policy version...</option>
                {comparableDocs.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.filename}
                    {doc.logicalDocumentId ? ` (v${String(doc.versionNumber)})` : ""}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-end">
              <Button
                className="w-full"
                disabled={!previousDocId || !newDocId || previousDocId === newDocId || comparing}
                onClick={() => {
                  void handleCompare();
                }}
              >
                {comparing ? "Starting Analysis..." : "Analyze Policy Change"}
              </Button>
            </div>
          </div>

          {errorMessage && (
            <p
              role="alert"
              className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
            >
              {errorMessage}
            </p>
          )}
          {statusMessage && (
            <p className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
              {statusMessage}
            </p>
          )}

          {analyses.length > 0 && (
            <div className="flex flex-wrap gap-2 border-t border-border pt-3">
              {analyses.map((item) => (
                <Button
                  key={item.id}
                  variant={selectedAnalysis?.id === item.id ? "default" : "outline"}
                  className="px-2.5 py-1 text-xs"
                  onClick={() => {
                    setSelectedAnalysis(item);
                  }}
                >
                  {item.previousDocumentFilename} (v{String(item.previousVersionNumber)}) &rarr;{" "}
                  {item.newDocumentFilename} (v{String(item.newVersionNumber)})
                  <Badge variant={analysisStatusVariant(item.executionStatus)} className="ml-1.5">
                    {item.executionStatus}
                  </Badge>
                </Button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {loading ? (
        <p className="text-sm text-muted-foreground">Loading policy change analyses...</p>
      ) : !selectedAnalysis ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No policy change analyses run yet. Select two extracted versions above to start.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">
                    Policy Changes: {selectedAnalysis.previousDocumentFilename} (v
                    {String(selectedAnalysis.previousVersionNumber)}) &rarr;{" "}
                    {selectedAnalysis.newDocumentFilename} (v
                    {String(selectedAnalysis.newVersionNumber)})
                  </CardTitle>
                  <CardDescription className="space-y-1">
                    <span className="block">
                      Analysis generation #{String(selectedAnalysis.analysisGeneration)} · Mode:{" "}
                      {selectedAnalysis.aiMode}
                    </span>
                    {(selectedAnalysis.previousSource || selectedAnalysis.newSource) && (
                      <span className="flex flex-wrap items-center gap-2 pt-0.5">
                        <SourceProvenanceBadges
                          source={selectedAnalysis.newSource ?? selectedAnalysis.previousSource}
                          labelPrefix="Change Source"
                        />
                      </span>
                    )}
                  </CardDescription>
                </div>
                <Badge variant={analysisStatusVariant(selectedAnalysis.executionStatus)}>
                  {selectedAnalysis.executionStatus}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {selectedAnalysis.executionStatus === "failed" && (
                <p
                  role="alert"
                  className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                >
                  {selectedAnalysis.errorMessage ?? selectedAnalysis.errorCode ?? "Analysis failed"}
                </p>
              )}

              {(() => {
                const counts = {
                  added: selectedAnalysis.changes.filter((c) => c.changeType === "added").length,
                  modified: selectedAnalysis.changes.filter((c) => c.changeType === "modified")
                    .length,
                  removed: selectedAnalysis.changes.filter((c) => c.changeType === "removed")
                    .length,
                  ambiguous: selectedAnalysis.changes.filter((c) => c.changeType === "ambiguous")
                    .length,
                };
                return (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge variant="success">Added: {String(counts.added)}</Badge>
                    <Badge variant="warning">Modified: {String(counts.modified)}</Badge>
                    <Badge variant="destructive">Removed: {String(counts.removed)}</Badge>
                    {counts.ambiguous > 0 && (
                      <Badge variant="secondary">Ambiguous: {String(counts.ambiguous)}</Badge>
                    )}
                    {typeof selectedAnalysis.unchangedCount === "number" && (
                      <Badge variant="secondary">
                        Unchanged: {String(selectedAnalysis.unchangedCount)}
                      </Badge>
                    )}
                    {typeof selectedAnalysis.supersessionsCount === "number" && (
                      <Badge variant="secondary">
                        Superseded Claims: {String(selectedAnalysis.supersessionsCount)}
                      </Badge>
                    )}
                    {typeof selectedAnalysis.contradictionsCount === "number" && (
                      <Badge
                        variant={
                          selectedAnalysis.contradictionsCount > 0 ? "destructive" : "secondary"
                        }
                      >
                        Contradictions: {String(selectedAnalysis.contradictionsCount)}
                      </Badge>
                    )}
                  </div>
                );
              })()}

              {selectedAnalysis.changes.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {selectedAnalysis.executionStatus === "queued" ||
                  selectedAnalysis.executionStatus === "processing"
                    ? "Change analysis running..."
                    : "No material business-rule changes detected between these versions."}
                </p>
              ) : (
                <div className="space-y-3">
                  {selectedAnalysis.changes.map((ch) => (
                    <div
                      key={ch.id}
                      data-testid={`claim-change-${ch.id}`}
                      className="space-y-2.5 rounded-md border border-border p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="secondary">{ch.changeType}</Badge>
                        <Badge variant={ch.significance === "high" ? "destructive" : "warning"}>
                          {ch.significance} significance
                        </Badge>
                        <span className="text-sm font-medium">{ch.affectedConcept}</span>
                        {ch.direction && <Badge variant="secondary">{ch.direction}</Badge>}
                      </div>

                      {(ch.previousValue || ch.newValue) && (
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="rounded bg-red-50 px-2 py-0.5 font-mono text-red-800">
                            {ch.previousValue ?? "none"}
                          </span>
                          <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                          <span className="rounded bg-emerald-50 px-2 py-0.5 font-mono text-emerald-800">
                            {ch.newValue ?? "removed"}
                          </span>
                        </div>
                      )}

                      <p className="text-xs text-muted-foreground">{ch.explanation}</p>

                      <div className="grid gap-3 md:grid-cols-2">
                        <EvidenceQuoteList
                          label="Previous Policy Evidence (Superseded History)"
                          items={ch.previousEvidence}
                        />
                        <EvidenceQuoteList
                          label="Updated Policy Evidence (Current Version)"
                          items={ch.newEvidence}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                Organizational Impact Findings ({String(selectedAnalysis.findings.length)} across{" "}
                {String(impactSummary.uniqueDocuments)} documents)
              </CardTitle>
              <CardDescription>
                Review recommendation only &mdash; approving or rejecting records an audit decision
                and does not modify source documents.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                <div className="rounded-md border border-border bg-muted/20 px-3 py-2 text-xs">
                  <p className="text-muted-foreground">Confirmed Outdated</p>
                  <p className="text-lg font-semibold text-destructive">
                    {String(impactSummary.confirmedOutdated)}
                  </p>
                </div>
                <div className="rounded-md border border-border bg-muted/20 px-3 py-2 text-xs">
                  <p className="text-muted-foreground">Potentially Affected</p>
                  <p className="text-lg font-semibold text-amber-600">
                    {String(impactSummary.potentiallyAffected)}
                  </p>
                </div>
                <div className="rounded-md border border-border bg-muted/20 px-3 py-2 text-xs">
                  <p className="text-muted-foreground">Uncertain Links</p>
                  <p className="text-lg font-semibold">{String(impactSummary.uncertainLinks)}</p>
                </div>
                <div className="rounded-md border border-border bg-muted/20 px-3 py-2 text-xs">
                  <p className="text-muted-foreground">Related (Unaffected)</p>
                  <p className="text-lg font-semibold text-emerald-600">
                    {String(impactSummary.relatedUnaffected)}
                  </p>
                </div>
                <div className="rounded-md border border-border bg-muted/20 px-3 py-2 text-xs">
                  <p className="text-muted-foreground">High / Critical</p>
                  <p className="text-lg font-semibold">{String(impactSummary.highOrCritical)}</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    "all",
                    "confirmed_outdated",
                    "potentially_affected",
                    "related_unaffected",
                  ] as const
                ).map((cls) => (
                  <Button
                    key={cls}
                    variant={classificationFilter === cls ? "default" : "outline"}
                    className="px-2.5 py-1 text-xs"
                    onClick={() => {
                      setClassificationFilter(cls);
                    }}
                  >
                    {cls === "all" ? "All Classifications" : formatClassificationLabel(cls)}
                  </Button>
                ))}

                <span className="mx-1 text-muted-foreground">|</span>

                {(["all", "proposed", "approved", "rejected"] as const).map((st) => (
                  <Button
                    key={st}
                    variant={reviewFilter === st ? "default" : "outline"}
                    className="px-2.5 py-1 text-xs capitalize"
                    onClick={() => {
                      setReviewFilter(st);
                    }}
                  >
                    {st}
                  </Button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  aria-label="Filter findings by directness"
                  value={relationshipFilter}
                  onChange={(event) => {
                    setRelationshipFilter(event.target.value);
                  }}
                  className="rounded-md border border-border bg-background px-2 py-1"
                >
                  <option value="all">All Relationships</option>
                  <option value="direct">Direct Impact</option>
                  <option value="indirect">Indirect Impact</option>
                  <option value="uncertain">Uncertain Link</option>
                </select>

                <select
                  aria-label="Filter findings by severity"
                  value={severityFilter}
                  onChange={(event) => {
                    setSeverityFilter(event.target.value);
                  }}
                  className="rounded-md border border-border bg-background px-2 py-1"
                >
                  <option value="all">All Severities</option>
                  <option value="critical">Critical Severity</option>
                  <option value="high">High Severity</option>
                  <option value="medium">Medium Severity</option>
                  <option value="low">Low Severity</option>
                </select>

                {findingDocuments.length > 0 && (
                  <select
                    aria-label="Filter findings by document"
                    value={documentFilter}
                    onChange={(event) => {
                      setDocumentFilter(event.target.value);
                    }}
                    className="rounded-md border border-border bg-background px-2 py-1"
                  >
                    <option value="all">All Documents</option>
                    {findingDocuments.map((doc) => (
                      <option key={doc.id} value={doc.id}>
                        {doc.filename}
                      </option>
                    ))}
                  </select>
                )}

                {findingCategories.length > 0 && (
                  <select
                    aria-label="Filter findings by category"
                    value={categoryFilter}
                    onChange={(event) => {
                      setCategoryFilter(event.target.value);
                    }}
                    className="rounded-md border border-border bg-background px-2 py-1"
                  >
                    <option value="all">All Categories</option>
                    {findingCategories.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {filteredFindings.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No impact findings match the current filter.
                </p>
              ) : (
                <div className="space-y-4">
                  {actionableGroups.map((group) => renderGroupCard(group))}

                  {unaffectedGroups.length > 0 && (
                    <div className="space-y-3 rounded-md border border-border bg-muted/10 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div>
                          <p className="font-semibold text-foreground">
                            Related / Unaffected Context ({String(unaffectedClaimsCount)} claims
                            across {String(unaffectedGroups.length)} document group
                            {unaffectedGroups.length === 1 ? "" : "s"})
                          </p>
                          <p className="text-muted-foreground">
                            Contextually related or already aligned statements requiring no
                            immediate rule update.
                          </p>
                        </div>
                        {classificationFilter !== "related_unaffected" && (
                          <Button
                            variant="outline"
                            className="px-2.5 py-1 text-xs"
                            onClick={() => {
                              setShowUnaffectedGroups((prev) => !prev);
                            }}
                          >
                            {showUnaffectedGroups ? "Hide unaffected" : "Show unaffected"}
                          </Button>
                        )}
                      </div>

                      {(classificationFilter === "related_unaffected" ||
                        actionableGroups.length === 0 ||
                        showUnaffectedGroups) && (
                        <div className="space-y-3">
                          {unaffectedGroups.map((group) => renderGroupCard(group))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          {contradictions.length > 0 &&
            (() => {
              const renderContradictionCard = (
                contra: EnrichedContradictionItem,
                isHistoricalBucket: boolean,
              ) => {
                const isInternalConflict =
                  contra.sourceDocumentId !== null &&
                  contra.sourceDocumentId === contra.targetDocumentId;
                const isExactGenerationMatch = contra.changeAnalysisId === selectedAnalysis.id;
                return (
                  <div
                    key={contra.id}
                    data-testid={`contradiction-${contra.id}`}
                    className="space-y-2 rounded-md border border-border p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="destructive">contradicts_claim</Badge>
                        <Badge variant="secondary">
                          {isInternalConflict ? "Internal conflict" : "Cross-document"}
                        </Badge>
                        <Badge
                          variant={
                            contra.status === "confirmed"
                              ? "success"
                              : contra.status === "rejected"
                                ? "secondary"
                                : "warning"
                          }
                        >
                          {contra.status === "confirmed"
                            ? "Verified"
                            : contra.status === "rejected"
                              ? "Dismissed"
                              : "Proposed review"}
                        </Badge>
                        {contra.analysisGeneration !== null &&
                          contra.analysisGeneration !== undefined && (
                            <Badge variant="secondary">
                              {isExactGenerationMatch
                                ? `Gen #${String(contra.analysisGeneration)}`
                                : isHistoricalBucket
                                  ? `Historical · Gen #${String(contra.analysisGeneration)}`
                                  : `Detected since Gen #${String(contra.analysisGeneration)}`}
                            </Badge>
                          )}
                        {contra.isHistoricalContext && (
                          <Badge variant="warning">Non-operational / historical context</Badge>
                        )}
                        {contra.confidence !== null && (
                          <span className="font-mono text-muted-foreground">
                            {String(Math.round(contra.confidence * 100))}/100 heuristic score
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="outline"
                          className="px-2 py-1 text-xs"
                          disabled={contra.status === "confirmed"}
                          onClick={() => {
                            void decideKnowledgeRelationship(contra.id, "confirmed").then(
                              (updated) => {
                                setContradictions((prev) =>
                                  prev.map((item) => (item.id === updated.id ? updated : item)),
                                );
                              },
                            );
                          }}
                        >
                          Confirm
                        </Button>
                        <Button
                          variant="outline"
                          className="px-2 py-1 text-xs"
                          disabled={contra.status === "rejected"}
                          onClick={() => {
                            void decideKnowledgeRelationship(contra.id, "rejected").then(
                              (updated) => {
                                setContradictions((prev) =>
                                  prev.map((item) => (item.id === updated.id ? updated : item)),
                                );
                              },
                            );
                          }}
                        >
                          Dismiss
                        </Button>
                      </div>
                    </div>
                    {contra.rationale && (
                      <p className="text-muted-foreground">{contra.rationale}</p>
                    )}
                    <div className="grid gap-2 md:grid-cols-2">
                      {contra.sourceClaimStatement && (
                        <div className="space-y-1 rounded border border-border bg-muted/20 p-2">
                          {(contra.sourceDocumentFilename || contra.sourceSection) && (
                            <p className="font-mono text-[11px] text-muted-foreground">
                              {contra.sourceDocumentFilename ?? "Source document"}
                              {contra.sourceSection ? ` · ${contra.sourceSection}` : ""}
                            </p>
                          )}
                          <p>
                            <span className="font-semibold">Claim A: </span>
                            {contra.sourceClaimStatement}
                          </p>
                        </div>
                      )}
                      {contra.targetClaimStatement && (
                        <div className="space-y-1 rounded border border-border bg-muted/20 p-2">
                          {(contra.targetDocumentFilename || contra.targetSection) && (
                            <p className="font-mono text-[11px] text-muted-foreground">
                              {contra.targetDocumentFilename ?? "Target document"}
                              {contra.targetSection ? ` · ${contra.targetSection}` : ""}
                            </p>
                          )}
                          <p>
                            <span className="font-semibold">Claim B: </span>
                            {contra.targetClaimStatement}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                );
              };

              return (
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">
                      Detected Contradictions ({String(partitionedContradictions.active.length)})
                    </CardTitle>
                    <CardDescription>
                      Conflicting operational obligations relevant to the selected analysis
                      (requiring human confirmation or dismissal; never auto-resolved).
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs">
                    {partitionedContradictions.active.length === 0 ? (
                      <p className="text-muted-foreground">
                        No active operational contradictions match the selected analysis generation.
                      </p>
                    ) : (
                      partitionedContradictions.active.map((contra) =>
                        renderContradictionCard(contra, false),
                      )
                    )}

                    {partitionedContradictions.historical.length > 0 && (
                      <div className="space-y-3 rounded-md border border-border bg-muted/10 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="font-semibold text-foreground">
                              Historical / Non-Operational &amp; Dismissed Contradictions (
                              {String(partitionedContradictions.historical.length)})
                            </p>
                            <p className="text-muted-foreground">
                              Preserved prior-generation proposals, non-operational context matches,
                              or dismissed conflicts retained for auditability.
                            </p>
                          </div>
                          <Button
                            variant="outline"
                            className="px-2.5 py-1 text-xs"
                            onClick={() => {
                              setShowHistoricalContradictions((prev) => !prev);
                            }}
                          >
                            {showHistoricalContradictions
                              ? "Hide historical contradictions"
                              : "Show historical contradictions"}
                          </Button>
                        </div>

                        {showHistoricalContradictions && (
                          <div className="space-y-3">
                            {partitionedContradictions.historical.map((contra) =>
                              renderContradictionCard(contra, true),
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })()}
        </div>
      )}
      <RemediationProposalsPanel
        refreshKey={proposalRefreshKey}
        permissions={proposalPermissions}
      />
    </div>
  );
}
