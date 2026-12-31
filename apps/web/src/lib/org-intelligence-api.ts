const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "";

export type OrgEntityType =
  | "organization"
  | "department"
  | "team"
  | "person"
  | "role"
  | "policy"
  | "process"
  | "workflow"
  | "system_application"
  | "document"
  | "regulatory_authority"
  | "product_service"
  | "domain_entity";

export type OrgEntityVerificationStatus = "candidate" | "verified" | "rejected" | "superseded";
export type OrgLifecycleLabel = "CANDIDATE" | "VERIFIED" | "REJECTED" | "SUPERSEDED";
export type DependencyDirection = "downstream" | "upstream" | "both";
export type GovernanceFindingStatus = "proposed" | "acknowledged" | "resolved" | "dismissed";

export interface OrgEntityItem {
  id: string;
  organizationId: string;
  entityType: OrgEntityType;
  canonicalName: string;
  normalizedName: string;
  description: string | null;
  sourceDocumentId: string | null;
  sourceReferences: string[] | null;
  confidence: number | null;
  verificationStatus: OrgEntityVerificationStatus;
  lifecycleLabel?: OrgLifecycleLabel;
  validFrom: string | null;
  validUntil: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OrgEntityAliasItem {
  id: string;
  entityId: string;
  alias: string;
  normalizedAlias: string;
  sourceDocumentId: string | null;
  createdAt: string;
}

export interface OrgRelationshipReviewEventItem {
  id: string;
  relationshipId: string;
  action: string;
  previousStatus: string;
  newStatus: string;
  reviewerIdentity: string;
  comment: string | null;
  createdAt: string;
}

export interface OrgRelationshipItem {
  id: string;
  organizationId: string;
  relationType: string;
  sourceEntityId: string | null;
  targetEntityId: string | null;
  sourceDocumentId: string | null;
  targetDocumentId: string | null;
  status: string;
  lifecycleLabel?: OrgLifecycleLabel;
  confidence: number | null;
  verbatimQuote: string | null;
  rationale: string | null;
  validFrom: string | null;
  validUntil: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
  createdAt: string;
}

export interface OrgDashboardSummary {
  totalEntities: number;
  entitiesByType: Record<string, number>;
  verifiedRelationships: number;
  unverifiedRelationships: number;
  rejectedRelationships: number;
  supersededRelationships: number;
  departmentsCount: number;
  teamsCount: number;
  policiesCount: number;
  processesCount: number;
  workflowsCount: number;
  systemsCount: number;
  peopleCount: number;
  rolesCount: number;
  openGovernanceGaps: number;
  pendingEntityResolutions: number;
  recentChanges: Array<{
    id: string;
    analysisGeneration: number;
    executionStatus: string;
    findingsCount: number | null;
    contradictionsCount: number | null;
    createdAt: string;
  }>;
}

export interface DependencyHop {
  relationshipId: string;
  relationType: string;
  fromEntityId: string;
  fromEntityName: string;
  fromEntityType: string;
  toEntityId: string;
  toEntityName: string;
  toEntityType: string;
  direction: "outgoing" | "incoming";
  status: string;
  verified: boolean;
  confidence: number;
  sourceDocumentId: string | null;
  verbatimQuote: string | null;
  rationale: string | null;
}

export interface DependencyPathResult {
  targetEntityId: string;
  targetEntityName: string;
  targetEntityType: string;
  depth: number;
  propagatedConfidence: number;
  allVerified: boolean;
  hasUnverifiedHops: boolean;
  hops: DependencyHop[];
  explanation: string;
}

export interface DependencyTraversalResult {
  rootEntityId: string;
  rootEntityName: string;
  rootEntityType: string;
  direction: DependencyDirection;
  maxDepth: number;
  asOfDate: string | null;
  truncated: boolean;
  directCount: number;
  downstreamCount: number;
  paths: DependencyPathResult[];
}

export interface OrgEntityDetailRecord {
  entity: OrgEntityItem;
  aliases: OrgEntityAliasItem[];
  relationships: Array<{
    relationship: OrgRelationshipItem;
    sourceEntity: OrgEntityItem | null;
    targetEntity: OrgEntityItem | null;
    sourceDocumentFilename: string | null;
    targetDocumentFilename: string | null;
    reviewEvents: OrgRelationshipReviewEventItem[];
  }>;
  owners: OrgEntityItem[];
  dependencies: DependencyTraversalResult;
}

export interface ResolutionCandidateItem {
  candidate: {
    id: string;
    canonicalEntityId: string;
    duplicateEntityId: string;
    confidence: number;
    matchReason: string;
    status: "candidate" | "approved" | "rejected";
    reviewedBy: string | null;
    reviewedAt: string | null;
    reviewComment: string | null;
    createdAt: string;
  };
  canonicalEntity: OrgEntityItem | null;
  duplicateEntity: OrgEntityItem | null;
}

export interface GovernanceFindingItem {
  id: string;
  findingType: string;
  severity: "low" | "medium" | "high" | "critical";
  reviewStatus: GovernanceFindingStatus;
  entityId: string | null;
  relationshipId: string | null;
  documentId: string | null;
  explanation: string;
  evidenceSnapshot: Record<string, unknown>;
  confidence: number;
  suggestedRemediation: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
  createdAt: string;
}

async function orgFetch<T>(path: string, init?: RequestInit): Promise<T> {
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
      // ignore non-JSON body
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

export async function fetchOrgDashboard(signal?: AbortSignal): Promise<OrgDashboardSummary> {
  const payload = await orgFetch<{ summary: OrgDashboardSummary }>(
    "/api/org-intelligence/dashboard",
    { signal },
  );
  return payload.summary;
}

export function listOrgEntities(
  params?: { entityType?: string; q?: string; limit?: number; offset?: number },
  signal?: AbortSignal,
): Promise<{ items: OrgEntityItem[]; total: number }> {
  const search = new URLSearchParams();
  if (params?.entityType) search.set("entityType", params.entityType);
  if (params?.q) search.set("q", params.q);
  if (params?.limit !== undefined) search.set("limit", String(params.limit));
  if (params?.offset !== undefined) search.set("offset", String(params.offset));
  const qs = search.toString();
  return orgFetch<{ items: OrgEntityItem[]; total: number }>(
    `/api/org-intelligence/entities${qs ? `?${qs}` : ""}`,
    { signal },
  );
}

export function createOrgEntity(body: {
  entityType: OrgEntityType;
  canonicalName: string;
  description?: string | null;
  aliases?: string[];
  verificationStatus?: OrgEntityVerificationStatus;
}): Promise<{ entity: OrgEntityItem; aliases: OrgEntityAliasItem[] }> {
  return orgFetch("/api/org-intelligence/entities", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function fetchOrgEntityDetail(
  entityId: string,
  signal?: AbortSignal,
): Promise<OrgEntityDetailRecord> {
  return orgFetch<OrgEntityDetailRecord>(
    `/api/org-intelligence/entities/${encodeURIComponent(entityId)}`,
    { signal },
  );
}

export function fetchOrgEntityDependencies(
  entityId: string,
  params?: {
    direction?: DependencyDirection;
    maxDepth?: number;
    includeUnverified?: boolean;
    asOfDate?: string;
  },
  signal?: AbortSignal,
): Promise<DependencyTraversalResult> {
  const search = new URLSearchParams();
  if (params?.direction) search.set("direction", params.direction);
  if (params?.maxDepth !== undefined) search.set("maxDepth", String(params.maxDepth));
  if (params?.includeUnverified !== undefined) {
    search.set("includeUnverified", params.includeUnverified ? "true" : "false");
  }
  if (params?.asOfDate) search.set("asOfDate", params.asOfDate);
  const qs = search.toString();
  return orgFetch<DependencyTraversalResult>(
    `/api/org-intelligence/entities/${encodeURIComponent(entityId)}/dependencies${qs ? `?${qs}` : ""}`,
    { signal },
  );
}

export function createOrgRelationship(body: {
  relationType: string;
  sourceEntityId: string;
  targetEntityId: string;
  verbatimQuote?: string | null;
  rationale?: string | null;
  confidence?: number | null;
}): Promise<{ relationship: OrgRelationshipItem }> {
  return orgFetch("/api/org-intelligence/relationships", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function reviewOrgRelationship(
  relationshipId: string,
  body: {
    action: "approve" | "reject" | "supersede" | "correct";
    comment?: string | null;
    relationType?: string;
    rationale?: string | null;
  },
): Promise<{ relationship: OrgRelationshipItem; auditEvent: OrgRelationshipReviewEventItem }> {
  return orgFetch(
    `/api/org-intelligence/relationships/${encodeURIComponent(relationshipId)}/review`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function scanEntityResolutionCandidates(): Promise<{
  detected: number;
  inserted: number;
}> {
  return orgFetch("/api/org-intelligence/resolution/scan", { method: "POST" });
}

export function listEntityResolutionCandidates(
  status?: "candidate" | "approved" | "rejected",
  signal?: AbortSignal,
): Promise<{ items: ResolutionCandidateItem[] }> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  return orgFetch<{ items: ResolutionCandidateItem[] }>(
    `/api/org-intelligence/resolution/candidates${qs}`,
    { signal },
  );
}

export function reviewEntityResolutionCandidate(
  candidateId: string,
  body: { decision: "approved" | "rejected"; comment?: string | null },
): Promise<{ candidate: ResolutionCandidateItem["candidate"] }> {
  return orgFetch(
    `/api/org-intelligence/resolution/candidates/${encodeURIComponent(candidateId)}/review`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function scanGovernanceFindings(): Promise<{
  detected: number;
  inserted: number;
}> {
  return orgFetch("/api/org-intelligence/governance/scan", { method: "POST" });
}

export function listGovernanceFindings(
  params?: { status?: GovernanceFindingStatus; findingType?: string },
  signal?: AbortSignal,
): Promise<{ items: GovernanceFindingItem[] }> {
  const search = new URLSearchParams();
  if (params?.status) search.set("status", params.status);
  if (params?.findingType) search.set("findingType", params.findingType);
  const qs = search.toString();
  return orgFetch<{ items: GovernanceFindingItem[] }>(
    `/api/org-intelligence/governance/findings${qs ? `?${qs}` : ""}`,
    { signal },
  );
}

export function reviewGovernanceFinding(
  findingId: string,
  body: { status: GovernanceFindingStatus; comment?: string | null },
): Promise<{ finding: GovernanceFindingItem }> {
  return orgFetch(
    `/api/org-intelligence/governance/findings/${encodeURIComponent(findingId)}/review`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}
