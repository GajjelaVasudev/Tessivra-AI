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
  previousStatus: string;
  newStatus: string;
  decisionNote: string | null;
  reviewerIdentity: string;
  createdAt: string;
}

export interface ImpactFindingItem {
  id: string;
  analysisId: string;
  claimChangeId: string;
  affectedDocumentId: string;
  affectedDocumentFilename: string;
  affectedClaimId: string;
  affectedClaimStatement: string | null;
  impactClassification: "confirmed_outdated" | "potentially_affected" | "related_unaffected";
  affectedTeams: string[];
  affectedProcesses: string[];
  reason: string;
  recommendedAction: string;
  previousPolicyEvidence: EvidenceSnapshotItem[];
  updatedPolicyEvidence: EvidenceSnapshotItem[];
  affectedDocumentEvidence: EvidenceSnapshotItem[];
  confidence: number | null;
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
  previousExtractionRunId: string;
  newExtractionRunId: string;
  analysisGeneration: number;
  executionStatus: string;
  aiMode: string;
  modelName: string;
  changesDetectedCount: number | null;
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

export async function fetchApiHealth(signal?: AbortSignal): Promise<ApiHealthPayload> {
  const res = await fetch(`${API_BASE}/api/health`, signal ? { signal } : undefined);
  if (!res.ok) {
    throw new Error(`Backend API returned HTTP ${String(res.status)}`);
  }
  return (await res.json()) as ApiHealthPayload;
}

export async function fetchDbHealth(signal?: AbortSignal): Promise<DbHealthPayload> {
  const res = await fetch(`${API_BASE}/api/health/db`, signal ? { signal } : undefined);
  const body = (await res.json()) as DbHealthPayload;
  if (!res.ok && body.status === "error") {
    throw new Error(body.error?.message ?? `Database check failed (HTTP ${String(res.status)})`);
  }
  return body;
}

export async function listDocuments(signal?: AbortSignal): Promise<DocumentItem[]> {
  const res = await fetch(`${API_BASE}/api/documents`, signal ? { signal } : undefined);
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
  const res = await fetch(
    `${API_BASE}/api/documents/${encodeURIComponent(id)}`,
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
  const res = await fetch(`${API_BASE}/api/documents/${encodeURIComponent(id)}/reparse`, {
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
  const res = await fetch(`${API_BASE}/api/documents/${encodeURIComponent(id)}`, {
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
  const res = await fetch(`${API_BASE}/api/documents/${encodeURIComponent(id)}/extract`, {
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
  const res = await fetch(
    `${API_BASE}/api/extraction/status${query ? `?${query}` : ""}`,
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
  const res = await fetch(
    `${API_BASE}/api/claims${query ? `?${query}` : ""}`,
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
  input?: { note?: string; reviewer?: string },
): Promise<ClaimItem> {
  const endpoint = decision === "approved" ? "approve" : "reject";
  const res = await fetch(`${API_BASE}/api/claims/${encodeURIComponent(claimId)}/${endpoint}`, {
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
  const res = await fetch(
    `${API_BASE}/api/documents/${encodeURIComponent(documentId)}/versions/link`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        previousDocumentId,
        ...(logicalTitle ? { logicalTitle } : {}),
      }),
    },
  );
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
  const res = await fetch(`${API_BASE}/api/changes/compare`, {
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
  const res = await fetch(`${API_BASE}/api/changes`, signal ? { signal } : undefined);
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
  const res = await fetch(
    `${API_BASE}/api/changes/${encodeURIComponent(analysisId)}`,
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

export async function decideImpactFinding(
  findingId: string,
  decision: "approved" | "rejected",
  input?: { note?: string; reviewer?: string },
): Promise<ImpactFindingItem> {
  const endpoint = decision === "approved" ? "approve" : "reject";
  const res = await fetch(
    `${API_BASE}/api/impact-findings/${encodeURIComponent(findingId)}/${endpoint}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input ?? {}),
    },
  );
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

export function uploadDocumentWithProgress(
  file: File,
  onProgress: (percent: number) => void,
): Promise<DocumentItem> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE}/api/documents`);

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
