import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  GitPullRequestDraft,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { GlassButton } from "@/components/shell/GlassButton";
import {
  ObsidianEmptyState,
  ObsidianErrorState,
  ObsidianLoadingState,
} from "@/components/shell/StateNotice";
import { mapProposalStatusBadge } from "@/components/shell/badge-helpers";
import { StatusBadge } from "@/components/shell/StatusBadge";
import {
  cancelExecution,
  createExecution,
  listExecutions,
  retryExecution,
  type RemediationExecutionItem,
} from "@/lib/execution-api";
import {
  approveRemediationProposal,
  fetchRemediationProposalDetail,
  listRemediationProposals,
  markProposalManuallyApplied,
  rejectRemediationProposal,
  type RemediationProposalDetail,
  type RemediationProposalItem,
} from "@/lib/remediation-api";

type ProposalBucket = "awaiting" | "approved" | "rejected";

function classifyBucket(status: string): ProposalBucket {
  if (status === "approved" || status === "manually_applied") return "approved";
  if (
    status === "rejected" ||
    status === "stale" ||
    status === "superseded" ||
    status === "failed"
  ) {
    return "rejected";
  }
  return "awaiting";
}

function isInFlightProposal(status: string): boolean {
  return status === "queued" || status === "generating";
}

function isInFlightExecution(status: string): boolean {
  return (
    status === "requested" ||
    status === "validating" ||
    status === "queued" ||
    status === "creating_branch" ||
    status === "creating_commit" ||
    status === "creating_pull_request"
  );
}

function computeInlineDiff(originalText: string, proposedText: string) {
  let prefixLen = 0;
  const maxPrefix = Math.min(originalText.length, proposedText.length);
  while (prefixLen < maxPrefix && originalText[prefixLen] === proposedText[prefixLen]) {
    prefixLen += 1;
  }
  // Snap prefix back to word boundary for readable inline highlights
  while (prefixLen > 0 && /\w/.test(originalText[prefixLen - 1] ?? "")) {
    prefixLen -= 1;
  }
  let suffixLen = 0;
  const maxSuffix = Math.min(originalText.length - prefixLen, proposedText.length - prefixLen);
  while (
    suffixLen < maxSuffix &&
    originalText[originalText.length - 1 - suffixLen] ===
      proposedText[proposedText.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }
  while (suffixLen > 0 && /\w/.test(originalText[originalText.length - suffixLen] ?? "")) {
    suffixLen -= 1;
  }
  return {
    prefix: originalText.slice(0, prefixLen),
    removed: originalText.slice(prefixLen, originalText.length - suffixLen),
    added: proposedText.slice(prefixLen, proposedText.length - suffixLen),
    suffix: originalText.slice(originalText.length - suffixLen),
  };
}

export interface RemediationPageProps {
  currentUserId: string;
  permissions: Record<string, string[]>;
  initialProposalId?: string | null;
  onDataChanged: () => void;
  onViewInImpactAnalysis: (findingId: string) => void;
}

export function RemediationPage({
  currentUserId,
  permissions,
  initialProposalId,
  onDataChanged,
  onViewInImpactAnalysis,
}: RemediationPageProps) {
  const [items, setItems] = useState<RemediationProposalItem[]>([]);
  const [bucket, setBucket] = useState<ProposalBucket>("awaiting");
  const [selectedId, setSelectedId] = useState<string | null>(initialProposalId ?? null);
  const [detail, setDetail] = useState<RemediationProposalDetail | null>(null);
  const [executions, setExecutions] = useState<RemediationExecutionItem[]>([]);
  const [diffView, setDiffView] = useState<"inline" | "side_by_side">("inline");
  const [decisionNote, setDecisionNote] = useState("");
  const [showExecuteForm, setShowExecuteForm] = useState(false);
  const [repoOwner, setRepoOwner] = useState("");
  const [repoName, setRepoName] = useState("");
  const [targetBranch, setTargetBranch] = useState("main");
  const [targetFilePath, setTargetFilePath] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canApprove = Boolean(permissions.proposal?.includes("approve"));
  const canReject = Boolean(permissions.proposal?.includes("reject"));
  const canApply = Boolean(permissions.proposal?.includes("apply"));
  const canExecute = Boolean(permissions.execution?.includes("run"));

  const loadList = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await listRemediationProposals(undefined, signal);
        if (signal?.aborted) return;
        setItems(res.items);
        if (initialProposalId) {
          const matched = res.items.find((p) => p.id === initialProposalId);
          if (matched) {
            setBucket(classifyBucket(matched.status));
            setSelectedId(matched.id);
          }
        }
        setError(null);
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : "Failed to load remediation proposals");
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [initialProposalId],
  );

  const loadDetail = useCallback(async (id: string, signal?: AbortSignal) => {
    try {
      const res = await fetchRemediationProposalDetail(id, signal);
      if (!signal?.aborted) setDetail(res);
    } catch (err: unknown) {
      if (!signal?.aborted) {
        setError(err instanceof Error ? err.message : "Failed to load proposal details");
      }
    }
  }, []);

  const loadExecutions = useCallback(async (proposalId: string, signal?: AbortSignal) => {
    try {
      const res = await listExecutions({ proposalId }, signal);
      if (!signal?.aborted) setExecutions(Array.isArray(res.items) ? res.items : []);
    } catch {
      if (!signal?.aborted) setExecutions([]);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadList(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadList]);

  // Poll queued/generating proposals automatically
  useEffect(() => {
    if (!items.some((p) => isInFlightProposal(p.status))) return;
    const timer = setInterval(() => {
      void loadList();
      if (selectedId) void loadDetail(selectedId);
    }, 2000);
    return () => {
      clearInterval(timer);
    };
  }, [items, selectedId, loadList, loadDetail]);

  const grouped = useMemo(() => {
    const buckets: Record<ProposalBucket, RemediationProposalItem[]> = {
      awaiting: [],
      approved: [],
      rejected: [],
    };
    for (const p of items) {
      buckets[classifyBucket(p.status)].push(p);
    }
    return buckets;
  }, [items]);

  const visibleItems = grouped[bucket];

  useEffect(() => {
    if (!visibleItems.some((p) => p.id === selectedId)) {
      setSelectedId(visibleItems[0]?.id ?? null);
    }
  }, [visibleItems, selectedId]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setExecutions([]);
      setShowExecuteForm(false);
      return;
    }
    const controller = new AbortController();
    void loadDetail(selectedId, controller.signal);
    void loadExecutions(selectedId, controller.signal);
    return () => {
      controller.abort();
    };
  }, [selectedId, loadDetail, loadExecutions]);

  useEffect(() => {
    if (!selectedId || !executions.some((ex) => isInFlightExecution(ex.executionStatus))) return;
    const timer = setInterval(() => {
      void loadExecutions(selectedId);
    }, 2000);
    return () => {
      clearInterval(timer);
    };
  }, [selectedId, executions, loadExecutions]);

  const handleApprove = async () => {
    if (!detail?.proposal.contentHash) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await approveRemediationProposal(
        detail.proposal.id,
        detail.proposal.contentHash,
        decisionNote.trim() || undefined,
      );
      setDetail(updated);
      setDecisionNote("");
      setBucket("approved");
      // The inline emerald banner inside the approved detail card displays the confirmation message.
      setNotice(null);
      await loadList();
      onDataChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Approval failed");
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    if (!detail) return;
    const note = decisionNote.trim();
    if (!note) {
      setError("Please provide a decision note explaining why this proposal is rejected.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await rejectRemediationProposal(
        detail.proposal.id,
        note,
        detail.proposal.contentHash ?? undefined,
      );
      setDetail(updated);
      setDecisionNote("");
      setBucket("rejected");
      setNotice("Proposal rejected and recorded in decision history.");
      await loadList();
      onDataChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Rejection failed");
    } finally {
      setBusy(false);
    }
  };

  const handleMarkApplied = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await markProposalManuallyApplied(
        detail.proposal.id,
        decisionNote.trim() || undefined,
      );
      setDetail(updated);
      setDecisionNote("");
      setNotice("Proposal marked as manually applied.");
      await loadList();
      onDataChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to mark proposal manually applied");
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmExecute = async () => {
    if (!detail?.proposal.contentHash) return;
    if (!repoOwner.trim() || !repoName.trim() || !targetBranch.trim() || !targetFilePath.trim()) {
      setError(
        "Repository owner, repository name, target branch, and target file path are required.",
      );
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await createExecution({
        proposalId: detail.proposal.id,
        expectedContentHash: detail.proposal.contentHash,
        repositoryOwner: repoOwner.trim(),
        repositoryName: repoName.trim(),
        targetBranch: targetBranch.trim(),
        targetFilePath: targetFilePath.trim(),
        confirmDraftPullRequest: true,
      });
      setShowExecuteForm(false);
      setNotice(
        res.reused
          ? `Reused existing execution (${res.execution.executionStatus.replace(/_/g, " ")}).`
          : "Draft pull request execution queued. A new branch will be created without auto-merging.",
      );
      await loadExecutions(detail.proposal.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "GitHub execution failed");
    } finally {
      setBusy(false);
    }
  };

  const handleRetryExecution = async (executionId: string) => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      await retryExecution(executionId);
      setNotice("Execution re-queued for safe reconciliation and retry.");
      await loadExecutions(detail.proposal.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Retry failed");
    } finally {
      setBusy(false);
    }
  };

  const handleCancelExecution = async (executionId: string) => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      await cancelExecution(executionId, "Cancelled from Remediation page");
      setNotice("Execution cancelled.");
      await loadExecutions(detail.proposal.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Cancel failed");
    } finally {
      setBusy(false);
    }
  };

  if (loading && items.length === 0) {
    return <ObsidianLoadingState label="Loading remediation proposals..." />;
  }

  const awaitingCount = grouped.awaiting.length;
  const isSelfProposal = Boolean(detail && detail.proposal.requestedByUserId === currentUserId);
  const diffParts =
    detail?.proposal.originalText && detail.proposal.proposedText
      ? computeInlineDiff(detail.proposal.originalText, detail.proposal.proposedText)
      : null;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-[28px] font-bold tracking-[-0.5px] text-[#F0E8FF]">Remediation</h1>
          <p className="text-sm text-[#CDC2D6]">
            {awaitingCount === 0
              ? "No proposals await your decision."
              : `${String(awaitingCount)} ${awaitingCount === 1 ? "proposal awaits" : "proposals await"} your decision.`}
          </p>
        </div>
        <GlassButton
          variant="secondary"
          size="sm"
          onClick={() => {
            void loadList();
            if (selectedId) {
              void loadDetail(selectedId);
              void loadExecutions(selectedId);
            }
          }}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Refresh</span>
        </GlassButton>
      </div>

      {/* Tabs */}
      <div
        className="flex flex-wrap items-center gap-2"
        role="tablist"
        aria-label="Proposal status"
      >
        {(
          [
            { id: "awaiting", label: `Awaiting review (${String(grouped.awaiting.length)})` },
            { id: "approved", label: `Approved (${String(grouped.approved.length)})` },
            { id: "rejected", label: `Rejected (${String(grouped.rejected.length)})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={bucket === tab.id}
            onClick={() => {
              setBucket(tab.id);
              setNotice(null);
            }}
            className={`rounded-full border px-4 py-1.5 text-xs font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70 ${
              bucket === tab.id
                ? "border-[#C2A4F4]/40 bg-[#8B4AE3]/25 text-[#F0E8FF]"
                : "border-[#342E3D] bg-[#120822]/75 text-[#CDC2D6] hover:border-[#C2A4F4]/25 hover:text-[#F0E8FF]"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {error && (
        <ObsidianErrorState
          title="Remediation action failed"
          message={error}
          onRetry={() => {
            setError(null);
            void loadList();
          }}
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

      {visibleItems.length === 0 ? (
        <ObsidianEmptyState
          title={
            bucket === "awaiting"
              ? "No proposals awaiting review"
              : bucket === "approved"
                ? "No approved proposals yet"
                : "No rejected proposals"
          }
          description="Send a confirmed outdated or potentially affected finding from Impact Analysis to create a validated remediation proposal."
        />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[310px_minmax(0,1fr)]">
          {/* Proposal list */}
          <aside className="luminous-card space-y-2 rounded-2xl p-4">
            <div className="flex items-center justify-between px-1 pb-1">
              <h2 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#CDC2D6]">
                Proposals
              </h2>
              <span className="font-app-mono text-[11px] text-[#CDC2D6]/70">
                {visibleItems.length} shown
              </span>
            </div>
            {visibleItems.map((p) => {
              const badge = mapProposalStatusBadge(p.status);
              const active = selectedId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(p.id);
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
                      {p.evidenceSnapshot.targetDocumentFilename}
                    </span>
                    <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                  </div>
                  <div className="mt-1 font-app-mono text-[11px] text-[#CDC2D6]/75">
                    v{p.version}
                    {p.evidenceSnapshot.targetSectionHeading
                      ? ` · ${p.evidenceSnapshot.targetSectionHeading}`
                      : ""}
                  </div>
                  {p.requestedByUserId === currentUserId && p.status === "proposed" && (
                    <div className="mt-1.5 text-[10px] text-[#F5C57B]">
                      Requested by you — peer review required
                    </div>
                  )}
                </button>
              );
            })}
          </aside>

          {/* Detail Pane */}
          <section className="luminous-card flex flex-col gap-5 rounded-2xl p-6">
            {!detail ? (
              <ObsidianLoadingState label="Loading proposal details..." />
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#342E3D]/70 pb-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-xl font-bold text-[#F0E8FF]">
                        {detail.proposal.evidenceSnapshot.targetDocumentFilename}
                      </h2>
                      <StatusBadge
                        tone={mapProposalStatusBadge(detail.proposal.status).tone}
                        withDot
                      >
                        {mapProposalStatusBadge(detail.proposal.status).label}
                      </StatusBadge>
                    </div>
                    <p className="font-app-mono text-xs text-[#CDC2D6]/80">
                      Proposal v{detail.proposal.version} · {detail.proposal.skillId} · Doc v
                      {detail.proposal.targetDocumentVersion}
                    </p>
                    {detail.proposal.contentHash && (
                      <p className="break-all font-app-mono text-[11px] text-[#CDC2D6]/60">
                        SHA-256: {detail.proposal.contentHash}
                      </p>
                    )}
                  </div>
                  <GlassButton
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      onViewInImpactAnalysis(detail.proposal.findingId);
                    }}
                  >
                    <span>View in Impact Analysis</span>
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </GlassButton>
                </div>

                {/* Post-approval explicit confirmation */}
                {detail.proposal.status === "approved" && (
                  <div className="flex items-center gap-2.5 rounded-2xl border border-[#4ADE80]/35 bg-[#4ADE80]/10 px-4 py-3 text-xs font-medium text-[#86EFAC]">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>Approval recorded. The source document has not been edited.</span>
                  </div>
                )}

                {/* Proposed Change Diff (Inline / Side by side) */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#CDC2D6]">
                      Proposed change
                    </h3>
                    {diffParts && (
                      <div className="inline-flex rounded-full border border-[#342E3D] bg-[#120822] p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => {
                            setDiffView("inline");
                          }}
                          className={`rounded-full px-3 py-1 font-semibold transition-colors ${
                            diffView === "inline"
                              ? "bg-[#8B4AE3]/35 text-[#F0E8FF]"
                              : "text-[#CDC2D6]/75 hover:text-[#F0E8FF]"
                          }`}
                        >
                          Inline
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDiffView("side_by_side");
                          }}
                          className={`rounded-full px-3 py-1 font-semibold transition-colors ${
                            diffView === "side_by_side"
                              ? "bg-[#8B4AE3]/35 text-[#F0E8FF]"
                              : "text-[#CDC2D6]/75 hover:text-[#F0E8FF]"
                          }`}
                        >
                          Side by side
                        </button>
                      </div>
                    )}
                  </div>

                  {diffParts ? (
                    diffView === "inline" ? (
                      <div className="rounded-2xl border border-[#C2A4F4]/16 bg-[#120822]/90 p-4 text-sm leading-relaxed text-[#F0E8FF]">
                        <span>{diffParts.prefix}</span>
                        {diffParts.removed && (
                          <del className="mx-0.5 rounded bg-[#E19E41]/20 px-1.5 py-0.5 font-app-mono text-[#FFD591] line-through">
                            {diffParts.removed}
                          </del>
                        )}
                        {diffParts.added && (
                          <ins className="mx-0.5 rounded bg-[#8B4AE3]/30 px-1.5 py-0.5 font-app-mono text-[#F0E8FF] no-underline shadow-[0_0_12px_-3px_rgba(139,74,227,0.75)]">
                            {diffParts.added}
                          </ins>
                        )}
                        <span>{diffParts.suffix}</span>
                      </div>
                    ) : (
                      <div className="grid gap-3 md:grid-cols-2">
                        <div className="rounded-2xl border border-[#E19E41]/30 bg-[#120822]/90 p-4">
                          <div className="mb-2 font-app-mono text-[11px] uppercase text-[#F5C57B]">
                            Current
                          </div>
                          <p className="text-sm leading-relaxed text-[#F0E8FF]">
                            {detail.proposal.originalText}
                          </p>
                        </div>
                        <div className="rounded-2xl border border-[#8B4AE3]/40 bg-[#120822]/90 p-4">
                          <div className="mb-2 font-app-mono text-[11px] uppercase text-[#C2A4F4]">
                            Proposed
                          </div>
                          <p className="text-sm leading-relaxed text-[#F0E8FF]">
                            {detail.proposal.proposedText}
                          </p>
                        </div>
                      </div>
                    )
                  ) : (
                    <div className="rounded-2xl border border-[#C2A4F4]/18 bg-[#120822]/85 p-4 text-xs leading-relaxed text-[#CDC2D6]">
                      <div className="font-semibold text-[#F0E8FF]">
                        {isInFlightProposal(detail.proposal.status)
                          ? "Generating proposal..."
                          : "Review flag only — no authoritative replacement proposed"}
                      </div>
                      {detail.proposal.recommendedReview && (
                        <p className="mt-1.5">{detail.proposal.recommendedReview}</p>
                      )}
                      {detail.proposal.rationale && (
                        <p className="mt-1.5 text-[#CDC2D6]/80">{detail.proposal.rationale}</p>
                      )}
                    </div>
                  )}
                </div>

                {/* Evidence */}
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#CDC2D6]">
                    Evidence
                  </h3>
                  <div className="grid gap-3 md:grid-cols-2">
                    <div className="rounded-xl border border-[#C2A4F4]/14 bg-[#190B2E]/55 p-3.5 text-xs">
                      <div className="font-app-mono text-[10px] uppercase text-[#C2A4F4]">
                        Updated policy evidence
                      </div>
                      <p className="mt-1.5 text-[#F0E8FF]/90">
                        {detail.proposal.evidenceSnapshot.updatedPolicyQuotes[0]
                          ? `"${detail.proposal.evidenceSnapshot.updatedPolicyQuotes[0]}"`
                          : "None captured"}
                      </p>
                    </div>
                    <div className="rounded-xl border border-[#C2A4F4]/14 bg-[#190B2E]/55 p-3.5 text-xs">
                      <div className="font-app-mono text-[10px] uppercase text-[#F5C57B]">
                        {detail.proposal.evidenceSnapshot.targetDocumentFilename}
                      </div>
                      <p className="mt-1.5 text-[#F0E8FF]/90">
                        {detail.proposal.evidenceSnapshot.affectedDocumentQuotes[0]
                          ? `"${detail.proposal.evidenceSnapshot.affectedDocumentQuotes[0]}"`
                          : "None captured"}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Validation Checks */}
                {detail.proposal.validationResults.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#CDC2D6]">
                      Checks
                    </h3>
                    <ul className="space-y-1.5">
                      {detail.proposal.validationResults.map((check) => (
                        <li
                          key={check.validator}
                          className="flex items-start gap-2.5 rounded-xl border border-[#C2A4F4]/12 bg-[#120822]/70 px-3 py-2 text-xs"
                        >
                          {check.status === "passed" ? (
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#4ADE80]" />
                          ) : (
                            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#E19E41]" />
                          )}
                          <span className="text-[#CDC2D6]">
                            <strong className="font-semibold text-[#F0E8FF]">
                              {check.validator.replace(/_/g, " ")}:
                            </strong>{" "}
                            {check.message}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Decision History Timeline */}
                {detail.events.length > 0 && (
                  <div className="space-y-2 border-t border-[#342E3D]/70 pt-4">
                    <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#CDC2D6]">
                      Decision history
                    </h3>
                    <ol className="space-y-2">
                      {detail.events.map((ev) => (
                        <li
                          key={ev.id}
                          className="flex flex-wrap items-baseline justify-between gap-2 rounded-xl border border-[#342E3D]/70 bg-[#120822]/60 px-3 py-2 text-xs"
                        >
                          <div className="space-y-0.5">
                            <span className="font-semibold text-[#F0E8FF]">
                              {ev.eventType.replace(/_/g, " ")}
                            </span>{" "}
                            <span className="text-[#CDC2D6]/75">by {ev.actorIdentity}</span>
                            {ev.note && (
                              <div className="text-[11px] text-[#CDC2D6]/85">
                                &ldquo;{ev.note}&rdquo;
                              </div>
                            )}
                          </div>
                          <span className="font-app-mono text-[10px] text-[#CDC2D6]/60">
                            {new Date(ev.createdAt).toLocaleString()}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {/* Decision Controls */}
                {bucket === "awaiting" && (
                  <div className="space-y-3 border-t border-[#342E3D]/70 pt-4">
                    <input
                      type="text"
                      placeholder="Optional decision note (required to reject)"
                      value={decisionNote}
                      onChange={(e) => {
                        setDecisionNote(e.target.value);
                      }}
                      className="obsidian-input w-full rounded-xl px-3.5 py-2.5 text-xs"
                    />
                    <p className="text-[11px] text-[#CDC2D6]/75">
                      Approving records your decision. It does not edit the source document.
                    </p>
                    {isSelfProposal && (
                      <div
                        role="alert"
                        className="flex items-start gap-2 rounded-xl border border-[#E19E41]/40 bg-[#E19E41]/10 px-3.5 py-2.5 text-xs text-[#F5C57B]"
                      >
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>
                          You requested this proposal. A different reviewer must approve it
                          (self-approval is disabled).
                        </span>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2.5">
                      <GlassButton
                        variant="danger"
                        disabled={
                          busy ||
                          !canReject ||
                          (detail.proposal.status !== "proposed" &&
                            detail.proposal.status !== "validation_failed")
                        }
                        onClick={() => {
                          void handleReject();
                        }}
                      >
                        <XCircle className="h-4 w-4" />
                        <span>Reject</span>
                      </GlassButton>
                      <GlassButton
                        variant="primary"
                        disabled={
                          busy ||
                          !canApprove ||
                          isSelfProposal ||
                          detail.proposal.status !== "proposed" ||
                          detail.proposal.validationStatus !== "passed"
                        }
                        onClick={() => {
                          void handleApprove();
                        }}
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        <span>Approve</span>
                      </GlassButton>
                    </div>
                  </div>
                )}

                {/* Approved Actions: Phase 11 GitHub Execution & Manual Application */}
                {detail.proposal.status === "approved" && (
                  <div className="space-y-3 border-t border-[#342E3D]/70 pt-4">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <GlassButton
                        variant="primary"
                        disabled={
                          busy ||
                          !canExecute ||
                          detail.proposal.skillId !== "update_document_section_value" ||
                          !detail.proposal.contentHash
                        }
                        onClick={() => {
                          if (!showExecuteForm && !targetFilePath) {
                            setTargetFilePath(
                              detail.proposal.evidenceSnapshot.targetDocumentFilename,
                            );
                          }
                          setShowExecuteForm((prev) => !prev);
                        }}
                      >
                        <GitPullRequestDraft className="h-4 w-4" />
                        <span>Execute through GitHub</span>
                      </GlassButton>
                      <GlassButton
                        variant="secondary"
                        disabled={busy || !canApply}
                        onClick={() => {
                          void handleMarkApplied();
                        }}
                      >
                        <ClipboardCheck className="h-4 w-4" />
                        <span>Mark Manually Applied</span>
                      </GlassButton>
                    </div>
                    {!canExecute && (
                      <p className="text-[11px] text-[#CDC2D6]/70">
                        GitHub draft PR execution requires execution:run permission.
                      </p>
                    )}

                    {showExecuteForm && detail.proposal.contentHash && (
                      <div className="space-y-3 rounded-2xl border border-[#8B4AE3]/40 bg-[#120822]/90 p-4">
                        <div className="text-xs font-semibold text-[#F0E8FF]">
                          Confirm Governed GitHub Draft Pull Request Execution
                        </div>
                        <p className="text-[11px] text-[#CDC2D6]/80">
                          Creates a dedicated branch and draft pull request only. Never pushes
                          directly to the base branch or auto-merges.
                        </p>
                        <div className="grid gap-2.5 sm:grid-cols-2">
                          <input
                            type="text"
                            placeholder="Repository owner (e.g. acme-org)"
                            value={repoOwner}
                            onChange={(e) => {
                              setRepoOwner(e.target.value);
                            }}
                            className="obsidian-input rounded-xl px-3 py-2 text-xs"
                          />
                          <input
                            type="text"
                            placeholder="Repository name (e.g. policies)"
                            value={repoName}
                            onChange={(e) => {
                              setRepoName(e.target.value);
                            }}
                            className="obsidian-input rounded-xl px-3 py-2 text-xs"
                          />
                          <input
                            type="text"
                            placeholder="Target branch (e.g. main)"
                            value={targetBranch}
                            onChange={(e) => {
                              setTargetBranch(e.target.value);
                            }}
                            className="obsidian-input rounded-xl px-3 py-2 text-xs"
                          />
                          <input
                            type="text"
                            placeholder="Target file path (.md, .markdown, .txt)"
                            value={targetFilePath}
                            onChange={(e) => {
                              setTargetFilePath(e.target.value);
                            }}
                            className="obsidian-input rounded-xl px-3 py-2 text-xs"
                          />
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <GlassButton
                            variant="primary"
                            size="sm"
                            disabled={busy}
                            onClick={() => {
                              void handleConfirmExecute();
                            }}
                          >
                            <GitPullRequestDraft className="h-3.5 w-3.5" />
                            <span>Confirm Draft Pull Request</span>
                          </GlassButton>
                          <GlassButton
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            onClick={() => {
                              setShowExecuteForm(false);
                            }}
                          >
                            Cancel
                          </GlassButton>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {executions.length > 0 && (
                  <div className="space-y-2 border-t border-[#342E3D]/70 pt-4">
                    <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#CDC2D6]">
                      GitHub Executions ({executions.length})
                    </h3>
                    {executions.map((ex) => (
                      <div
                        key={ex.id}
                        className="space-y-1.5 rounded-xl border border-[#C2A4F4]/16 bg-[#120822]/85 p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-[#F0E8FF]">
                            {ex.repositoryOwner}/{ex.repositoryName} → {ex.targetFilePath}
                          </span>
                          <StatusBadge
                            tone={
                              ex.executionStatus === "completed"
                                ? "emerald"
                                : ex.executionStatus === "failed"
                                  ? "red"
                                  : "amber"
                            }
                          >
                            {ex.executionStatus.replace(/_/g, " ")}
                          </StatusBadge>
                        </div>
                        {ex.githubPullRequestUrl && ex.githubPullRequestNumber !== null && (
                          <a
                            href={ex.githubPullRequestUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-semibold text-[#C2A4F4] hover:underline"
                          >
                            Draft PR #{ex.githubPullRequestNumber}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                        {ex.failureCode && (
                          <p className="text-[11px] text-[#FFA19B]">
                            [{ex.failureCode}] {ex.failureMessage ?? "Execution failed"}
                          </p>
                        )}
                        {canExecute &&
                          (ex.executionStatus === "failed" ||
                            ex.executionStatus === "needs_review") && (
                            <div className="flex gap-2 pt-1">
                              <GlassButton
                                variant="secondary"
                                size="sm"
                                disabled={busy}
                                onClick={() => {
                                  void handleRetryExecution(ex.id);
                                }}
                              >
                                <RotateCcw className="h-3 w-3" />
                                Retry / Reconcile
                              </GlassButton>
                              <GlassButton
                                variant="ghost"
                                size="sm"
                                disabled={busy}
                                onClick={() => {
                                  void handleCancelExecution(ex.id);
                                }}
                              >
                                Cancel
                              </GlassButton>
                            </div>
                          )}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
