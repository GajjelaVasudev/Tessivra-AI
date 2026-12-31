export interface DashboardPermissions {
  documentRead: boolean;
  claimRead: boolean;
  changeRead: boolean;
  proposalRead: boolean;
  knowledgeRead: boolean;
}

export interface DashboardFindingPreview {
  id: string;
  analysisId: string;
  claimChangeId: string;
  affectedDocumentId: string;
  affectedDocumentFilename: string;
  impactClassification: string;
  relationshipType: string;
  severity: string;
  reviewStatus: string;
  reason: string;
  affectedQuote: string | null;
  sectionHeading: string | null;
  affectedTeams: string[];
  affectedProcesses: string[];
  createdAt: string;
}

export interface DashboardActiveAnalysis {
  id: string;
  analysisGeneration: number;
  label: string;
  executionStatus: string;
  completedAt: string | null;
  createdAt: string;
  previousDocumentId: string;
  previousDocumentFilename: string;
  previousVersionNumber: number;
  newDocumentId: string;
  newDocumentFilename: string;
  newVersionNumber: number;
  primaryChange: {
    id: string;
    affectedConcept: string;
    previousValue: string | null;
    newValue: string | null;
    changeType: string;
    significance: string;
    explanation: string;
  } | null;
  potentialImpactsCount: number;
  ruledOutCount: number;
  findings: DashboardFindingPreview[];
}

export interface DashboardNotificationItem {
  id: string;
  kind: "impact_finding" | "remediation_proposal";
  entityId: string;
  analysisId?: string;
  title: string;
  detail: string;
  status: string;
  severity?: string;
  createdAt: string;
}

export interface DashboardActivityItem {
  id: string;
  kind:
    | "change_detected"
    | "impact_flagged"
    | "impact_ruled_out"
    | "impact_reviewed"
    | "proposal_event";
  title: string;
  subtitle: string;
  badgeLabel: string;
  badgeTone: "amber" | "violet" | "emerald" | "red" | "muted";
  actor: string | null;
  targetTab: "overview" | "impact" | "remediation" | "changes";
  targetId: string | null;
  analysisId?: string;
  createdAt: string;
}

export interface DashboardSummary {
  permissions: DashboardPermissions;
  metrics: {
    indexedDocumentsCount: number | null;
    verifiedClaimsCount: number | null;
    potentialImpactsCount: number | null;
    findingsToReviewCount: number | null;
    awaitingProposalsCount: number | null;
    openPolicyChangesCount: number | null;
  };
  proposalsSummary: {
    awaitingReview: number;
    approved: number;
    rejected: number;
    total: number;
  } | null;
  activeAnalysis: DashboardActiveAnalysis | null;
  needsAttention: DashboardFindingPreview[];
  notifications: DashboardNotificationItem[];
  activityFeed: DashboardActivityItem[];
}

const rawApiBase: string = import.meta.env.VITE_API_BASE_URL ?? "";
const API_BASE = rawApiBase.replace(/\/$/, "");

export async function fetchDashboardSummary(signal?: AbortSignal): Promise<DashboardSummary> {
  const res = await fetch(`${API_BASE}/api/dashboard/summary`, {
    credentials: "include",
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    let message = `Failed to load dashboard summary (HTTP ${String(res.status)})`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body.error?.message) message = body.error.message;
    } catch {
      // ignore non-JSON
    }
    throw new Error(message);
  }
  return (await res.json()) as DashboardSummary;
}
