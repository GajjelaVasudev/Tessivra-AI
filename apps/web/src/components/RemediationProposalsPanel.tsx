import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  FileDiff,
  GitPullRequestDraft,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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

function statusBadgeVariant(status: string): "success" | "destructive" | "warning" | "secondary" {
  if (
    status === "approved" ||
    status === "manually_applied" ||
    status === "passed" ||
    status === "completed"
  ) {
    return "success";
  }
  if (status === "rejected" || status === "validation_failed" || status === "failed") {
    return "destructive";
  }
  if (
    status === "stale" ||
    status === "superseded" ||
    status === "flagged" ||
    status === "proposed" ||
    status === "needs_review" ||
    status === "creating_branch" ||
    status === "creating_commit" ||
    status === "creating_pull_request"
  ) {
    return "warning";
  }
  return "secondary";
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

export interface RemediationPermissions {
  canApprove: boolean;
  canReject: boolean;
  canApply: boolean;
  canExecute?: boolean;
}

export function RemediationProposalsPanel({
  refreshKey = 0,
  permissions = { canApprove: false, canReject: false, canApply: false, canExecute: false },
}: {
  refreshKey?: number;
  permissions?: RemediationPermissions;
}) {
  const [items, setItems] = useState<RemediationProposalItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<RemediationProposalDetail | null>(null);
  const [executions, setExecutions] = useState<RemediationExecutionItem[]>([]);
  const [showExecuteForm, setShowExecuteForm] = useState(false);
  const [repoOwner, setRepoOwner] = useState("");
  const [repoName, setRepoName] = useState("");
  const [targetBranch, setTargetBranch] = useState("main");
  const [targetFilePath, setTargetFilePath] = useState("");
  const [decisionNote, setDecisionNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadList = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await listRemediationProposals(undefined, signal);
      if (!signal?.aborted) setItems(res.items);
    } catch (err: unknown) {
      if (!signal?.aborted) {
        setError(err instanceof Error ? err.message : "Failed to load remediation proposals");
      }
    }
  }, []);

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
      // Execution history is best-effort if user lacks execution.read or endpoint is unavailable
      if (!signal?.aborted) setExecutions([]);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadList(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadList, refreshKey]);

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
    if (!selectedId || !executions.some((ex) => isInFlightExecution(ex.executionStatus))) {
      return;
    }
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
      setNotice(
        "Proposal approved (hash-bound). No external source document was automatically modified.",
      );
      await loadList();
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
      setError("Please enter a rejection reason before rejecting.");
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
      setNotice("Proposal rejected and recorded in audit history.");
      await loadList();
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
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to mark proposal manually applied");
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmExecute = async () => {
    if (!detail?.proposal.contentHash) return;
    if (!repoOwner.trim() || !repoName.trim() || !targetBranch.trim() || !targetFilePath.trim()) {
      setError("Repository owner, repository name, target branch, and file path are required.");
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
      setError(err instanceof Error ? err.message : "Execution request failed");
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
      await cancelExecution(executionId, "Cancelled by user from Remediation Proposals panel");
      setNotice("Execution cancelled.");
      await loadExecutions(detail.proposal.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Cancel failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileDiff className="h-4 w-4 text-primary" />
              Remediation Proposals ({items.length})
            </CardTitle>
            <CardDescription>
              Proposal-first workflow: AI suggests, validators verify, humans approve exact SHA-256
              content hashes. Approvals never auto-modify external documents.
            </CardDescription>
          </div>
          <Button
            variant="outline"
            onClick={() => {
              void loadList();
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <div className="flex items-center gap-2 rounded border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div className="flex items-center gap-2 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{notice}</span>
          </div>
        )}

        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No remediation proposals yet. Select &ldquo;Propose Remediation&rdquo; on a confirmed
            outdated or potentially affected finding.
          </p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {items.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setSelectedId(p.id);
                }}
                className={`rounded border p-3 text-left text-xs transition hover:bg-muted/40 ${
                  selectedId === p.id ? "border-primary bg-muted/30" : "border-border"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="font-medium">
                    {p.evidenceSnapshot.targetDocumentFilename} (v{p.version})
                  </span>
                  <Badge variant={statusBadgeVariant(p.status)}>
                    {p.status.replace(/_/g, " ")}
                  </Badge>
                </div>
                <div className="mt-1 text-muted-foreground">
                  {p.skillId.replace(/_/g, " ")} · validation: {p.validationStatus}
                </div>
              </button>
            ))}
          </div>
        )}

        {detail && (
          <div className="space-y-4 rounded-md border border-border bg-muted/10 p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold">
                  {detail.proposal.evidenceSnapshot.targetDocumentFilename} — Proposal v
                  {detail.proposal.version}
                </div>
                <div className="text-muted-foreground">
                  Skill: {detail.proposal.skillId} v{detail.proposal.skillVersion} · Target doc v
                  {detail.proposal.targetDocumentVersion} · Prompt {detail.proposal.promptVersion}
                </div>
              </div>
              <div className="flex gap-1.5">
                <Badge variant={statusBadgeVariant(detail.proposal.status)}>
                  {detail.proposal.status.replace(/_/g, " ")}
                </Badge>
                <Badge variant={statusBadgeVariant(detail.proposal.validationStatus)}>
                  validation: {detail.proposal.validationStatus}
                </Badge>
              </div>
            </div>

            {detail.proposal.contentHash && (
              <div className="font-mono text-[11px] text-muted-foreground">
                SHA-256 content hash: {detail.proposal.contentHash}
              </div>
            )}

            <div className="space-y-1">
              <div className="font-medium">Rationale</div>
              <p className="text-muted-foreground">{detail.proposal.rationale}</p>
            </div>

            {detail.proposal.recommendedReview && (
              <div className="space-y-1">
                <div className="font-medium">Recommended Human Review</div>
                <p className="text-muted-foreground">{detail.proposal.recommendedReview}</p>
              </div>
            )}

            {detail.proposal.originalText !== null && (
              <div className="grid gap-3 md:grid-cols-2">
                <div className="rounded border border-border bg-background p-2.5">
                  <div className="mb-1 font-medium">Original Text</div>
                  <pre className="whitespace-pre-wrap font-sans text-xs text-muted-foreground">
                    {detail.proposal.originalText}
                  </pre>
                </div>
                <div className="rounded border border-border bg-background p-2.5">
                  <div className="mb-1 font-medium">
                    {detail.proposal.proposedText !== null
                      ? "Proposed Replacement"
                      : "No Authoritative Replacement (Review Only)"}
                  </div>
                  <pre className="whitespace-pre-wrap font-sans text-xs text-muted-foreground">
                    {detail.proposal.proposedText ??
                      "Review flag only — human decides final wording."}
                  </pre>
                </div>
              </div>
            )}

            <div className="space-y-1">
              <div className="font-medium">Validation Checklist</div>
              <div className="space-y-1">
                {detail.proposal.validationResults.map((v) => (
                  <div key={v.validator} className="flex items-start gap-2">
                    <Badge variant={statusBadgeVariant(v.status)}>{v.status}</Badge>
                    <span>
                      <strong className="font-medium">{v.validator}:</strong> {v.message}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-2 border-t border-border pt-3">
              <input
                type="text"
                placeholder="Decision note (required to reject; optional to approve or mark applied)..."
                value={decisionNote}
                onChange={(e) => {
                  setDecisionNote(e.target.value);
                }}
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-xs"
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={
                    busy ||
                    !permissions.canApprove ||
                    detail.proposal.status !== "proposed" ||
                    detail.proposal.validationStatus !== "passed"
                  }
                  onClick={() => {
                    void handleApprove();
                  }}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Approve (Hash-Bound)
                </Button>
                <Button
                  variant="outline"
                  disabled={
                    busy ||
                    !permissions.canReject ||
                    (detail.proposal.status !== "proposed" &&
                      detail.proposal.status !== "validation_failed")
                  }
                  onClick={() => {
                    void handleReject();
                  }}
                >
                  <XCircle className="h-3.5 w-3.5 text-destructive" />
                  Reject
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || !permissions.canApply || detail.proposal.status !== "approved"}
                  onClick={() => {
                    void handleMarkApplied();
                  }}
                >
                  <ClipboardCheck className="h-3.5 w-3.5" />
                  Mark Manually Applied
                </Button>
                <Button
                  variant="outline"
                  disabled={
                    busy ||
                    !permissions.canExecute ||
                    detail.proposal.status !== "approved" ||
                    detail.proposal.skillId !== "update_document_section_value" ||
                    !detail.proposal.contentHash
                  }
                  onClick={() => {
                    if (!showExecuteForm && !targetFilePath) {
                      setTargetFilePath(detail.proposal.evidenceSnapshot.targetDocumentFilename);
                    }
                    setShowExecuteForm((prev) => !prev);
                  }}
                >
                  <GitPullRequestDraft className="h-3.5 w-3.5" />
                  Execute through GitHub
                </Button>
              </div>
            </div>

            {showExecuteForm && detail.proposal.contentHash && (
              <div className="space-y-3 rounded-md border border-primary/40 bg-background p-3">
                <div className="text-xs font-semibold">
                  Confirm Governed GitHub Draft Pull Request Execution
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Creates a dedicated branch and <strong>draft pull request</strong> only. Never
                  pushes directly to the target branch, modifies workflow files, or auto-merges.
                </p>
                <div className="font-mono text-[10px] text-muted-foreground">
                  Proposal: {detail.proposal.id} · Approved Hash: {detail.proposal.contentHash}
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    placeholder="Repository owner (e.g. acme-org)"
                    value={repoOwner}
                    onChange={(e) => {
                      setRepoOwner(e.target.value);
                    }}
                    className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
                  />
                  <input
                    type="text"
                    placeholder="Repository name (e.g. company-policies)"
                    value={repoName}
                    onChange={(e) => {
                      setRepoName(e.target.value);
                    }}
                    className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
                  />
                  <input
                    type="text"
                    placeholder="Target branch (e.g. main)"
                    value={targetBranch}
                    onChange={(e) => {
                      setTargetBranch(e.target.value);
                    }}
                    className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
                  />
                  <input
                    type="text"
                    placeholder="Target file path (.md, .markdown, .txt)"
                    value={targetFilePath}
                    onChange={(e) => {
                      setTargetFilePath(e.target.value);
                    }}
                    className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={busy}
                    onClick={() => {
                      void handleConfirmExecute();
                    }}
                  >
                    <GitPullRequestDraft className="h-3.5 w-3.5" />
                    Confirm Draft Pull Request
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setShowExecuteForm(false);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {executions.length > 0 && (
              <div className="space-y-2 border-t border-border pt-2">
                <div className="font-medium text-foreground">
                  GitHub Executions ({executions.length})
                </div>
                {executions.map((ex) => (
                  <div
                    key={ex.id}
                    className="space-y-1.5 rounded border border-border bg-background p-2.5 text-[11px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">
                        {ex.repositoryOwner}/{ex.repositoryName} → {ex.targetFilePath} (base:{" "}
                        {ex.targetBranch})
                      </span>
                      <Badge variant={statusBadgeVariant(ex.executionStatus)}>
                        {ex.executionStatus.replace(/_/g, " ")}
                      </Badge>
                    </div>
                    {ex.githubBranch && (
                      <div className="font-mono text-[10px] text-muted-foreground">
                        Branch: {ex.githubBranch}
                        {ex.githubCommitSha ? ` · Commit: ${ex.githubCommitSha.slice(0, 10)}` : ""}
                      </div>
                    )}
                    {ex.githubPullRequestUrl && ex.githubPullRequestNumber !== null && (
                      <a
                        href={ex.githubPullRequestUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-primary underline"
                      >
                        Draft PR #{ex.githubPullRequestNumber}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {ex.failureCode && (
                      <div className="text-destructive">
                        [{ex.failureCode}] {ex.failureMessage ?? "Execution failed"}
                      </div>
                    )}
                    {permissions.canExecute &&
                      (ex.executionStatus === "failed" ||
                        ex.executionStatus === "needs_review") && (
                        <div className="flex gap-2 pt-1">
                          <Button
                            variant="outline"
                            disabled={busy}
                            onClick={() => {
                              void handleRetryExecution(ex.id);
                            }}
                          >
                            <RotateCcw className="h-3 w-3" />
                            Retry / Reconcile
                          </Button>
                          <Button
                            variant="outline"
                            disabled={busy}
                            onClick={() => {
                              void handleCancelExecution(ex.id);
                            }}
                          >
                            Cancel
                          </Button>
                        </div>
                      )}
                  </div>
                ))}
              </div>
            )}

            {detail.events.length > 0 && (
              <div className="space-y-1 border-t border-border pt-2 text-[11px] text-muted-foreground">
                <div className="font-medium text-foreground">Append-Only Audit Timeline</div>
                {detail.events.map((ev) => (
                  <div key={ev.id}>
                    {ev.eventType.toUpperCase()} ({ev.previousStatus ?? "new"} → {ev.newStatus}) by{" "}
                    {ev.actorIdentity}
                    {ev.note ? ` — "${ev.note}"` : ""}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
