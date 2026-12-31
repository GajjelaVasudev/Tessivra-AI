import type {
  ChangeAnalysisItem,
  DocumentSourceProvenanceItem,
  ImpactFindingItem,
  KnowledgeRelationshipItem,
} from "@/lib/api";

export type EnrichedContradictionItem = KnowledgeRelationshipItem & {
  changeAnalysisId?: string | null;
  analysisGeneration?: number | null;
  sourceSection?: string | null;
  targetSection?: string | null;
  isHistoricalContext?: boolean;
};

export interface PartitionedContradictions {
  active: EnrichedContradictionItem[];
  historical: EnrichedContradictionItem[];
}

export interface GroupedImpactFindingItem {
  groupKey: string;
  analysisId: string;
  claimChangeId: string;
  affectedDocumentId: string;
  affectedDocumentFilename: string;
  affectedSource?: DocumentSourceProvenanceItem;
  impactClassification: string;
  impactCategory: string;
  relationshipType: string;
  highestSeverity: string;
  maxConfidence: number | null;
  affectedTeams: string[];
  affectedProcesses: string[];
  recommendedAction: string;
  reason: string;
  claimCount: number;
  pendingCount: number;
  approvedCount: number;
  rejectedCount: number;
  claims: ImpactFindingItem[];
}

export interface ImpactSummaryMetrics {
  confirmedOutdated: number;
  potentiallyAffected: number;
  uncertainLinks: number;
  relatedUnaffected: number;
  highOrCritical: number;
  uniqueDocuments: number;
}

const SEVERITY_ORDER: Record<string, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

const CLASSIFICATION_ORDER: Record<string, number> = {
  confirmed_outdated: 3,
  potentially_affected: 2,
  related_unaffected: 1,
};

const RELATIONSHIP_ORDER: Record<string, number> = {
  direct: 3,
  indirect: 2,
  uncertain: 1,
};

function normalizeRemediationBucket(action: string, category: string): string {
  const trimmed = action.trim().toLowerCase();
  if (/^update\s+/i.test(trimmed)) return `update:${category}`;
  if (/^reconcile\s+/i.test(trimmed)) return `reconcile:${category}`;
  if (/^remove\s+/i.test(trimmed)) return `remove:${category}`;
  if (/^(?:review|verify)\s+/i.test(trimmed)) return `review:${category}`;
  if (/^triage\s+/i.test(trimmed)) return `triage:${category}`;
  return `${category}:${trimmed.slice(0, 48)}`;
}

export function groupImpactFindingsByDocument(
  findings: ImpactFindingItem[],
): GroupedImpactFindingItem[] {
  const groups = new Map<string, ImpactFindingItem[]>();
  for (const finding of findings) {
    const category = finding.impactCategory ?? "obligation_change";
    const actionBucket =
      finding.impactClassification === "related_unaffected"
        ? "unaffected"
        : normalizeRemediationBucket(finding.recommendedAction, category);
    const key = `${finding.affectedDocumentId}::${finding.claimChangeId}::${finding.impactClassification}::${actionBucket}`;
    const existing = groups.get(key);
    if (existing) {
      existing.push(finding);
    } else {
      groups.set(key, [finding]);
    }
  }

  const out: GroupedImpactFindingItem[] = [];
  for (const [groupKey, groupClaims] of groups.entries()) {
    const sortedClaims = [...groupClaims].sort((a, b) => {
      const sevDiff =
        (SEVERITY_ORDER[b.severity ?? ""] ?? 0) - (SEVERITY_ORDER[a.severity ?? ""] ?? 0);
      if (sevDiff !== 0) return sevDiff;
      const confDiff = (b.confidence ?? 0) - (a.confidence ?? 0);
      if (confDiff !== 0) return confDiff;
      return a.id.localeCompare(b.id);
    });

    const lead = sortedClaims[0];
    if (!lead) continue;
    const teamSet = new Set<string>();
    const processSet = new Set<string>();
    let maxConfidence: number | null = null;
    let highestSeverity = lead.severity ?? "low";
    let strongestRelationship = lead.relationshipType ?? "indirect";
    let pendingCount = 0;
    let approvedCount = 0;
    let rejectedCount = 0;

    for (const c of sortedClaims) {
      for (const t of c.affectedTeams) teamSet.add(t);
      for (const p of c.affectedProcesses) processSet.add(p);
      if (c.confidence !== null && (maxConfidence === null || c.confidence > maxConfidence)) {
        maxConfidence = c.confidence;
      }
      if ((SEVERITY_ORDER[c.severity ?? ""] ?? 0) > (SEVERITY_ORDER[highestSeverity] ?? 0)) {
        highestSeverity = c.severity ?? highestSeverity;
      }
      if (
        (RELATIONSHIP_ORDER[c.relationshipType ?? ""] ?? 0) >
        (RELATIONSHIP_ORDER[strongestRelationship] ?? 0)
      ) {
        strongestRelationship = c.relationshipType ?? strongestRelationship;
      }
      if (c.reviewStatus === "approved") approvedCount += 1;
      else if (c.reviewStatus === "rejected") rejectedCount += 1;
      else pendingCount += 1;
    }

    out.push({
      groupKey,
      analysisId: lead.analysisId,
      claimChangeId: lead.claimChangeId,
      affectedDocumentId: lead.affectedDocumentId,
      affectedDocumentFilename: lead.affectedDocumentFilename,
      ...(lead.affectedSource ? { affectedSource: lead.affectedSource } : {}),
      impactClassification: lead.impactClassification,
      impactCategory: lead.impactCategory ?? "obligation_change",
      relationshipType: strongestRelationship,
      highestSeverity,
      maxConfidence,
      affectedTeams: [...teamSet].sort(),
      affectedProcesses: [...processSet].sort(),
      recommendedAction: lead.recommendedAction,
      reason:
        sortedClaims.length === 1
          ? lead.reason
          : `${String(sortedClaims.length)} claims in "${lead.affectedDocumentFilename}" match this remediation group. ${lead.reason}`,
      claimCount: sortedClaims.length,
      pendingCount,
      approvedCount,
      rejectedCount,
      claims: sortedClaims,
    });
  }

  return out.sort((a, b) => {
    const classDiff =
      (CLASSIFICATION_ORDER[b.impactClassification] ?? 0) -
      (CLASSIFICATION_ORDER[a.impactClassification] ?? 0);
    if (classDiff !== 0) return classDiff;
    const sevDiff =
      (SEVERITY_ORDER[b.highestSeverity] ?? 0) - (SEVERITY_ORDER[a.highestSeverity] ?? 0);
    if (sevDiff !== 0) return sevDiff;
    const confDiff = (b.maxConfidence ?? 0) - (a.maxConfidence ?? 0);
    if (confDiff !== 0) return confDiff;
    return a.affectedDocumentFilename.localeCompare(b.affectedDocumentFilename);
  });
}

export function summarizeImpactFindings(findings: ImpactFindingItem[]): ImpactSummaryMetrics {
  const docIds = new Set<string>();
  let confirmedOutdated = 0;
  let potentiallyAffected = 0;
  let uncertainLinks = 0;
  let relatedUnaffected = 0;
  let highOrCritical = 0;

  for (const f of findings) {
    docIds.add(f.affectedDocumentId);
    if (f.impactClassification === "confirmed_outdated") confirmedOutdated += 1;
    else if (f.impactClassification === "potentially_affected") potentiallyAffected += 1;
    else relatedUnaffected += 1;

    if (f.relationshipType === "uncertain") uncertainLinks += 1;
    if (f.severity === "high" || f.severity === "critical") highOrCritical += 1;
  }

  return {
    confirmedOutdated,
    potentiallyAffected,
    uncertainLinks,
    relatedUnaffected,
    highOrCritical,
    uniqueDocuments: docIds.size,
  };
}

/**
 * Separates contradictions relevant to the selected analysis context from historical
 * prior-generation, non-operational (demo/future), or dismissed contradictions without
 * mutating or deleting any underlying records.
 */
export function partitionContradictionsForAnalysis(
  contradictions: EnrichedContradictionItem[],
  selectedAnalysis: ChangeAnalysisItem | null,
): PartitionedContradictions {
  const active: EnrichedContradictionItem[] = [];
  const historical: EnrichedContradictionItem[] = [];

  for (const item of contradictions) {
    if (item.isHistoricalContext || item.status === "rejected") {
      historical.push(item);
      continue;
    }

    if (!selectedAnalysis) {
      active.push(item);
      continue;
    }

    const generationOk =
      item.analysisGeneration === null ||
      item.analysisGeneration === undefined ||
      item.analysisGeneration <= selectedAnalysis.analysisGeneration;
    const matchesAnalysisDocs =
      item.changeAnalysisId === selectedAnalysis.id ||
      item.sourceDocumentId === selectedAnalysis.newDocumentId ||
      item.targetDocumentId === selectedAnalysis.newDocumentId ||
      item.sourceDocumentId === selectedAnalysis.previousDocumentId ||
      item.targetDocumentId === selectedAnalysis.previousDocumentId;

    if (generationOk && matchesAnalysisDocs) {
      active.push(item);
    } else {
      historical.push(item);
    }
  }

  return { active, historical };
}
