export interface ApiHealthPayload {
  status: "ok";
  service: string;
  version: string;
  timestamp: string;
  uptimeSeconds: number;
}

export interface DbHealthPayload {
  status: "ok" | "degraded" | "error";
  database: "connected" | "unavailable";
  latencyMs?: number;
  pgvector?: {
    installed: boolean;
    version: string | null;
  };
  timestamp: string;
  error?: {
    code: string;
    message: string;
  };
}

export interface PageCoverageReport {
  totalPages: number;
  parsedPages: number[];
  failedPages: number[];
  coverageRatio: number;
}

export interface ParseAttemptInfo {
  id: string;
  jobGeneration: number;
  attemptNumber: number;
  executionStatus: string;
  parserVersion: string | null;
  doclingStatus: string | null;
  pageCount: number | null;
  parsedPagesCount?: number | null;
  failedPagesCount?: number | null;
  pageCoverage?: PageCoverageReport | null;
  sectionCount: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  isPublished: boolean;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export type EvidenceAnchor =
  | {
      kind: "pdf_bbox";
      pageNo: number;
      bbox: { l: number; t: number; r: number; b: number; coordOrigin: string } | null;
      charspan: [number, number] | null;
      doclingItemRef: string | null;
      sectionPath: string[];
    }
  | {
      kind: "structured_node";
      sectionPath: string[];
      itemType: string;
      doclingItemRef: string | null;
    };

export interface DocumentSectionItem {
  id: string;
  ordinal: number;
  heading: string;
  headingLevel: number;
  sectionPath: string[];
  content: string;
  contentHash: string;
  pageNo: number | null;
  pageEnd?: number | null;
  anchor: EvidenceAnchor;
  createdAt: string;
}

export interface DocumentVersionSummaryItem {
  id: string;
  filename: string;
  versionNumber: number;
  previousVersionId: string | null;
  status: string;
  activeExtractionRunId: string | null;
  createdAt: string;
}

export interface DocumentItem {
  id: string;
  logicalDocumentId: string | null;
  versionNumber: number;
  previousVersionId: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  contentHash: string;
  status: string;
  parseGeneration: number;
  activeParseAttemptId: string | null;
  activeExtractionRunId: string | null;
  latestParseAttempt: ParseAttemptInfo | null;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentDetail extends DocumentItem {
  publishedParseAttempt: ParseAttemptInfo | null;
  sections: DocumentSectionItem[];
  versions?: DocumentVersionSummaryItem[];
}

export interface EvidenceSnapshotItem {
  sectionId: string;
  sectionHeading: string | null;
  sectionPath: string[] | null;
  verbatimQuote: string;
  pageNo: number | null;
  anchor: EvidenceAnchor;
}

export interface ClaimChangeItem {
  id: string;
  analysisId: string;
  previousDocumentId: string;
  newDocumentId: string;
  previousClaimId: string | null;
  newClaimId: string | null;
  changeType: "modified" | "added" | "removed" | "ambiguous";
  significance: "high" | "medium" | "low";
  affectedConcept: string;
  changeField: string | null;
  previousValue: string | null;
  newValue: string | null;
  direction: string | null;
  explanation: string;
  previousEvidence: EvidenceSnapshotItem[];
  newEvidence: EvidenceSnapshotItem[];
  confidence: number | null;
  createdAt: string;
}

export interface ImpactReviewDecisionItem {
  id: string;
  organizationId?: string;
  action?: "approve" | "reject";
  previousStatus: string;
  newStatus: string;
  decisionNote: string | null;
  reviewerIdentity: string;
  findingVersion?: number;
  evidenceSnapshot?: {
    previousPolicyEvidence: EvidenceSnapshotItem[];
    updatedPolicyEvidence: EvidenceSnapshotItem[];
    affectedDocumentEvidence: EvidenceSnapshotItem[];
  } | null;
  idempotencyKey?: string | null;
  createdAt: string;
}

export interface ConfidenceFactorsItem {
  exactClaimSupersession: boolean;
  directEntityMatches: number;
  evidenceCompleteness: number;
  scopeJurisdictionCompatible: boolean;
  effectiveDateCompatible: boolean;
  exceptionCompatible: boolean;
  relationshipDirectness: "direct" | "indirect" | "uncertain";
}

export interface DocumentSourceProvenanceItem {
  sourceKind: "upload" | "google_drive" | "github";
  connectorType: string | null;
  connectionName: string | null;
  externalResourceId: string | null;
  externalResourceType: string | null;
  canonicalUri: string | null;
  commitSha: string | null;
  syncState: string | null;
  statusClassification: string | null;
}

export interface ImpactFindingItem {
  id: string;
  organizationId?: string;
  analysisId: string;
  claimChangeId: string;
  changedClaimId?: string | null;
  affectedDocumentId: string;
  affectedDocumentFilename: string;
  affectedClaimId: string;
  affectedClaimStatement: string | null;
  affectedSource?: DocumentSourceProvenanceItem;
  impactClassification: "confirmed_outdated" | "potentially_affected" | "related_unaffected";
  impactCategory?: string;
  relationshipType?: "direct" | "indirect" | "uncertain";
  relationshipExplanation?: string;
  previousRuleSummary?: string | null;
  revisedRuleSummary?: string | null;
  affectedTeams: string[];
  affectedProcesses: string[];
  matchedEntityIds?: string[];
  reason: string;
  recommendedAction: string;
  previousPolicyEvidence: EvidenceSnapshotItem[];
  updatedPolicyEvidence: EvidenceSnapshotItem[];
  affectedDocumentEvidence: EvidenceSnapshotItem[];
  confidence: number | null;
  confidenceRationale?: string | null;
  confidenceFactors?: ConfidenceFactorsItem | null;
  severity?: "critical" | "high" | "medium" | "low";
  severityRationale?: string | null;
  findingVersion?: number;
  previousFindingId?: string | null;
  version?: number;
  reviewStatus: "proposed" | "approved" | "rejected";
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  decisions: ImpactReviewDecisionItem[];
}

export interface ChangeAnalysisItem {
  id: string;
  logicalDocumentId: string | null;
  previousDocumentId: string;
  newDocumentId: string;
  previousDocumentFilename: string;
  newDocumentFilename: string;
  previousVersionNumber: number;
  newVersionNumber: number;
  previousSource?: DocumentSourceProvenanceItem;
  newSource?: DocumentSourceProvenanceItem;
  previousExtractionRunId: string;
  newExtractionRunId: string;
  analysisGeneration: number;
  executionStatus: string;
  aiMode: string;
  modelName: string;
  changesDetectedCount: number | null;
  unchangedCount?: number | null;
  contradictionsCount?: number | null;
  supersessionsCount?: number | null;
  findingsCount: number | null;
  errorCode: string | null;
  errorCategory: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  changes: ClaimChangeItem[];
  findings: ImpactFindingItem[];
}

export interface ClaimEvidenceItem {
  id: string;
  claimId: string;
  documentId: string;
  sectionId: string;
  sectionHeading: string | null;
  sectionPath: string[] | null;
  verbatimQuote: string;
  quoteHash: string;
  matchType: string;
  charStart: number;
  charEnd: number;
  pageNo: number | null;
  anchor: EvidenceAnchor;
  createdAt: string;
}

export interface ClaimReviewDecisionItem {
  id: string;
  previousStatus: string;
  newStatus: string;
  decisionNote: string | null;
  reviewerIdentity: string;
  createdAt: string;
}

export interface ClassificationEvidenceItem {
  sectionId: string;
  verbatimQuote: string;
  pageNo: number | null;
}

export interface AmendmentDetailsItem {
  targetInstrument: string | null;
  amendedProvision: string | null;
  replacementOrInsertedText: string | null;
  effectiveDate: string | null;
  sourceReference: string | null;
}

export interface ClaimItem {
  id: string;
  documentId: string;
  documentFilename: string;
  parseAttemptId: string;
  extractionRunId: string;
  category: string;
  claimStatement: string;
  subject: string;
  predicate: string;
  objectValue: string;
  conditions: string[];
  applicabilityScope?: string | null;
  effectiveDate?: string | null;
  deadlineOrDuration?: string | null;
  sourceSection?: string | null;
  sourcePage?: number | null;
  amendmentDetails?: AmendmentDetailsItem | null;
  validationStatus?: "accepted" | "flagged" | "rejected";
  validationIssues?: string[];
  confidence: number | null;
  reviewStatus: "proposed" | "approved" | "rejected";
  reviewedBy: string | null;
  reviewedAt: string | null;
  isActive: boolean;
  temporalStatus?: string;
  validFrom?: string | null;
  validUntil?: string | null;
  observedAt?: string;
  supersededAt?: string | null;
  supersededByClaimId?: string | null;
  createdAt: string;
  updatedAt: string;
  evidence: ClaimEvidenceItem[];
  decisions: ClaimReviewDecisionItem[];
}

export interface ExtractionSectionOutcomeItem {
  id: string;
  sectionId: string;
  chunkIndex: number;
  chunkCount: number;
  sectionHeading: string;
  pageStart: number | null;
  pageEnd: number | null;
  outcome: string;
  aiMode: string;
  modelName: string;
  claimCount: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  failureReason: string | null;
  createdAt: string;
}

export interface ExtractionRunItem {
  id: string;
  documentId: string;
  parseAttemptId: string;
  jobGeneration: number;
  attemptNumber: number;
  executionStatus: string;
  aiMode: string;
  isMock?: boolean;
  modelName: string;
  documentCategory?: string | null;
  documentCategoryLabel?: string;
  classificationConfidence?: number | null;
  classificationReasoning?: string | null;
  classificationEvidence?: ClassificationEvidenceItem[];
  claimsExtractedCount: number | null;
  claimsFlaggedCount?: number | null;
  claimsRejectedCount: number | null;
  totalSectionsCount?: number | null;
  evaluatedSectionsCount?: number | null;
  failedSectionsCount?: number | null;
  skippedSectionsCount?: number | null;
  sectionOutcomes?: ExtractionSectionOutcomeItem[];
  errorCode: string | null;
  errorCategory: string | null;
  errorMessage: string | null;
  isPublished: boolean;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface AiUsageRecordItem {
  id: string;
  provider: string;
  aiMode: string;
  modelName: string;
  documentId: string;
  extractionRunId: string;
  sectionBatchIndex: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  estimatedInputTokens: number | null;
  estimatedOutputTokens: number | null;
  usageSource: string;
  estimatedCostUsd: string | null;
  costBasis: string;
  requestStatus: string;
  errorCategory: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface ExtractionStatusPayload {
  config: {
    mode: "mock" | "disabled" | "live";
    modelName: string;
    maxInputTokens: number;
    maxOutputTokens: number;
    apiKeyConfigured: boolean;
  };
  totals: {
    actualProviderInputTokens: number;
    actualProviderOutputTokens: number;
    actualProviderTotalTokens: number;
    estimatedInputTokens: number;
    estimatedOutputTokens: number;
    estimatedCostUsd: string;
    actualCostUsd: string;
    estimatedOnlyCostUsd: string;
    requestCount: number;
    failedRequestCount: number;
  };
  runs: ExtractionRunItem[];
  usageRecords: AiUsageRecordItem[];
}

interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
  };
}

const rawApiBase: string = import.meta.env.VITE_API_BASE_URL ?? "";
const API_BASE = rawApiBase.replace(/\/$/, "");

let selectedOrgHeaderId: string | null = null;

export function setActiveOrganizationHeader(organizationId: string | null): void {
  selectedOrgHeaderId = organizationId;
}

function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (selectedOrgHeaderId && !headers.has("X-Organization-Id")) {
    headers.set("X-Organization-Id", selectedOrgHeaderId);
  }
  return fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
    credentials: "include",
  });
}

export interface SessionContextPayload {
  authenticated: boolean;
  user: { id: string; email: string; name: string } | null;
  activeOrganization: { id: string; name: string; slug: string; role: string } | null;
  memberships: Array<{ organizationId: string; name: string; slug: string; role: string }>;
  permissions: Record<string, string[]>;
}

export async function fetchSessionContext(signal?: AbortSignal): Promise<SessionContextPayload> {
  const res = await apiFetch("/api/session/context", signal ? { signal } : undefined);
  if (!res.ok) {
    return {
      authenticated: false,
      user: null,
      activeOrganization: null,
      memberships: [],
      permissions: {},
    };
  }
  return (await res.json()) as SessionContextPayload;
}

export async function fetchApiHealth(signal?: AbortSignal): Promise<ApiHealthPayload> {
  const res = await apiFetch("/api/health", signal ? { signal } : undefined);
  if (!res.ok) {
    throw new Error(`Backend API returned HTTP ${String(res.status)}`);
  }
  return (await res.json()) as ApiHealthPayload;
}

export async function fetchDbHealth(signal?: AbortSignal): Promise<DbHealthPayload> {
  const res = await apiFetch("/api/health/db", signal ? { signal } : undefined);
  const body = (await res.json()) as DbHealthPayload;
  if (!res.ok && body.status === "error") {
    throw new Error(body.error?.message ?? `Database check failed (HTTP ${String(res.status)})`);
  }
  return body;
}

export async function listDocuments(signal?: AbortSignal): Promise<DocumentItem[]> {
  const res = await apiFetch("/api/documents", signal ? { signal } : undefined);
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to load documents (HTTP ${String(res.status)})`,
    );
  }
  const body = (await res.json()) as { items: DocumentItem[] };
  return body.items;
}

export async function getDocumentById(id: string, signal?: AbortSignal): Promise<DocumentDetail> {
  const res = await apiFetch(
    `/api/documents/${encodeURIComponent(id)}`,
    signal ? { signal } : undefined,
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to load document details (HTTP ${String(res.status)})`,
    );
  }
  const body = (await res.json()) as { document: DocumentDetail };
  return body.document;
}

export async function reparseDocumentById(id: string): Promise<DocumentItem> {
  const res = await apiFetch(`/api/documents/${encodeURIComponent(id)}/reparse`, {
    method: "POST",
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to trigger document re-parse (HTTP ${String(res.status)})`,
    );
  }
  const body = (await res.json()) as { document: DocumentItem };
  return body.document;
}

export async function deleteDocumentById(id: string): Promise<void> {
  const res = await apiFetch(`/api/documents/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to delete document (HTTP ${String(res.status)})`,
    );
  }
}

export async function triggerDocumentExtraction(
  id: string,
  force = false,
): Promise<{ skipped: boolean; run: ExtractionRunItem }> {
  const res = await apiFetch(`/api/documents/${encodeURIComponent(id)}/extract`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ force }),
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to trigger extraction (HTTP ${String(res.status)})`,
    );
  }
  return (await res.json()) as { skipped: boolean; run: ExtractionRunItem };
}

export async function fetchExtractionStatus(
  documentId?: string,
  signal?: AbortSignal,
): Promise<ExtractionStatusPayload> {
  const params = new URLSearchParams();
  if (documentId) params.set("documentId", documentId);
  const query = params.toString();
  const res = await apiFetch(
    `/api/extraction/status${query ? `?${query}` : ""}`,
    signal ? { signal } : undefined,
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to load extraction status (HTTP ${String(res.status)})`,
    );
  }
  return (await res.json()) as ExtractionStatusPayload;
}

export async function listClaims(
  filter?: {
    documentId?: string;
    reviewStatus?: string;
    validationStatus?: string;
    category?: string;
    includeHistorical?: boolean;
  },
  signal?: AbortSignal,
): Promise<ClaimItem[]> {
  const params = new URLSearchParams();
  if (filter?.documentId) params.set("documentId", filter.documentId);
  if (filter?.reviewStatus) params.set("reviewStatus", filter.reviewStatus);
  if (filter?.validationStatus) params.set("validationStatus", filter.validationStatus);
  if (filter?.category) params.set("category", filter.category);
  if (filter?.includeHistorical) params.set("includeHistorical", "true");
  const query = params.toString();
  const res = await apiFetch(
    `/api/claims${query ? `?${query}` : ""}`,
    signal ? { signal } : undefined,
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(errBody.error?.message ?? `Failed to load claims (HTTP ${String(res.status)})`);
  }
  const body = (await res.json()) as { items: ClaimItem[] };
  return body.items;
}

export async function decideClaimReview(
  claimId: string,
  decision: "approved" | "rejected",
  input?: { note?: string },
): Promise<ClaimItem> {
  const endpoint = decision === "approved" ? "approve" : "reject";
  const res = await apiFetch(`/api/claims/${encodeURIComponent(claimId)}/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input ?? {}),
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to update claim review (HTTP ${String(res.status)})`,
    );
  }
  const body = (await res.json()) as { claim: ClaimItem };
  return body.claim;
}

export async function linkDocumentVersion(
  documentId: string,
  previousDocumentId: string,
  logicalTitle?: string,
): Promise<DocumentDetail> {
  const res = await apiFetch(`/api/documents/${encodeURIComponent(documentId)}/versions/link`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      previousDocumentId,
      ...(logicalTitle ? { logicalTitle } : {}),
    }),
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to link document version (HTTP ${String(res.status)})`,
    );
  }
  const body = (await res.json()) as { document: DocumentDetail };
  return body.document;
}

export async function comparePolicyVersions(input: {
  previousDocumentId: string;
  newDocumentId: string;
  force?: boolean;
}): Promise<{ skipped: boolean; analysis: ChangeAnalysisItem }> {
  const res = await apiFetch("/api/changes/compare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to start version comparison (HTTP ${String(res.status)})`,
    );
  }
  return (await res.json()) as { skipped: boolean; analysis: ChangeAnalysisItem };
}

export async function listChangeAnalyses(signal?: AbortSignal): Promise<ChangeAnalysisItem[]> {
  const res = await apiFetch("/api/changes", signal ? { signal } : undefined);
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ??
        `Failed to load policy change analyses (HTTP ${String(res.status)})`,
    );
  }
  const body = (await res.json()) as { items: ChangeAnalysisItem[] };
  return body.items;
}

export async function getChangeAnalysisById(
  analysisId: string,
  signal?: AbortSignal,
): Promise<ChangeAnalysisItem> {
  const res = await apiFetch(
    `/api/changes/${encodeURIComponent(analysisId)}`,
    signal ? { signal } : undefined,
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ??
        `Failed to load policy change analysis (HTTP ${String(res.status)})`,
    );
  }
  const body = (await res.json()) as { analysis: ChangeAnalysisItem };
  return body.analysis;
}

export async function listImpactFindings(
  filter?: {
    analysisId?: string;
    documentId?: string;
    impactCategory?: string;
    classification?: string;
    relationshipType?: "direct" | "indirect" | "uncertain";
    severity?: "critical" | "high" | "medium" | "low";
    reviewStatus?: "proposed" | "approved" | "rejected";
  },
  signal?: AbortSignal,
): Promise<{ items: ImpactFindingItem[]; total: number }> {
  const params = new URLSearchParams();
  if (filter?.analysisId) params.set("analysisId", filter.analysisId);
  if (filter?.documentId) params.set("documentId", filter.documentId);
  if (filter?.impactCategory) params.set("impactCategory", filter.impactCategory);
  if (filter?.classification) params.set("classification", filter.classification);
  if (filter?.relationshipType) params.set("relationshipType", filter.relationshipType);
  if (filter?.severity) params.set("severity", filter.severity);
  if (filter?.reviewStatus) params.set("reviewStatus", filter.reviewStatus);
  const qs = params.toString();
  const res = await apiFetch(
    `/api/impact-findings${qs ? `?${qs}` : ""}`,
    signal ? { signal } : undefined,
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to load impact findings (HTTP ${String(res.status)})`,
    );
  }
  return (await res.json()) as { items: ImpactFindingItem[]; total: number };
}

export async function decideImpactFinding(
  findingId: string,
  decision: "approved" | "rejected",
  input?: {
    note?: string;
    idempotencyKey?: string;
    expectedVersion?: number;
  },
): Promise<ImpactFindingItem> {
  const endpoint = decision === "approved" ? "approve" : "reject";
  const res = await apiFetch(`/api/impact-findings/${encodeURIComponent(findingId)}/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input ?? {}),
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ??
        `Failed to save impact review decision (HTTP ${String(res.status)})`,
    );
  }
  const body = (await res.json()) as { finding: ImpactFindingItem };
  return body.finding;
}

export interface KnowledgeEntityItem {
  id: string;
  organizationId: string;
  entityType: string;
  canonicalName: string;
  normalizedName: string;
  description: string | null;
  aliases: string[];
  relationshipCount: number;
  createdAt: string;
}

export interface KnowledgeRelationshipItem {
  id: string;
  organizationId: string;
  relationType: string;
  status: string;
  confidence: number | null;
  rationale: string | null;
  sourceClaimId: string | null;
  sourceClaimStatement: string | null;
  targetClaimId: string | null;
  targetClaimStatement: string | null;
  sourceDocumentId: string | null;
  sourceDocumentFilename: string | null;
  targetDocumentId: string | null;
  targetDocumentFilename: string | null;
  provenance: {
    documentId: string | null;
    documentVersionNumber: number | null;
    sectionId: string | null;
    pageNo: number | null;
    verbatimQuote: string | null;
  };
  validFrom: string | null;
  validUntil: string | null;
  observedAt: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
}

export interface KnowledgeSearchHitItem {
  claim: ClaimItem;
  temporalStatus: string;
  validFrom: string | null;
  validUntil: string | null;
  observedAt: string;
  supersededAt: string | null;
  supersededByClaimId: string | null;
  score: number;
  ftsScore: number;
  vectorScore: number;
  entities: Array<{
    id: string;
    entityType: string;
    canonicalName: string;
    relationType: string;
    relationshipStatus: string;
  }>;
}

export async function listKnowledgeEntities(
  filter?: { entityType?: string; q?: string },
  signal?: AbortSignal,
): Promise<KnowledgeEntityItem[]> {
  const params = new URLSearchParams();
  if (filter?.entityType) params.set("entityType", filter.entityType);
  if (filter?.q) params.set("q", filter.q);
  const query = params.toString();
  const res = await apiFetch(
    `/api/knowledge/entities${query ? `?${query}` : ""}`,
    signal ? { signal } : undefined,
  );
  if (!res.ok) return [];
  const body = (await res.json()) as { items?: KnowledgeEntityItem[] };
  return body.items ?? [];
}

export async function listKnowledgeRelationships(
  filter?: { relationType?: string; status?: string },
  signal?: AbortSignal,
): Promise<KnowledgeRelationshipItem[]> {
  const params = new URLSearchParams();
  if (filter?.relationType) params.set("relationType", filter.relationType);
  if (filter?.status) params.set("status", filter.status);
  const query = params.toString();
  const res = await apiFetch(
    `/api/knowledge/relationships${query ? `?${query}` : ""}`,
    signal ? { signal } : undefined,
  );
  if (!res.ok) return [];
  const body = (await res.json()) as { items?: KnowledgeRelationshipItem[] };
  return body.items ?? [];
}

export async function decideKnowledgeRelationship(
  relationshipId: string,
  decision: "confirmed" | "rejected",
): Promise<KnowledgeRelationshipItem> {
  const endpoint = decision === "confirmed" ? "approve" : "reject";
  const res = await apiFetch(
    `/api/knowledge/relationships/${encodeURIComponent(relationshipId)}/${endpoint}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    },
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to update relationship (HTTP ${String(res.status)})`,
    );
  }
  const body = (await res.json()) as { relationship: KnowledgeRelationshipItem };
  return body.relationship;
}

export async function searchKnowledge(
  filter: {
    q?: string;
    mode?: "hybrid" | "fts" | "vector";
    entityId?: string;
    includeHistorical?: boolean;
  },
  signal?: AbortSignal,
): Promise<{ items: KnowledgeSearchHitItem[]; total: number }> {
  const params = new URLSearchParams();
  if (filter.q) params.set("q", filter.q);
  if (filter.mode) params.set("mode", filter.mode);
  if (filter.entityId) params.set("entityId", filter.entityId);
  if (filter.includeHistorical) params.set("includeHistorical", "true");
  const res = await apiFetch(
    `/api/knowledge/search?${params.toString()}`,
    signal ? { signal } : undefined,
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Knowledge search failed (HTTP ${String(res.status)})`,
    );
  }
  const body = (await res.json()) as { items: KnowledgeSearchHitItem[]; total: number };
  return body;
}

export interface ConnectorCatalogItem {
  id: string;
  displayName: string;
  description: string;
  authType: string;
  supportedCapabilities: string[];
  supportedResourceTypes: string[];
  supportedMimeTypes: string[];
  oauthScopeNotes?: {
    recommendedMvpScopes: string[];
    broadOrgScopes: string[];
    verificationSummary: string;
  };
  implementedInRuntime: boolean;
}

export interface IntegrationConnectionItem {
  id: string;
  organizationId: string;
  connectorType: string;
  connectionName: string;
  externalAccountId: string | null;
  status: string;
  grantedScopes: string[];
  config: Record<string, unknown>;
  lastSyncAt: string | null;
  lastSyncAttemptAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  hasActiveCredential: boolean;
  disconnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IntegrationSyncRunItem {
  id: string;
  connectionId: string;
  syncMode: string;
  status: string;
  triggerEventId: string | null;
  itemsSeen: number;
  itemsIngested: number;
  itemsSkipped: number;
  itemsFailed: number;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface IntegrationEventItem {
  id: string;
  connectionId: string;
  connectorType: string;
  externalEventId: string;
  externalResourceId: string | null;
  eventType: string;
  sourceRevision: string | null;
  sourceOccurredAt: string | null;
  receivedAt: string;
  status: string;
  retryCount: number;
  errorCode: string | null;
  errorMessage: string | null;
  processedAt: string | null;
}

export async function listConnectors(signal?: AbortSignal): Promise<ConnectorCatalogItem[]> {
  const res = await apiFetch("/api/integrations/connectors", signal ? { signal } : undefined);
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to load connectors (HTTP ${String(res.status)})`,
    );
  }
  const body = (await res.json()) as { items: ConnectorCatalogItem[] };
  return body.items;
}

export async function listIntegrationConnections(
  signal?: AbortSignal,
): Promise<IntegrationConnectionItem[]> {
  const res = await apiFetch("/api/integrations/connections", signal ? { signal } : undefined);
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to load connections (HTTP ${String(res.status)})`,
    );
  }
  const body = (await res.json()) as { items: IntegrationConnectionItem[] };
  return body.items;
}

export async function createIntegrationConnection(input: {
  connectorType: string;
  connectionName: string;
  grantedScopes?: string[];
  config?: Record<string, unknown>;
}): Promise<IntegrationConnectionItem> {
  const res = await apiFetch("/api/integrations/connections", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to create connection (HTTP ${String(res.status)})`,
    );
  }
  const body = (await res.json()) as { connection: IntegrationConnectionItem };
  return body.connection;
}

export interface DriveFolderItem {
  id: string;
  name: string;
  parents: string[];
  driveId: string | null;
  modifiedTime: string | null;
  webViewLink: string | null;
}

export interface IntegrationCheckpointSummary {
  hasIncrementalCursor: boolean;
  lastCursorSyncAt: string | null;
  watchChannelActive: boolean;
  watchChannelExpiresAt: string | null;
}

export interface IntegrationResourceCounts {
  active: number;
  deleted: number;
  excluded: number;
  accessLost: number;
}

export interface IntegrationResourceMappingItem {
  id: string;
  externalResourceId: string;
  externalResourceType: string;
  documentId: string | null;
  logicalDocumentId: string | null;
  externalRevision: string | null;
  syncState: string;
  sourceModifiedAt: string | null;
  lastIngestedAt: string | null;
  title: string | null;
}

export interface IntegrationConnectionStatusPayload {
  connection: IntegrationConnectionItem;
  recentRuns: IntegrationSyncRunItem[];
  recentErrors: IntegrationEventItem[];
  checkpointSummary?: IntegrationCheckpointSummary;
  resourceCounts?: IntegrationResourceCounts;
}

export interface IntegrationConnectionDetailPayload {
  connection: IntegrationConnectionItem;
  recentRuns: IntegrationSyncRunItem[];
  recentEvents: IntegrationEventItem[];
  checkpointSummary?: IntegrationCheckpointSummary;
  syncedResources?: IntegrationResourceMappingItem[];
}

export async function getIntegrationConnectionStatus(
  connectionId: string,
  signal?: AbortSignal,
): Promise<IntegrationConnectionStatusPayload> {
  const res = await apiFetch(
    `/api/integrations/connections/${encodeURIComponent(connectionId)}/status`,
    signal ? { signal } : undefined,
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to load connection status (HTTP ${String(res.status)})`,
    );
  }
  return (await res.json()) as IntegrationConnectionStatusPayload;
}

export async function getIntegrationConnectionDetail(
  connectionId: string,
  signal?: AbortSignal,
): Promise<IntegrationConnectionDetailPayload> {
  const res = await apiFetch(
    `/api/integrations/connections/${encodeURIComponent(connectionId)}`,
    signal ? { signal } : undefined,
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to load connection details (HTTP ${String(res.status)})`,
    );
  }
  return (await res.json()) as IntegrationConnectionDetailPayload;
}

export async function startGoogleDriveOAuth(input?: {
  connectionId?: string;
  connectionName?: string;
  scopeProfile?: "drive.file" | "drive.readonly";
}): Promise<{
  authorizationUrl: string;
  state: string;
  expiresAt: string;
  scopeProfile: "drive.file" | "drive.readonly";
}> {
  const res = await apiFetch("/api/integrations/google-drive/oauth/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input ?? {}),
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to start Google OAuth (HTTP ${String(res.status)})`,
    );
  }
  return (await res.json()) as {
    authorizationUrl: string;
    state: string;
    expiresAt: string;
    scopeProfile: "drive.file" | "drive.readonly";
  };
}

export async function listGoogleDriveFolders(
  connectionId: string,
  opts?: { parentFolderId?: string; query?: string; pageToken?: string; signal?: AbortSignal },
): Promise<{ folders: DriveFolderItem[]; nextPageToken: string | null }> {
  const params = new URLSearchParams();
  if (opts?.parentFolderId) params.set("parentFolderId", opts.parentFolderId);
  if (opts?.query) params.set("query", opts.query);
  if (opts?.pageToken) params.set("pageToken", opts.pageToken);
  const qs = params.toString();
  const res = await apiFetch(
    `/api/integrations/connections/${encodeURIComponent(connectionId)}/folders${qs ? `?${qs}` : ""}`,
    opts?.signal ? { signal: opts.signal } : undefined,
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to list Google Drive folders (HTTP ${String(res.status)})`,
    );
  }
  return (await res.json()) as { folders: DriveFolderItem[]; nextPageToken: string | null };
}

export async function updateGoogleDriveFolders(
  connectionId: string,
  input: { folderIds: string[]; includeSubfolders?: boolean; mode?: "merge" | "replace" },
): Promise<IntegrationConnectionItem> {
  const res = await apiFetch(
    `/api/integrations/connections/${encodeURIComponent(connectionId)}/folders`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to save folder selection (HTTP ${String(res.status)})`,
    );
  }
  const body = (await res.json()) as { connection: IntegrationConnectionItem };
  return body.connection;
}

export async function registerGoogleDriveWatch(
  connectionId: string,
): Promise<{ channelId: string; expiresAt: string | null }> {
  const res = await apiFetch(
    `/api/integrations/connections/${encodeURIComponent(connectionId)}/watch`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    },
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ??
        `Failed to register Drive watch channel (HTTP ${String(res.status)})`,
    );
  }
  return (await res.json()) as { channelId: string; expiresAt: string | null };
}

export async function triggerIntegrationSync(
  connectionId: string,
  mode = "validation",
): Promise<{ run: IntegrationSyncRunItem }> {
  const res = await apiFetch(
    `/api/integrations/connections/${encodeURIComponent(connectionId)}/sync`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
    },
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to trigger integration sync (HTTP ${String(res.status)})`,
    );
  }
  return (await res.json()) as { run: IntegrationSyncRunItem };
}

export async function disconnectIntegrationConnection(
  connectionId: string,
): Promise<IntegrationConnectionItem> {
  const res = await apiFetch(
    `/api/integrations/connections/${encodeURIComponent(connectionId)}/disconnect`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    },
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(
      errBody.error?.message ?? `Failed to disconnect integration (HTTP ${String(res.status)})`,
    );
  }
  const body = (await res.json()) as { connection: IntegrationConnectionItem };
  return body.connection;
}

export function uploadDocumentWithProgress(
  file: File,
  onProgress: (percent: number) => void,
): Promise<DocumentItem> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE}/api/documents`);
    xhr.withCredentials = true;
    if (selectedOrgHeaderId) {
      xhr.setRequestHeader("X-Organization-Id", selectedOrgHeaderId);
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };

    xhr.onload = () => {
      try {
        const parsed = JSON.parse(xhr.responseText) as { document?: DocumentItem } & ApiErrorBody;
        if (xhr.status >= 200 && xhr.status < 300 && parsed.document) {
          onProgress(100);
          resolve(parsed.document);
          return;
        }
        reject(new Error(parsed.error?.message ?? `Upload failed (HTTP ${String(xhr.status)})`));
      } catch {
        reject(new Error(`Upload failed (HTTP ${String(xhr.status)})`));
      }
    };

    xhr.onerror = () => {
      reject(new Error("Network error while uploading document"));
    };

    const formData = new FormData();
    formData.append("file", file);
    xhr.send(formData);
  });
}
