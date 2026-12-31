const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "";

export type RemediationSkillId = "update_document_section_value" | "flag_document_for_review";

export interface RemediationSkillItem {
  id: RemediationSkillId;
  version: string;
  name: string;
  description: string;
  supportedClassifications: string[];
  promptTemplateVersion: string;
  requiresHashBoundApproval: boolean;
  allowsReplacementText: boolean;
}

export interface RemediationValidationCheck {
  validator: string;
  status: "passed" | "flagged" | "failed";
  message: string;
}

export interface RemediationEvidenceSnapshot {
  findingId: string;
  findingClassification: string;
  previousValue: string | null;
  newValue: string | null;
  previousPolicyQuotes: string[];
  updatedPolicyQuotes: string[];
  affectedDocumentQuotes: string[];
  targetDocumentFilename: string;
  targetSectionHeading: string | null;
  targetSectionPath: string[];
  referencedClaimIds: string[];
}

export interface RemediationProposalItem {
  id: string;
  findingId: string;
  skillId: RemediationSkillId;
  skillVersion: string;
  targetDocumentId: string;
  targetDocumentVersion: number;
  targetSectionId: string | null;
  version: number;
  previousProposalId: string | null;
  status: string;
  originalText: string | null;
  originalTextHash: string | null;
  proposedText: string | null;
  rationale: string;
  recommendedReview: string | null;
  unresolvedIssues: string[];
  evidenceSnapshot: RemediationEvidenceSnapshot;
  contentHash: string | null;
  promptVersion: string;
  modelName: string;
  aiMode: string;
  validationStatus: "pending" | "passed" | "flagged" | "failed";
  validationIssues: string[];
  validationResults: RemediationValidationCheck[];
  requestedBy: string;
  requestedByUserId: string;
  manuallyAppliedAt: string | null;
  manuallyAppliedBy: string | null;
  manuallyAppliedNote: string | null;
  createdAt: string;
}

export interface RemediationProposalApprovalItem {
  id: string;
  approvedContentHash: string;
  decision: "approved" | "rejected";
  decisionNote: string | null;
  reviewerIdentity: string;
  selfApprovalException: boolean;
  createdAt: string;
}

export interface RemediationProposalEventItem {
  id: string;
  eventType: string;
  actorIdentity: string;
  previousStatus: string | null;
  newStatus: string;
  contentHash: string | null;
  note: string | null;
  createdAt: string;
}

export interface RemediationProposalDetail {
  proposal: RemediationProposalItem;
  approvals: RemediationProposalApprovalItem[];
  events: RemediationProposalEventItem[];
}

async function remediationFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has("Content-Type") && init?.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    credentials: "include",
    headers,
  });
  if (!response.ok) {
    let message = `Request failed (HTTP ${String(response.status)})`;
    try {
      const body = (await response.json()) as { error?: { message?: string }; message?: string };
      message = body.error?.message ?? body.message ?? message;
    } catch {
      // ignore non-JSON
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

export function fetchRemediationSkills(
  signal?: AbortSignal,
): Promise<{ skills: RemediationSkillItem[] }> {
  return remediationFetch("/api/remediation/skills", { signal });
}

export function requestRemediationProposal(
  findingId: string,
  skillId: RemediationSkillId,
): Promise<{ proposal: RemediationProposalItem }> {
  return remediationFetch("/api/remediation/proposals", {
    method: "POST",
    body: JSON.stringify({ findingId, skillId }),
  });
}

export function listRemediationProposals(
  params?: { findingId?: string; status?: string },
  signal?: AbortSignal,
): Promise<{ items: RemediationProposalItem[] }> {
  const qs = new URLSearchParams();
  if (params?.findingId) qs.set("findingId", params.findingId);
  if (params?.status) qs.set("status", params.status);
  const query = qs.toString();
  return remediationFetch(`/api/remediation/proposals${query ? `?${query}` : ""}`, { signal });
}

export function fetchRemediationProposalDetail(
  proposalId: string,
  signal?: AbortSignal,
): Promise<RemediationProposalDetail> {
  return remediationFetch(`/api/remediation/proposals/${encodeURIComponent(proposalId)}`, {
    signal,
  });
}

export function approveRemediationProposal(
  proposalId: string,
  expectedContentHash: string,
  note?: string,
): Promise<RemediationProposalDetail> {
  return remediationFetch(`/api/remediation/proposals/${encodeURIComponent(proposalId)}/approve`, {
    method: "POST",
    body: JSON.stringify({ expectedContentHash, ...(note ? { note } : {}) }),
  });
}

export function rejectRemediationProposal(
  proposalId: string,
  note: string,
  expectedContentHash?: string,
): Promise<RemediationProposalDetail> {
  return remediationFetch(`/api/remediation/proposals/${encodeURIComponent(proposalId)}/reject`, {
    method: "POST",
    body: JSON.stringify({
      note,
      ...(expectedContentHash ? { expectedContentHash } : {}),
    }),
  });
}

export function markProposalManuallyApplied(
  proposalId: string,
  note?: string,
): Promise<RemediationProposalDetail> {
  return remediationFetch(
    `/api/remediation/proposals/${encodeURIComponent(proposalId)}/mark-applied`,
    {
      method: "POST",
      body: JSON.stringify({ ...(note ? { note } : {}) }),
    },
  );
}
