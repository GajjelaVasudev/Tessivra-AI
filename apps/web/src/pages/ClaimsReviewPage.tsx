import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FileSearch,
  GitPullRequest,
  Quote,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  decideClaimReview,
  fetchExtractionStatus,
  listClaims,
  listKnowledgeEntities,
  searchKnowledge,
  type ClaimEvidenceItem,
  type ClaimItem,
  type ExtractionStatusPayload,
  type KnowledgeEntityItem,
  type KnowledgeSearchHitItem,
} from "@/lib/api";

const POLL_INTERVAL_MS = 2500;

function reviewStatusVariant(status: string) {
  if (status === "approved") return "success" as const;
  if (status === "rejected") return "destructive" as const;
  return "warning" as const;
}

function formatEvidenceLocation(ev: ClaimEvidenceItem): string {
  const headingPrefix = ev.sectionHeading ? `${ev.sectionHeading} · ` : "";
  if (ev.anchor.kind === "pdf_bbox") {
    const bbox = ev.anchor.bbox;
    if (bbox) {
      return `${headingPrefix}Page ${String(ev.anchor.pageNo)} · bbox [${bbox.l.toFixed(0)}, ${bbox.b.toFixed(0)}, ${bbox.r.toFixed(0)}, ${bbox.t.toFixed(0)}]`;
    }
    return `${headingPrefix}Page ${String(ev.anchor.pageNo)}`;
  }

  const path = ev.anchor.sectionPath.join(" > ");
  return path ? `${headingPrefix}${path}` : `${headingPrefix}${ev.anchor.itemType}`;
}

export function ClaimsReviewPage() {
  const [claims, setClaims] = useState<ClaimItem[]>([]);
  const [statusData, setStatusData] = useState<ExtractionStatusPayload | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [validationFilter, setValidationFilter] = useState<string>("all");
  const [includeHistorical, setIncludeHistorical] = useState<boolean>(false);
  const [entities, setEntities] = useState<KnowledgeEntityItem[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchMode, setSearchMode] = useState<"hybrid" | "fts" | "vector">("hybrid");
  const [selectedEntityId, setSelectedEntityId] = useState<string>("");
  const [searchResults, setSearchResults] = useState<KnowledgeSearchHitItem[] | null>(null);
  const [searching, setSearching] = useState<boolean>(false);
  const [reviewerName, setReviewerName] = useState<string>("local-reviewer");
  const [loading, setLoading] = useState<boolean>(true);
  const [actingClaimId, setActingClaimId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const loadData = useCallback(
    async (signal?: AbortSignal, silent = false) => {
      if (!silent) {
        setLoading(true);
      }
      try {
        const filter: {
          reviewStatus?: string;
          validationStatus?: string;
          includeHistorical?: boolean;
        } = {};
        if (statusFilter !== "all") filter.reviewStatus = statusFilter;
        if (validationFilter !== "all") filter.validationStatus = validationFilter;
        if (includeHistorical) filter.includeHistorical = true;
        const [claimItems, extractionStatus, entityItems] = await Promise.all([
          listClaims(Object.keys(filter).length > 0 ? filter : undefined, signal),
          fetchExtractionStatus(undefined, signal),
          listKnowledgeEntities(undefined, signal).catch(() => []),
        ]);
        if (!signal?.aborted) {
          setClaims(claimItems);
          setStatusData(extractionStatus);
          setEntities(entityItems);
          setErrorMessage(null);
        }
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setErrorMessage(err instanceof Error ? err.message : "Failed to load claims");
        }
      } finally {
        if (!signal?.aborted && !silent) {
          setLoading(false);
        }
      }
    },
    [statusFilter, validationFilter, includeHistorical],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadData]);

  const hasActiveExtractions = useMemo(
    () =>
      Boolean(
        statusData?.runs.some(
          (run) => run.executionStatus === "queued" || run.executionStatus === "processing",
        ),
      ),
    [statusData],
  );

  useEffect(() => {
    if (!hasActiveExtractions) {
      return;
    }

    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void loadData(controller.signal, true);
    }, POLL_INTERVAL_MS);

    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [hasActiveExtractions, loadData]);

  const handleDecision = async (claimId: string, decision: "approved" | "rejected") => {
    setErrorMessage(null);
    setActionMessage(null);
    setActingClaimId(claimId);
    try {
      const updated = await decideClaimReview(claimId, decision, {
        reviewer: reviewerName.trim() || "local-reviewer",
      });
      setClaims((prev) =>
        statusFilter !== "all" && updated.reviewStatus !== statusFilter
          ? prev.filter((c) => c.id !== claimId)
          : prev.map((c) => (c.id === claimId ? updated : c)),
      );
      setActionMessage(
        `Claim marked as ${updated.reviewStatus} by ${updated.reviewedBy ?? "local-reviewer"}.`,
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to save review decision");
    } finally {
      setActingClaimId(null);
    }
  };

  const failedRuns = useMemo(
    () => (statusData?.runs ?? []).filter((run) => run.executionStatus === "failed").slice(0, 3),
    [statusData],
  );

  const classifiedRuns = useMemo(() => {
    const seenDocs = new Set<string>();
    const out = [];
    for (const run of statusData?.runs ?? []) {
      if (
        run.executionStatus === "succeeded" &&
        run.documentCategory &&
        !seenDocs.has(run.documentId)
      ) {
        seenDocs.add(run.documentId);
        out.push(run);
      }
    }
    return out.slice(0, 6);
  }, [statusData]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold">Claims Review</h2>
          <p className="text-sm text-muted-foreground">
            Review AI-extracted organizational claims against verified source quotations and Docling
            anchors before approval.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="text-muted-foreground" htmlFor="reviewer-name-input">
            Reviewer:
          </label>
          <input
            id="reviewer-name-input"
            type="text"
            value={reviewerName}
            onChange={(event) => {
              setReviewerName(event.target.value);
            }}
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs"
            placeholder="local-reviewer"
          />
        </div>
      </div>

      {statusData && (
        <div className="grid gap-4 md:grid-cols-3">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Cpu className="h-4 w-4 text-primary" />
                Gemini Configuration
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Mode</span>
                <Badge
                  variant={statusData.config.mode === "disabled" ? "destructive" : "secondary"}
                >
                  {statusData.config.mode}
                </Badge>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Model</span>
                <span className="font-mono">{statusData.config.modelName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Token Caps (In / Out)</span>
                <span className="font-mono">
                  {String(statusData.config.maxInputTokens)} /{" "}
                  {String(statusData.config.maxOutputTokens)}
                </span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Provider-Reported Tokens</CardTitle>
              <CardDescription className="text-xs">Live Gemini API telemetry only</CardDescription>
            </CardHeader>
            <CardContent className="space-y-1 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Actual Tokens (In / Out)</span>
                <span className="font-mono">
                  {String(statusData.totals.actualProviderInputTokens)} /{" "}
                  {String(statusData.totals.actualProviderOutputTokens)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Actual Cost Est.</span>
                <span className="font-mono">${statusData.totals.actualCostUsd}</span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Local / Mock Estimates</CardTitle>
              <CardDescription className="text-xs">
                Distinguished from provider-reported usage
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-1 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Estimated Tokens (In / Out)</span>
                <span className="font-mono">
                  {String(statusData.totals.estimatedInputTokens)} /{" "}
                  {String(statusData.totals.estimatedOutputTokens)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Estimated Only Cost</span>
                <span className="font-mono">${statusData.totals.estimatedOnlyCostUsd}</span>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {classifiedRuns.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">
              Document Classification &amp; Extraction Quality
            </CardTitle>
            <CardDescription className="text-xs">
              Latest published run classification and validation summary per document.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {classifiedRuns.map((run) => (
              <div
                key={run.id}
                className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-border bg-muted/20 p-2.5"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary">
                      {run.documentCategoryLabel ?? run.documentCategory}
                    </Badge>
                    <Badge variant={run.aiMode === "mock" ? "warning" : "success"}>
                      {run.aiMode === "mock" ? "Mock Extraction" : `Live (${run.modelName})`}
                    </Badge>
                    {run.classificationConfidence !== null &&
                      run.classificationConfidence !== undefined && (
                        <span className="font-mono text-muted-foreground">
                          {String(Math.round(run.classificationConfidence * 100))}% confidence
                        </span>
                      )}
                  </div>
                  {run.classificationReasoning && (
                    <p className="text-muted-foreground">{run.classificationReasoning}</p>
                  )}
                </div>
                <div className="font-mono text-[11px] text-muted-foreground">
                  Extracted: {String(run.claimsExtractedCount ?? 0)} · Flagged:{" "}
                  {String(run.claimsFlaggedCount ?? 0)} · Rejected:{" "}
                  {String(run.claimsRejectedCount ?? 0)}
                  {typeof run.totalSectionsCount === "number" && (
                    <>
                      {" "}
                      · Sections: {String(run.evaluatedSectionsCount ?? 0)}/
                      {String(run.totalSectionsCount)} evaluated
                      {(run.failedSectionsCount ?? 0) > 0
                        ? ` · ${String(run.failedSectionsCount)} failed`
                        : ""}
                      {(run.skippedSectionsCount ?? 0) > 0
                        ? ` · ${String(run.skippedSectionsCount)} skipped`
                        : ""}
                    </>
                  )}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {failedRuns.length > 0 && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700"
        >
          <p className="font-semibold">Recent Extraction Failure Diagnostics</p>
          <ul className="mt-1 space-y-1">
            {failedRuns.map((run) => (
              <li key={run.id}>
                [{run.errorCategory ?? "error"}] {run.errorMessage ?? run.errorCode}
              </li>
            ))}
          </ul>
        </div>
      )}

      {errorMessage && (
        <p
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          {errorMessage}
        </p>
      )}
      {actionMessage && (
        <p className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          {actionMessage}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {(["all", "proposed", "approved", "rejected"] as const).map((statusOption) => (
          <Button
            key={statusOption}
            variant={statusFilter === statusOption ? "default" : "outline"}
            className="px-3 py-1 text-xs capitalize"
            onClick={() => {
              setStatusFilter(statusOption);
            }}
          >
            {statusOption}
          </Button>
        ))}
        <span className="mx-1 text-muted-foreground">|</span>
        {(["all", "accepted", "flagged"] as const).map((valOption) => (
          <Button
            key={valOption}
            variant={validationFilter === valOption ? "default" : "outline"}
            className="px-3 py-1 text-xs capitalize"
            onClick={() => {
              setValidationFilter(valOption);
            }}
          >
            {valOption === "all" ? "All Quality" : valOption}
          </Button>
        ))}
        <span className="mx-1 text-muted-foreground">|</span>
        <Button
          variant={includeHistorical ? "default" : "outline"}
          className="px-3 py-1 text-xs"
          onClick={() => {
            setIncludeHistorical((prev) => !prev);
          }}
        >
          {includeHistorical
            ? "Showing Superseded & Historical"
            : "Include Superseded / Historical"}
        </Button>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">
            Hybrid Knowledge Search &amp; Organizational Entities
          </CardTitle>
          <CardDescription className="text-xs">
            Search current or historical knowledge using PostgreSQL full-text and pgvector
            similarity filtered by resolved organizational entities.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={searchQuery}
              onChange={(event) => {
                setSearchQuery(event.target.value);
              }}
              placeholder="Search knowledge (e.g. refund window, nodal officer, escalation)..."
              className="min-w-56 flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
            />
            <select
              aria-label="Search mode"
              value={searchMode}
              onChange={(event) => {
                setSearchMode(event.target.value as "hybrid" | "fts" | "vector");
              }}
              className="rounded-md border border-border bg-background px-2 py-1.5 text-xs"
            >
              <option value="hybrid">Hybrid (FTS + Vector)</option>
              <option value="fts">Full-Text (FTS)</option>
              <option value="vector">Vector (pgvector)</option>
            </select>
            {entities.length > 0 && (
              <select
                aria-label="Filter by organizational entity"
                value={selectedEntityId}
                onChange={(event) => {
                  setSelectedEntityId(event.target.value);
                }}
                className="max-w-56 rounded-md border border-border bg-background px-2 py-1.5 text-xs"
              >
                <option value="">All Entities ({String(entities.length)})</option>
                {entities.map((ent) => (
                  <option key={ent.id} value={ent.id}>
                    [{ent.entityType}] {ent.canonicalName}
                  </option>
                ))}
              </select>
            )}
            <Button
              variant="default"
              className="px-3 py-1.5 text-xs"
              disabled={searching}
              onClick={() => {
                setSearching(true);
                setErrorMessage(null);
                void searchKnowledge({
                  ...(searchQuery.trim() ? { q: searchQuery.trim() } : {}),
                  mode: searchMode,
                  ...(selectedEntityId ? { entityId: selectedEntityId } : {}),
                  includeHistorical,
                })
                  .then((res) => {
                    setSearchResults(res.items);
                  })
                  .catch((err: unknown) => {
                    setErrorMessage(err instanceof Error ? err.message : "Knowledge search failed");
                  })
                  .finally(() => {
                    setSearching(false);
                  });
              }}
            >
              {searching ? "Searching..." : "Search Knowledge"}
            </Button>
            {searchResults !== null && (
              <Button
                variant="outline"
                className="px-2.5 py-1.5 text-xs"
                onClick={() => {
                  setSearchResults(null);
                }}
              >
                Clear
              </Button>
            )}
          </div>

          {searchResults !== null && (
            <div className="space-y-2 border-t border-border pt-2.5">
              <p className="font-medium text-muted-foreground">
                Retrieved {String(searchResults.length)} grounded claim(s):
              </p>
              {searchResults.map((hit) => (
                <div
                  key={hit.claim.id}
                  className="space-y-1 rounded-md border border-border bg-muted/20 p-2.5"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary">{hit.claim.documentFilename}</Badge>
                    <Badge
                      variant={
                        hit.temporalStatus === "superseded" || hit.temporalStatus === "historical"
                          ? "destructive"
                          : "success"
                      }
                    >
                      {hit.temporalStatus}
                    </Badge>
                    <Badge variant={reviewStatusVariant(hit.claim.reviewStatus)}>
                      {hit.claim.reviewStatus}
                    </Badge>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      score={hit.score.toFixed(3)} (fts={hit.ftsScore.toFixed(3)}, vec=
                      {hit.vectorScore.toFixed(3)})
                    </span>
                  </div>
                  <p className="font-medium text-foreground">{hit.claim.claimStatement}</p>
                  {hit.entities.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {hit.entities.map((ent, idx) => (
                        <Badge key={`${ent.id}-${String(idx)}`} variant="secondary">
                          {ent.entityType}: {ent.canonicalName} ({ent.relationType})
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {loading ? (
        <p className="text-sm text-muted-foreground">Loading extracted claims...</p>
      ) : claims.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-10 text-center">
            <FileSearch className="mb-2 h-8 w-8 text-muted-foreground" />
            <p className="text-sm font-medium">No extracted claims match this filter.</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Parse a policy or SOP document and trigger extraction to review proposed claims.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {claims.map((claim) => (
            <Card key={claim.id} data-testid={`claim-card-${claim.id}`}>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary">{claim.category}</Badge>
                      <Badge variant={reviewStatusVariant(claim.reviewStatus)}>
                        {claim.reviewStatus}
                      </Badge>
                      {claim.validationStatus === "flagged" && (
                        <Badge variant="warning">flagged quality</Badge>
                      )}
                      <span className="text-xs text-muted-foreground">
                        Source: <span className="font-medium">{claim.documentFilename}</span>
                      </span>
                      {claim.confidence !== null && (
                        <span className="font-mono text-xs text-muted-foreground">
                          Confidence: {String(Math.round(claim.confidence * 100))}%
                        </span>
                      )}
                      {claim.temporalStatus && (
                        <Badge
                          variant={
                            claim.temporalStatus === "superseded" ||
                            claim.temporalStatus === "historical"
                              ? "destructive"
                              : "secondary"
                          }
                        >
                          {claim.temporalStatus}
                        </Badge>
                      )}
                    </div>
                    <CardTitle className="text-base">{claim.claimStatement}</CardTitle>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      className="px-3 py-1 text-xs"
                      disabled={actingClaimId === claim.id || claim.reviewStatus === "approved"}
                      aria-label={`Approve claim ${claim.id}`}
                      onClick={() => {
                        void handleDecision(claim.id, "approved");
                      }}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                      Approve
                    </Button>
                    <Button
                      variant="outline"
                      className="px-3 py-1 text-xs"
                      disabled={actingClaimId === claim.id || claim.reviewStatus === "rejected"}
                      aria-label={`Reject claim ${claim.id}`}
                      onClick={() => {
                        void handleDecision(claim.id, "rejected");
                      }}
                    >
                      <XCircle className="h-3.5 w-3.5 text-red-600" />
                      Reject
                    </Button>
                  </div>
                </div>
              </CardHeader>

              <CardContent className="space-y-4 text-xs">
                <dl className="grid gap-3 rounded-md border border-border bg-muted/20 p-3 sm:grid-cols-3">
                  <div>
                    <dt className="text-muted-foreground">Subject</dt>
                    <dd className="mt-0.5 font-medium text-foreground">{claim.subject}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Predicate</dt>
                    <dd className="mt-0.5 font-medium text-foreground">{claim.predicate}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Object / Value</dt>
                    <dd className="mt-0.5 font-medium text-foreground">{claim.objectValue}</dd>
                  </div>
                </dl>

                {claim.conditions.length > 0 && (
                  <div>
                    <p className="font-semibold text-muted-foreground">
                      Conditions &amp; Qualifiers
                    </p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-foreground">
                      {claim.conditions.map((cond, idx) => (
                        <li key={idx}>{cond}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {claim.validationIssues && claim.validationIssues.length > 0 && (
                  <div className="rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                    <p className="flex items-center gap-1.5 font-semibold">
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                      Quality Validation Flags
                    </p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      {claim.validationIssues.map((issue, idx) => (
                        <li key={idx}>{issue}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {(claim.applicabilityScope ||
                  claim.effectiveDate ||
                  claim.deadlineOrDuration ||
                  claim.sourceSection ||
                  claim.sourcePage) && (
                  <dl className="grid gap-2 rounded-md border border-border bg-muted/10 p-2.5 sm:grid-cols-4">
                    {claim.applicabilityScope && (
                      <div>
                        <dt className="text-muted-foreground">Applicability</dt>
                        <dd className="mt-0.5 font-medium">{claim.applicabilityScope}</dd>
                      </div>
                    )}
                    {claim.effectiveDate && (
                      <div>
                        <dt className="text-muted-foreground">Effective Date</dt>
                        <dd className="mt-0.5 font-medium">{claim.effectiveDate}</dd>
                      </div>
                    )}
                    {claim.deadlineOrDuration && (
                      <div>
                        <dt className="text-muted-foreground">Deadline / Duration</dt>
                        <dd className="mt-0.5 font-medium">{claim.deadlineOrDuration}</dd>
                      </div>
                    )}
                    {(claim.sourceSection || claim.sourcePage) && (
                      <div>
                        <dt className="text-muted-foreground">Source Location</dt>
                        <dd className="mt-0.5 font-medium">
                          {claim.sourceSection ?? "Document"}
                          {claim.sourcePage ? ` · Page ${String(claim.sourcePage)}` : ""}
                        </dd>
                      </div>
                    )}
                  </dl>
                )}

                {claim.amendmentDetails && (
                  <div className="rounded-md border border-blue-200 bg-blue-50/70 p-2.5 text-xs">
                    <p className="flex items-center gap-1.5 font-semibold text-blue-900">
                      <GitPullRequest className="h-3.5 w-3.5 text-blue-700" />
                      Structured Amendment Record
                    </p>
                    <dl className="mt-1.5 grid gap-2 sm:grid-cols-2">
                      {claim.amendmentDetails.targetInstrument && (
                        <div>
                          <dt className="text-muted-foreground">Target Instrument</dt>
                          <dd className="font-medium">{claim.amendmentDetails.targetInstrument}</dd>
                        </div>
                      )}
                      {claim.amendmentDetails.amendedProvision && (
                        <div>
                          <dt className="text-muted-foreground">Amended Provision</dt>
                          <dd className="font-medium">{claim.amendmentDetails.amendedProvision}</dd>
                        </div>
                      )}
                      {claim.amendmentDetails.replacementOrInsertedText && (
                        <div className="sm:col-span-2">
                          <dt className="text-muted-foreground">Replacement / Inserted Text</dt>
                          <dd className="mt-0.5 italic">
                            &ldquo;{claim.amendmentDetails.replacementOrInsertedText}&rdquo;
                          </dd>
                        </div>
                      )}
                    </dl>
                  </div>
                )}

                <div className="space-y-2 border-t border-border pt-3">
                  <p className="flex items-center gap-1.5 font-semibold uppercase tracking-wide text-muted-foreground">
                    <Quote className="h-3.5 w-3.5" />
                    Verified Source Evidence ({String(claim.evidence.length)})
                  </p>
                  <ul className="space-y-2">
                    {claim.evidence.map((ev) => (
                      <li
                        key={ev.id}
                        className="rounded-md border border-border bg-background p-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-secondary-foreground">
                            {formatEvidenceLocation(ev)}
                          </span>
                          <span className="font-mono text-[11px] text-muted-foreground">
                            Verified ({ev.matchType})
                          </span>
                        </div>
                        <blockquote className="mt-1.5 border-l-2 border-primary/40 pl-2.5 italic text-foreground">
                          &ldquo;{ev.verbatimQuote}&rdquo;
                        </blockquote>
                      </li>
                    ))}
                  </ul>
                </div>

                {claim.reviewedBy && claim.reviewedAt && (
                  <p className="text-[11px] text-muted-foreground">
                    Reviewed by <span className="font-medium">{claim.reviewedBy}</span> at{" "}
                    {new Date(claim.reviewedAt).toLocaleString()}
                  </p>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
