import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  HelpCircle,
  MinusCircle,
  XCircle,
} from "lucide-react";
import { GlassButton } from "@/components/shell/GlassButton";
import {
  ObsidianEmptyState,
  ObsidianErrorState,
  ObsidianLoadingState,
} from "@/components/shell/StateNotice";
import { mapFindingClassificationBadge } from "@/components/shell/badge-helpers";
import { StatusBadge } from "@/components/shell/StatusBadge";
import {
  decideImpactFinding,
  getChangeAnalysisById,
  listChangeAnalyses,
  type ChangeAnalysisItem,
  type ImpactFindingItem,
} from "@/lib/api";
import { requestRemediationProposal, type RemediationSkillId } from "@/lib/remediation-api";

function formatGenLabel(generation: number): string {
  return `GEN-${String(generation).padStart(3, "0")}`;
}

function highlightNumberOrPhrase(
  text: string,
  target: string | null | undefined,
  variant: "violet" | "amber",
): ReactNode {
  if (!target || !target.trim()) return text;
  const trimmed = target.trim();
  const numMatch = trimmed.match(/\d+/);
  const token = numMatch ? numMatch[0] : trimmed;
  if (!token) return text;
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(\\b${escaped}\\b)`, "gi"));
  if (parts.length <= 1) return text;
  const highlightClass =
    variant === "violet"
      ? "rounded bg-[#8B4AE3]/30 px-1.5 py-0.5 font-app-mono font-semibold text-[#F0E8FF] shadow-[0_0_14px_-2px_rgba(139,74,227,0.7)]"
      : "rounded bg-[#E19E41]/25 px-1.5 py-0.5 font-app-mono font-semibold text-[#FFD591]";
  return parts.map((part, idx) =>
    part.toLowerCase() === token.toLowerCase() ? (
      <mark key={idx} className={highlightClass}>
        {part}
      </mark>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

function resolveEligibleSkill(finding: ImpactFindingItem): RemediationSkillId | null {
  if (finding.reviewStatus === "rejected") return null;
  if (finding.impactClassification === "confirmed_outdated") {
    return "update_document_section_value";
  }
  if (finding.impactClassification === "potentially_affected") {
    return "flag_document_for_review";
  }
  return null;
}

export interface ImpactAnalysisPageProps {
  permissions: Record<string, string[]>;
  initialAnalysisId?: string | null;
  initialFindingId?: string | null;
  onDataChanged: () => void;
  onOpenRemediation: (proposalId?: string) => void;
  onOpenDocument: (documentId: string) => void;
  onOpenPolicyChanges: () => void;
}

export function ImpactAnalysisPage({
  permissions,
  initialAnalysisId,
  initialFindingId,
  onDataChanged,
  onOpenRemediation,
  onOpenDocument,
  onOpenPolicyChanges,
}: ImpactAnalysisPageProps) {
  const [analyses, setAnalyses] = useState<ChangeAnalysisItem[]>([]);
  const [selectedAnalysisId, setSelectedAnalysisId] = useState<string | null>(
    initialAnalysisId ?? null,
  );
  const [analysisDetail, setAnalysisDetail] = useState<ChangeAnalysisItem | null>(null);
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(
    initialFindingId ?? null,
  );
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canReviewChanges = Boolean(permissions.change?.includes("review"));
  const canRunSkill = Boolean(permissions.skill?.includes("run"));

  const loadAnalyses = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const items = await listChangeAnalyses(signal);
        if (signal?.aborted) return;
        const succeeded = items.filter((a) => a.executionStatus === "succeeded");
        setAnalyses(succeeded);
        setSelectedAnalysisId((prev) => {
          if (initialAnalysisId && succeeded.some((a) => a.id === initialAnalysisId)) {
            return initialAnalysisId;
          }
          if (prev && succeeded.some((a) => a.id === prev)) return prev;
          return succeeded[0]?.id ?? null;
        });
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : "Failed to load change analyses");
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [initialAnalysisId],
  );

  const loadAnalysisDetail = useCallback(
    async (id: string, signal?: AbortSignal) => {
      try {
        const detail = await getChangeAnalysisById(id, signal);
        if (signal?.aborted) return;
        setAnalysisDetail(detail);
        setSelectedFindingId((prev) => {
          if (initialFindingId && detail.findings.some((f) => f.id === initialFindingId)) {
            return initialFindingId;
          }
          if (prev && detail.findings.some((f) => f.id === prev)) return prev;
          const firstActionable = detail.findings.find(
            (f) => f.impactClassification !== "related_unaffected" && f.reviewStatus !== "rejected",
          );
          return firstActionable?.id ?? detail.findings[0]?.id ?? null;
        });
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : "Failed to load analysis detail");
        }
      }
    },
    [initialFindingId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadAnalyses(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadAnalyses]);

  useEffect(() => {
    if (!selectedAnalysisId) {
      setAnalysisDetail(null);
      return;
    }
    const controller = new AbortController();
    void loadAnalysisDetail(selectedAnalysisId, controller.signal);
    return () => {
      controller.abort();
    };
  }, [selectedAnalysisId, loadAnalysisDetail]);

  const { potentialImpacts, ruledOutFindings } = useMemo(() => {
    const list = analysisDetail?.findings ?? [];
    const potential: ImpactFindingItem[] = [];
    const ruledOut: ImpactFindingItem[] = [];
    for (const f of list) {
      if (f.impactClassification === "related_unaffected" || f.reviewStatus === "rejected") {
        ruledOut.push(f);
      } else {
        potential.push(f);
      }
    }
    potential.sort((a, b) => {
      const rank = (x: ImpactFindingItem) =>
        x.impactClassification === "confirmed_outdated" ? 0 : 1;
      return rank(a) - rank(b);
    });
    return { potentialImpacts: potential, ruledOutFindings: ruledOut };
  }, [analysisDetail]);

  const selectedFinding = useMemo(() => {
    return (
      analysisDetail?.findings.find((f) => f.id === selectedFindingId) ??
      potentialImpacts[0] ??
      ruledOutFindings[0] ??
      null
    );
  }, [analysisDetail, selectedFindingId, potentialImpacts, ruledOutFindings]);

  const linkedChange = useMemo(() => {
    if (!analysisDetail || !selectedFinding) return analysisDetail?.changes[0] ?? null;
    return (
      analysisDetail.changes.find((c) => c.id === selectedFinding.claimChangeId) ??
      analysisDetail.changes[0] ??
      null
    );
  }, [analysisDetail, selectedFinding]);

  const activeIndex = selectedFinding
    ? potentialImpacts.findIndex((f) => f.id === selectedFinding.id)
    : -1;

  const handleConfirmConflict = async () => {
    if (!selectedFinding || !analysisDetail) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await decideImpactFinding(selectedFinding.id, "approved", {
        note: "Conflict confirmed in Impact Analysis (no automatic correction proposed).",
        expectedVersion: selectedFinding.version,
      });
      setNotice("Conflict confirmed and recorded in audit history. No correction was invented.");
      await loadAnalysisDetail(analysisDetail.id);
      onDataChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to confirm conflict");
    } finally {
      setBusy(false);
    }
  };

  const handleMarkNotAffected = async () => {
    if (!selectedFinding || !analysisDetail) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await decideImpactFinding(selectedFinding.id, "rejected", {
        note: "Marked as not affected in Impact Analysis.",
        expectedVersion: selectedFinding.version,
      });
      setNotice("Finding marked as not affected and removed from open & potential-impact counts.");
      await loadAnalysisDetail(analysisDetail.id);
      onDataChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to mark finding as not affected");
    } finally {
      setBusy(false);
    }
  };

  const handleSendToRemediation = async () => {
    if (!selectedFinding) return;
    const skillId = resolveEligibleSkill(selectedFinding);
    if (!skillId) {
      setError("This finding is not eligible for remediation proposals.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await requestRemediationProposal(selectedFinding.id, skillId);
      onDataChanged();
      onOpenRemediation(res.proposal.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to create remediation proposal");
    } finally {
      setBusy(false);
    }
  };

  if (loading && !analysisDetail) {
    return <ObsidianLoadingState label="Loading impact analysis..." />;
  }

  if (error && !analysisDetail && analyses.length === 0) {
    return (
      <ObsidianErrorState
        title="Unable to load Impact Analysis"
        message={error}
        onRetry={() => {
          void loadAnalyses();
        }}
      />
    );
  }

  if (analyses.length === 0 || !analysisDetail) {
    return (
      <ObsidianEmptyState
        title="No policy change analyses yet"
        description="Run a policy version comparison on the Policy Changes page to inspect evidence-backed downstream impacts."
        action={
          <GlassButton variant="primary" size="sm" onClick={onOpenPolicyChanges}>
            Open Policy Changes
          </GlassButton>
        }
      />
    );
  }

  const eligibleSkill = selectedFinding ? resolveEligibleSkill(selectedFinding) : null;
  const isUncertain = selectedFinding?.relationshipType === "uncertain";
  const selectedBadge = selectedFinding
    ? mapFindingClassificationBadge(
        selectedFinding.impactClassification,
        selectedFinding.reviewStatus,
      )
    : null;

  const sourceEvidence =
    selectedFinding?.updatedPolicyEvidence[0] ?? linkedChange?.newEvidence[0] ?? null;
  const affectedEvidence = selectedFinding?.affectedDocumentEvidence[0] ?? null;

  return (
    <div className="space-y-5">
      {/* Header & Breadcrumb */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 font-app-mono text-xs text-[#C2A4F4]">
            <button
              type="button"
              onClick={onOpenPolicyChanges}
              className="hover:underline focus-visible:outline-none"
            >
              Policy Changes
            </button>
            <span className="text-[#CDC2D6]/40">/</span>
            <span>{formatGenLabel(analysisDetail.analysisGeneration)}</span>
          </div>
          <h1 className="text-[26px] font-bold tracking-[-0.4px] text-[#F0E8FF]">
            {linkedChange
              ? `${linkedChange.affectedConcept}: ${linkedChange.previousValue ?? "—"} → ${linkedChange.newValue ?? "Updated"}`
              : `${analysisDetail.newDocumentFilename} impacts`}
          </h1>
          <p className="text-xs text-[#CDC2D6]">
            {analysisDetail.newDocumentFilename} · {potentialImpacts.length} potential{" "}
            {potentialImpacts.length === 1 ? "impact" : "impacts"} · {ruledOutFindings.length} ruled
            out
          </p>
        </div>

        {analyses.length > 1 && (
          <select
            aria-label="Select analysis run"
            value={analysisDetail.id}
            onChange={(e) => {
              setSelectedAnalysisId(e.target.value);
              setSelectedFindingId(null);
            }}
            className="obsidian-input rounded-full px-3.5 py-2 text-xs font-medium"
          >
            {analyses.map((a) => (
              <option key={a.id} value={a.id}>
                {formatGenLabel(a.analysisGeneration)} · {a.newDocumentFilename}
              </option>
            ))}
          </select>
        )}
      </div>

      {error && (
        <ObsidianErrorState
          message={error}
          onRetry={() => void loadAnalysisDetail(analysisDetail.id)}
        />
      )}
      {notice && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-2xl border border-[#4ADE80]/35 bg-[#4ADE80]/10 px-4 py-3 text-xs text-[#86EFAC]"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Split Workspace */}
      <div className="grid gap-5 lg:grid-cols-[310px_minmax(0,1fr)]">
        {/* Left List */}
        <aside className="luminous-card flex flex-col gap-5 rounded-2xl p-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1">
              <h2 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#CDC2D6]">
                Potential impacts
              </h2>
              <StatusBadge tone={potentialImpacts.length > 0 ? "amber" : "emerald"}>
                {potentialImpacts.length} open
              </StatusBadge>
            </div>
            {potentialImpacts.length === 0 ? (
              <p className="rounded-xl border border-[#342E3D]/70 bg-[#120822]/70 px-3 py-4 text-xs text-[#CDC2D6]/75">
                No open potential impacts remain in this analysis.
              </p>
            ) : (
              <div className="space-y-1.5">
                {potentialImpacts.map((f) => {
                  const badge = mapFindingClassificationBadge(
                    f.impactClassification,
                    f.reviewStatus,
                  );
                  const active = selectedFinding?.id === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        setSelectedFindingId(f.id);
                        setNotice(null);
                      }}
                      className={`w-full rounded-xl border p-3 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70 ${
                        active
                          ? "border-[#8B4AE3]/70 bg-[#221437]/90 shadow-[0_0_20px_-10px_rgba(139,74,227,0.6)]"
                          : "border-[#C2A4F4]/12 bg-[#120822]/65 hover:border-[#C2A4F4]/30"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-[#F0E8FF]">
                          {f.affectedDocumentFilename}
                        </span>
                        <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                      </div>
                      <div className="mt-1.5 line-clamp-2 text-[11px] text-[#CDC2D6]/80">
                        {f.affectedDocumentEvidence[0]?.sectionHeading
                          ? `${f.affectedDocumentEvidence[0].sectionHeading} · `
                          : ""}
                        {f.affectedDocumentEvidence[0]?.verbatimQuote
                          ? `"${f.affectedDocumentEvidence[0].verbatimQuote}"`
                          : f.reason}
                      </div>
                      {f.reviewStatus === "approved" && (
                        <div className="mt-1.5 inline-flex items-center gap-1 text-[10px] font-semibold text-[#86EFAC]">
                          <CheckCircle2 className="h-3 w-3" />
                          Conflict confirmed
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {ruledOutFindings.length > 0 && (
            <div className="space-y-2 border-t border-[#342E3D]/70 pt-4">
              <h2 className="px-1 text-xs font-semibold uppercase tracking-[0.06em] text-[#CDC2D6]/75">
                Ruled out ({ruledOutFindings.length})
              </h2>
              <div className="space-y-1.5">
                {ruledOutFindings.map((f) => {
                  const active = selectedFinding?.id === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        setSelectedFindingId(f.id);
                        setNotice(null);
                      }}
                      className={`w-full rounded-xl border p-3 text-left opacity-80 transition-opacity duration-150 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70 ${
                        active
                          ? "border-[#C2A4F4]/35 bg-[#190B2E]/85 opacity-100"
                          : "border-[#342E3D]/80 bg-[#0E0A16]/75"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium text-[#CDC2D6]">
                          {f.affectedDocumentFilename}
                        </span>
                        <StatusBadge tone="muted">
                          {f.reviewStatus === "rejected" ? "Not affected" : "Ruled out"}
                        </StatusBadge>
                      </div>
                      <p className="mt-1 line-clamp-1 text-[11px] text-[#CDC2D6]/65">{f.reason}</p>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </aside>

        {/* Right Detail Panel */}
        <section className="luminous-card flex flex-col gap-5 rounded-2xl p-6">
          {!selectedFinding ? (
            <p className="py-12 text-center text-xs text-[#CDC2D6]/75">
              Select a finding from the list to inspect source evidence and decide next steps.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#342E3D]/70 pb-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl font-bold text-[#F0E8FF]">
                      {selectedFinding.affectedDocumentFilename}
                    </h2>
                    {selectedBadge && (
                      <StatusBadge tone={selectedBadge.tone} withDot>
                        {selectedBadge.label}
                      </StatusBadge>
                    )}
                    {isUncertain && <StatusBadge tone="violet">Uncertain match</StatusBadge>}
                  </div>
                  <p className="font-app-mono text-xs text-[#CDC2D6]/80">
                    {affectedEvidence?.sectionHeading ?? "Document excerpt"} · Relationship:{" "}
                    {selectedFinding.relationshipType ?? "direct"} · Status:{" "}
                    {selectedFinding.reviewStatus}
                  </p>
                </div>
                <GlassButton
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    onOpenDocument(selectedFinding.affectedDocumentId);
                  }}
                >
                  <span>Open source document</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </GlassButton>
              </div>

              {/* Side-by-side Source vs Affected Evidence */}
              <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_32px_minmax(0,1fr)] md:items-stretch">
                <div className="rounded-2xl border border-[#8B4AE3]/35 bg-[#120822]/90 p-4">
                  <div className="font-app-mono text-[11px] uppercase tracking-[0.05em] text-[#C2A4F4]">
                    Source of change
                  </div>
                  <div className="mt-1 text-xs font-semibold text-[#F0E8FF]">
                    {analysisDetail.newDocumentFilename}
                    {sourceEvidence?.sectionHeading ? ` · ${sourceEvidence.sectionHeading}` : ""}
                  </div>
                  <p className="mt-3 text-sm leading-relaxed text-[#F0E8FF]/95">
                    {sourceEvidence
                      ? highlightNumberOrPhrase(
                          sourceEvidence.verbatimQuote,
                          linkedChange?.newValue,
                          "violet",
                        )
                      : "No verbatim source excerpt recorded."}
                  </p>
                </div>

                <div className="hidden items-center justify-center md:flex" aria-hidden="true">
                  <svg viewBox="0 0 32 24" className="h-6 w-8 text-[#8B4AE3]" fill="none">
                    <path d="M2 12H28" stroke="currentColor" strokeWidth="1.75" />
                    <path d="M22 6L28 12L22 18" stroke="currentColor" strokeWidth="1.75" />
                  </svg>
                </div>

                <div className="rounded-2xl border border-[#E19E41]/35 bg-[#120822]/90 p-4">
                  <div className="font-app-mono text-[11px] uppercase tracking-[0.05em] text-[#F5C57B]">
                    Affected text
                  </div>
                  <div className="mt-1 text-xs font-semibold text-[#F0E8FF]">
                    {selectedFinding.affectedDocumentFilename}
                    {affectedEvidence?.sectionHeading
                      ? ` · ${affectedEvidence.sectionHeading}`
                      : ""}
                  </div>
                  <p className="mt-3 text-sm leading-relaxed text-[#F0E8FF]/95">
                    {affectedEvidence
                      ? highlightNumberOrPhrase(
                          affectedEvidence.verbatimQuote,
                          linkedChange?.previousValue,
                          "amber",
                        )
                      : (selectedFinding.affectedClaimStatement ?? "No verbatim excerpt recorded.")}
                  </p>
                </div>
              </div>

              {/* Why this was flagged (with distinct uncertain callout) */}
              <div
                className={`rounded-2xl border p-4 ${
                  isUncertain
                    ? "border-[#C2A4F4]/35 bg-[#8B4AE3]/12"
                    : "border-[#C2A4F4]/16 bg-[#190B2E]/60"
                }`}
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-[#F0E8FF]">
                  {isUncertain ? (
                    <HelpCircle className="h-4 w-4 text-[#C2A4F4]" />
                  ) : selectedFinding.impactClassification === "related_unaffected" ? (
                    <MinusCircle className="h-4 w-4 text-[#CDC2D6]/70" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-[#E19E41]" />
                  )}
                  <span>Why this was flagged</span>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-[#CDC2D6]">
                  {selectedFinding.reason}
                </p>
                {selectedFinding.relationshipExplanation &&
                  selectedFinding.relationshipExplanation.trim() !==
                    selectedFinding.reason.trim() && (
                    <p className="mt-1.5 text-xs text-[#CDC2D6]/80">
                      {selectedFinding.relationshipExplanation}
                    </p>
                  )}
              </div>

              {/* Depends on this — rendered strictly when real org teams/processes are present */}
              {(selectedFinding.affectedTeams.length > 0 ||
                selectedFinding.affectedProcesses.length > 0) && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-[#CDC2D6]">Depends on this</div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="rounded-full border border-[#C2A4F4]/20 bg-[#190B2E] px-3 py-1 font-medium text-[#F0E8FF]">
                      {selectedFinding.affectedDocumentFilename}
                    </span>
                    {selectedFinding.affectedProcesses.map((proc) => (
                      <span key={proc} className="inline-flex items-center gap-2">
                        <ArrowRight className="h-3.5 w-3.5 text-[#8B4AE3]" />
                        <span className="rounded-full border border-[#C2A4F4]/20 bg-[#190B2E] px-3 py-1 text-[#CDC2D6]">
                          {proc}
                        </span>
                      </span>
                    ))}
                    {selectedFinding.affectedTeams.map((team) => (
                      <span key={team} className="inline-flex items-center gap-2">
                        <ArrowRight className="h-3.5 w-3.5 text-[#8B4AE3]" />
                        <span className="rounded-full border border-[#8B4AE3]/35 bg-[#8B4AE3]/15 px-3 py-1 text-[#F0E8FF]">
                          {team}
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Actions bar — server-enforced permissions and real remediation skill eligibility */}
              <div className="space-y-3 border-t border-[#342E3D]/70 pt-4">
                <div className="flex flex-wrap items-center gap-3">
                  {selectedFinding.impactClassification === "confirmed_outdated" &&
                    selectedFinding.reviewStatus !== "rejected" && (
                      <GlassButton
                        variant="primary"
                        disabled={busy || !canRunSkill}
                        onClick={() => {
                          void handleSendToRemediation();
                        }}
                      >
                        <span>Send to Remediation</span>
                        <ArrowRight className="h-4 w-4" />
                      </GlassButton>
                    )}

                  {selectedFinding.impactClassification === "potentially_affected" &&
                    selectedFinding.reviewStatus !== "rejected" && (
                      <>
                        {selectedFinding.reviewStatus !== "approved" && (
                          <GlassButton
                            variant="primary"
                            disabled={busy || !canReviewChanges}
                            onClick={() => {
                              void handleConfirmConflict();
                            }}
                          >
                            <CheckCircle2 className="h-4 w-4" />
                            <span>Confirm conflict</span>
                          </GlassButton>
                        )}
                        <GlassButton
                          variant="secondary"
                          disabled={busy || !canRunSkill}
                          onClick={() => {
                            void handleSendToRemediation();
                          }}
                        >
                          <span>Send to Remediation (review flag)</span>
                          <ArrowRight className="h-4 w-4" />
                        </GlassButton>
                      </>
                    )}

                  {selectedFinding.reviewStatus !== "rejected" &&
                    selectedFinding.impactClassification !== "related_unaffected" && (
                      <GlassButton
                        variant="secondary"
                        disabled={busy || !canReviewChanges}
                        onClick={() => {
                          void handleMarkNotAffected();
                        }}
                      >
                        <XCircle className="h-4 w-4 text-[#CDC2D6]" />
                        <span>Mark as not affected</span>
                      </GlassButton>
                    )}
                </div>

                <div className="text-[11px] text-[#CDC2D6]/75">
                  {eligibleSkill === "update_document_section_value" &&
                    "Uses update_document_section_value skill to propose a grounded replacement. Both proposed and approved findings are eligible."}
                  {eligibleSkill === "flag_document_for_review" &&
                    "Confirm conflict records human review without inventing a correction. Send to Remediation creates a review-only flag (no replacement text)."}
                  {!eligibleSkill &&
                    "Rejected and ruled-out findings cannot be sent to Remediation."}
                  {!canRunSkill && eligibleSkill && " Your role lacks skill:run permission."}
                  {!canReviewChanges && " Your role lacks change:review permission."}
                </div>

                {/* Pager */}
                {potentialImpacts.length > 1 && activeIndex >= 0 && (
                  <div className="flex items-center justify-end gap-2 pt-2">
                    <span className="font-app-mono text-xs text-[#CDC2D6]/80">
                      {activeIndex + 1} of {potentialImpacts.length}
                    </span>
                    <GlassButton
                      variant="ghost"
                      size="sm"
                      aria-label="Previous finding"
                      disabled={activeIndex <= 0}
                      onClick={() => {
                        const prevItem = potentialImpacts[activeIndex - 1];
                        if (prevItem) setSelectedFindingId(prevItem.id);
                      }}
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </GlassButton>
                    <GlassButton
                      variant="ghost"
                      size="sm"
                      aria-label="Next finding"
                      disabled={activeIndex >= potentialImpacts.length - 1}
                      onClick={() => {
                        const nextItem = potentialImpacts[activeIndex + 1];
                        if (nextItem) setSelectedFindingId(nextItem.id);
                      }}
                    >
                      <ChevronRight className="h-4 w-4" />
                    </GlassButton>
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
