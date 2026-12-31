import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Clock,
  FileSearch,
  MinusCircle,
  Upload,
} from "lucide-react";
import { ActivityFeed } from "@/components/shell/ActivityFeed";
import { GlassButton } from "@/components/shell/GlassButton";
import {
  ObsidianEmptyState,
  ObsidianErrorState,
  ObsidianLoadingState,
} from "@/components/shell/StateNotice";
import { mapFindingClassificationBadge } from "@/components/shell/badge-helpers";
import { StatusBadge } from "@/components/shell/StatusBadge";
import type {
  DashboardActivityItem,
  DashboardFindingPreview,
  DashboardSummary,
} from "@/lib/dashboard-api";

function formatDetectedAgo(iso: string | null): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${String(mins)}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${String(hours)}h ago`;
  const days = Math.floor(hours / 24);
  return `${String(days)}d ago`;
}

export interface DashboardOverviewPageProps {
  summary: DashboardSummary | null;
  loading: boolean;
  error: string | null;
  canUploadDocuments: boolean;
  onRetry: () => void;
  onUploadDocument: () => void;
  onOpenImpact: (opts?: { analysisId?: string; findingId?: string }) => void;
  onOpenActivity: (item: DashboardActivityItem) => void;
}

export function DashboardOverviewPage({
  summary,
  loading,
  error,
  canUploadDocuments,
  onRetry,
  onUploadDocument,
  onOpenImpact,
  onOpenActivity,
}: DashboardOverviewPageProps) {
  if (loading && !summary) {
    return <ObsidianLoadingState label="Loading workspace overview..." />;
  }

  if (error && !summary) {
    return <ObsidianErrorState title="Could not load Overview" message={error} onRetry={onRetry} />;
  }

  if (!summary) {
    return (
      <ObsidianEmptyState
        title="Overview unavailable"
        description="No summary data was returned for this organization."
      />
    );
  }

  const { metrics, activeAnalysis, needsAttention, activityFeed } = summary;
  const openChanges = metrics.openPolicyChangesCount ?? 0;

  const subtitle = !summary.permissions.changeRead
    ? "Live workspace overview scoped to your role permissions."
    : openChanges === 0
      ? activeAnalysis
        ? "All detected policy changes have been reviewed."
        : "No active policy changes yet."
      : `${String(openChanges)} policy ${openChanges === 1 ? "change needs" : "changes need"} your review.`;

  const connectedFindings: DashboardFindingPreview[] = [];
  let ruledOutRow: DashboardFindingPreview | null = null;
  if (activeAnalysis) {
    for (const f of activeAnalysis.findings) {
      if (f.impactClassification === "related_unaffected" || f.reviewStatus === "rejected") {
        if (!ruledOutRow) ruledOutRow = f;
      } else if (connectedFindings.length < 3) {
        connectedFindings.push(f);
      }
    }
  }

  const metricCards: Array<{
    label: string;
    value: number | null;
    hint: string;
    accent?: "amber" | "violet";
  }> = [
    {
      label: "Indexed documents",
      value: metrics.indexedDocumentsCount,
      hint: "Parsed and searchable",
    },
    {
      label: "Verified claims",
      value: metrics.verifiedClaimsCount,
      hint: "Human-approved rules",
    },
    {
      label: "Potential impacts",
      value: metrics.potentialImpactsCount,
      hint: "Excludes rejected & ruled out",
      accent:
        metrics.potentialImpactsCount && metrics.potentialImpactsCount > 0 ? "violet" : undefined,
    },
    {
      label: "Findings to review",
      value: metrics.findingsToReviewCount,
      hint: "Awaiting human decision",
      accent:
        metrics.findingsToReviewCount && metrics.findingsToReviewCount > 0 ? "amber" : undefined,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Page header (no Sample data pill — backed by live API) */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-[28px] font-bold tracking-[-0.5px] text-[#F0E8FF]">Overview</h1>
          <p className="text-sm text-[#CDC2D6]">{subtitle}</p>
        </div>

        {canUploadDocuments && (
          <GlassButton variant="primary" onClick={onUploadDocument}>
            <Upload className="h-4 w-4" />
            <span>Upload document</span>
            <ArrowRight className="h-4 w-4" />
          </GlassButton>
        )}
      </div>

      {error && <ObsidianErrorState title="Refresh failed" message={error} onRetry={onRetry} />}

      {/* Metrics Strip */}
      <section
        aria-label="Workspace metrics"
        className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4"
      >
        {metricCards.map((card) => (
          <div key={card.label} className="luminous-card rounded-2xl px-5 py-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#CDC2D6]">{card.label}</span>
              {card.accent === "amber" && (
                <span className="h-2 w-2 rounded-full bg-[#E19E41] dot-glow-amber" />
              )}
              {card.accent === "violet" && (
                <span className="h-2 w-2 rounded-full bg-[#8B4AE3] dot-glow-violet" />
              )}
            </div>
            <div className="mt-2 font-app-mono text-[28px] font-semibold leading-none tracking-tight text-[#F0E8FF]">
              {card.value === null ? "Restricted" : String(card.value)}
            </div>
            <div className="mt-2 text-[11px] text-[#CDC2D6]/70">
              {card.value === null ? "Not granted to your role" : card.hint}
            </div>
          </div>
        ))}
      </section>

      {/* Active Change Aurora Panel */}
      {summary.permissions.changeRead && (
        <section aria-label="Active change" className="active-change-aurora rounded-[28px] p-1">
          {!activeAnalysis ? (
            <ObsidianEmptyState
              icon={<FileSearch className="h-5 w-5" />}
              title="No completed policy comparisons yet"
              description="Upload two versions of a policy document and run a comparison to detect downstream impacts across SOPs, FAQs, and workflows."
              action={
                canUploadDocuments ? (
                  <GlassButton variant="primary" size="sm" onClick={onUploadDocument}>
                    <Upload className="h-3.5 w-3.5" />
                    Upload document
                  </GlassButton>
                ) : undefined
              }
            />
          ) : (
            <div className="active-change-border rounded-[24px] p-px">
              <div className="active-change-glass grid gap-6 rounded-[23px] p-6 lg:grid-cols-[minmax(0,1fr)_52px_minmax(0,1.15fr)] lg:items-center">
                {/* Left Change Card */}
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center gap-2 font-app-mono text-[11px] text-[#C2A4F4]">
                    <span>Active Change</span>
                    <span className="text-[#CDC2D6]/40">·</span>
                    <span>{activeAnalysis.label}</span>
                    {formatDetectedAgo(activeAnalysis.completedAt ?? activeAnalysis.createdAt) && (
                      <>
                        <span className="text-[#CDC2D6]/40">·</span>
                        <span className="text-[#CDC2D6]/75">
                          Detected{" "}
                          {formatDetectedAgo(
                            activeAnalysis.completedAt ?? activeAnalysis.createdAt,
                          )}
                        </span>
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => {
                          onOpenImpact({ analysisId: activeAnalysis.id });
                        }}
                        className="group inline-flex items-center gap-1.5 text-left text-xl font-bold tracking-tight text-[#F0E8FF] hover:text-[#C2A4F4]"
                      >
                        <span className="truncate">{activeAnalysis.newDocumentFilename}</span>
                        <ArrowUpRight className="h-4 w-4 shrink-0 text-[#C2A4F4] transition-transform duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                      </button>
                      <p className="mt-1 text-xs text-[#CDC2D6]/80">
                        Compared against {activeAnalysis.previousDocumentFilename}
                      </p>
                    </div>
                    <StatusBadge
                      tone={activeAnalysis.potentialImpactsCount > 0 ? "violet" : "emerald"}
                      withDot
                    >
                      {activeAnalysis.potentialImpactsCount > 0 ? "Needs review" : "Reviewed"}
                    </StatusBadge>
                  </div>

                  {activeAnalysis.primaryChange && (
                    <div className="rounded-2xl border border-[#C2A4F4]/18 bg-[#120822]/85 p-4">
                      <div className="font-app-mono text-[11px] text-[#CDC2D6]/75">
                        {activeAnalysis.primaryChange.affectedConcept}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-3">
                        <span className="font-app-mono text-2xl font-semibold text-[#CDC2D6]">
                          {activeAnalysis.primaryChange.previousValue ?? "—"}
                        </span>
                        <ArrowRight className="h-5 w-5 text-[#8B4AE3]" />
                        <span className="glow-value font-app-mono text-2xl font-bold">
                          {activeAnalysis.primaryChange.newValue ?? "Updated"}
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <span className="font-app-mono text-xs text-[#CDC2D6]">
                      {String(activeAnalysis.potentialImpactsCount)} potential{" "}
                      {activeAnalysis.potentialImpactsCount === 1 ? "impact" : "impacts"} ·{" "}
                      {String(activeAnalysis.ruledOutCount)} ruled out
                    </span>
                    <GlassButton
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        onOpenImpact({ analysisId: activeAnalysis.id });
                      }}
                    >
                      <span>Review impact</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </GlassButton>
                  </div>
                </div>

                {/* Connecting Spectral Violet SVG Threads aligned directly to the 3 connected cards */}
                <div
                  className="hidden lg:flex lg:flex-col lg:justify-between lg:self-stretch"
                  aria-hidden="true"
                >
                  <div className="flex flex-1 items-center justify-center">
                    <svg
                      viewBox="0 0 56 216"
                      preserveAspectRatio="none"
                      fill="none"
                      className="h-full max-h-[216px] w-[56px] overflow-visible"
                    >
                      <defs>
                        <linearGradient
                          id="dashThread"
                          gradientUnits="userSpaceOnUse"
                          x1="0"
                          y1="108"
                          x2="56"
                          y2="108"
                        >
                          <stop offset="0%" stopColor="#8B4AE3" stopOpacity="0.95" />
                          <stop offset="100%" stopColor="#C2A4F4" stopOpacity="0.95" />
                        </linearGradient>
                      </defs>
                      {connectedFindings.length === 1 && (
                        <>
                          <path d="M 0 108 L 54 108" stroke="url(#dashThread)" strokeWidth="1.75" />
                          <circle cx="54" cy="108" r="3" fill="#C2A4F4" />
                        </>
                      )}
                      {connectedFindings.length === 2 && (
                        <>
                          <path
                            d="M 0 108 C 28 108, 26 52, 54 52"
                            stroke="url(#dashThread)"
                            strokeWidth="1.75"
                          />
                          <circle cx="54" cy="52" r="3" fill="#C2A4F4" />
                          <path
                            d="M 0 108 C 28 108, 26 164, 54 164"
                            stroke="url(#dashThread)"
                            strokeWidth="1.75"
                          />
                          <circle cx="54" cy="164" r="3" fill="#C2A4F4" />
                        </>
                      )}
                      {connectedFindings.length >= 3 && (
                        <>
                          <path
                            d="M 0 108 C 28 108, 24 34, 54 34"
                            stroke="url(#dashThread)"
                            strokeWidth="1.75"
                          />
                          <circle cx="54" cy="34" r="3" fill="#C2A4F4" />
                          <path d="M 0 108 L 54 108" stroke="url(#dashThread)" strokeWidth="1.75" />
                          <circle cx="54" cy="108" r="3" fill="#C2A4F4" />
                          <path
                            d="M 0 108 C 28 108, 24 182, 54 182"
                            stroke="url(#dashThread)"
                            strokeWidth="1.75"
                          />
                          <circle cx="54" cy="182" r="3" fill="#C2A4F4" />
                        </>
                      )}
                      <circle cx="2" cy="108" r="4" fill="#8B4AE3" />
                    </svg>
                  </div>
                  {ruledOutRow && <div className="h-[58px] shrink-0" />}
                </div>

                {/* Right Affected Document Rows */}
                <div className="space-y-2.5">
                  {connectedFindings.length === 0 ? (
                    <div className="rounded-2xl border border-[#C2A4F4]/14 bg-[#120822]/70 p-4 text-xs text-[#CDC2D6]/80">
                      No open outdated or potentially affected documents in this analysis.
                    </div>
                  ) : (
                    connectedFindings.map((f) => {
                      const badge = mapFindingClassificationBadge(
                        f.impactClassification,
                        f.reviewStatus,
                      );
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => {
                            onOpenImpact({ analysisId: f.analysisId, findingId: f.id });
                          }}
                          className="luminous-row flex w-full items-center justify-between gap-3 rounded-2xl px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="truncate text-sm font-semibold text-[#F0E8FF]">
                              {f.affectedDocumentFilename}
                            </div>
                            <div className="truncate text-xs text-[#CDC2D6]/80">
                              {f.affectedQuote ? `"${f.affectedQuote}"` : f.reason}
                            </div>
                          </div>
                          <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                        </button>
                      );
                    })
                  )}

                  {ruledOutRow && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenImpact({
                          analysisId: ruledOutRow.analysisId,
                          findingId: ruledOutRow.id,
                        });
                      }}
                      className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[#342E3D]/90 bg-[#0E0A16]/75 px-4 py-2.5 text-left opacity-80 transition-opacity duration-150 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <MinusCircle className="h-4 w-4 shrink-0 text-[#CDC2D6]/60" />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-[#CDC2D6]">
                            {ruledOutRow.affectedDocumentFilename}
                          </div>
                          <div className="truncate text-[11px] text-[#CDC2D6]/65">
                            {ruledOutRow.reason}
                          </div>
                        </div>
                      </div>
                      <StatusBadge tone="muted">
                        {ruledOutRow.reviewStatus === "rejected" ? "Not affected" : "Ruled out"}
                      </StatusBadge>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Split Panel: Needs Your Attention & Activity Feed (14-day timeline intentionally deferred) */}
      <div className="grid gap-5 lg:grid-cols-2">
        <section aria-label="Needs your attention" className="luminous-card rounded-2xl p-5">
          <div className="flex items-center justify-between gap-2 border-b border-[#342E3D]/70 pb-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-[#E19E41]" />
              <h2 className="text-sm font-semibold text-[#F0E8FF]">Needs Your Attention</h2>
            </div>
            {summary.permissions.changeRead && (
              <StatusBadge tone={needsAttention.length > 0 ? "amber" : "emerald"}>
                {needsAttention.length} open
              </StatusBadge>
            )}
          </div>

          {!summary.permissions.changeRead ? (
            <p className="py-6 text-center text-xs text-[#CDC2D6]/75">
              Your role does not have permission to view impact findings.
            </p>
          ) : needsAttention.length === 0 ? (
            <p className="py-6 text-center text-xs text-[#CDC2D6]/75">
              No unreviewed impact findings. Everything actionable has been triaged.
            </p>
          ) : (
            <ul className="mt-2 divide-y divide-[#342E3D]/55">
              {needsAttention.map((item) => {
                const badge = mapFindingClassificationBadge(
                  item.impactClassification,
                  item.reviewStatus,
                );
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onOpenImpact({ analysisId: item.analysisId, findingId: item.id });
                      }}
                      className="flex w-full items-center justify-between gap-3 rounded-xl px-2 py-3 text-left transition-colors duration-150 hover:bg-[#8B4AE3]/8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="truncate text-xs font-semibold text-[#F0E8FF]">
                          {item.affectedDocumentFilename}
                          {item.sectionHeading ? ` · ${item.sectionHeading}` : ""}
                        </div>
                        <p className="line-clamp-1 text-[11px] text-[#CDC2D6]/80">
                          {item.affectedQuote ?? item.reason}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#C2A4F4]">
                          {item.impactClassification === "confirmed_outdated" ? "Review" : "Check"}
                          <ArrowRight className="h-3 w-3" />
                        </span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section aria-label="Activity feed" className="luminous-card rounded-2xl p-5">
          <div className="flex items-center justify-between gap-2 border-b border-[#342E3D]/70 pb-3">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-[#C2A4F4]" />
              <h2 className="text-sm font-semibold text-[#F0E8FF]">Activity Feed</h2>
            </div>
            <span className="font-app-mono text-[11px] text-[#CDC2D6]/65">Latest events</span>
          </div>

          <div className="mt-2">
            <ActivityFeed items={activityFeed} onSelect={onOpenActivity} />
          </div>
        </section>
      </div>
    </div>
  );
}
