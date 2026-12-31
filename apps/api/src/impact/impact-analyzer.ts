import crypto from "node:crypto";
import type { ClaimDetailRecord } from "../db/extraction-repository.js";
import type {
  ConfidenceFactorsSnapshot,
  DocumentRow,
  EvidenceSnapshot,
  ImpactCategory,
  ImpactClassification,
  ImpactRelationshipType,
  ImpactSeverityLevel,
  KnowledgeEntityRow,
  KnowledgeRelationType,
  KnowledgeRelationshipRow,
} from "../db/schema.js";
import {
  extractDisjointMarkers,
  isExceptionClaim,
  setsHaveNonEmptyDisjointValues,
} from "../knowledge/contradiction-detector.js";
import {
  traverseOrganizationalDependencies,
  type DependencyPathResult,
} from "../knowledge/dependency-engine.js";
import { doEffectiveWindowsOverlap } from "../knowledge/temporal.js";
import type { DetectedClaimChange } from "./change-detector.js";
import {
  classifyClaimContext,
  extractDomainTokens,
  extractDurationSignals,
  extractGroundedTeamsAndProcesses,
  extractNumericSignals,
  extractRuleSignals,
  toEvidenceSnapshots,
} from "./rule-signals.js";

export interface DocumentSourceProvenance {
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

export interface CandidateDocumentClaims {
  document: DocumentRow;
  claims: ClaimDetailRecord[];
  sourceProvenance?: DocumentSourceProvenance;
}

export interface ImpactKnowledgeGraphContext {
  entities: KnowledgeEntityRow[];
  relationships: KnowledgeRelationshipRow[];
}

export interface DetectedImpactFinding {
  claimChangeFingerprint: string;
  changedClaimId: string | null;
  affectedDocumentId: string;
  affectedClaimId: string;
  impactClassification: ImpactClassification;
  impactCategory: ImpactCategory;
  relationshipType: ImpactRelationshipType;
  relationshipExplanation: string;
  previousRuleSummary: string | null;
  revisedRuleSummary: string | null;
  affectedTeams: string[];
  affectedProcesses: string[];
  matchedEntityIds: string[];
  reason: string;
  recommendedAction: string;
  previousPolicyEvidence: EvidenceSnapshot[];
  updatedPolicyEvidence: EvidenceSnapshot[];
  affectedDocumentEvidence: EvidenceSnapshot[];
  confidence: number;
  confidenceRationale: string;
  confidenceFactors: ConfidenceFactorsSnapshot;
  severity: ImpactSeverityLevel;
  severityRationale: string;
  findingFingerprint: string;
}

const GENERIC_NON_DOMAIN_TOKENS = new Set([
  "customer",
  "customers",
  "employee",
  "employees",
  "agent",
  "agents",
  "standard",
  "process",
  "processing",
  "support",
  "billing",
  "operations",
  "training",
  "general",
  "company",
  "organization",
  "notice",
  "notification",
  "date",
  "updated",
  "owner",
  "ownership",
  "version",
  "document",
  "fictional",
  "sample",
  "testing",
  "december",
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "verified",
  "verify",
  "verification",
  "confirm",
  "confirmed",
  "confirming",
  "claim",
  "claims",
  "evidence",
  "record",
  "recorded",
  "recording",
  "sections",
  "workflow",
  "workflows",
  "outcome",
  "outcomes",
  "details",
  "information",
  "check",
  "checking",
  "determine",
  "history",
  "historical",
  "system",
  "user",
  "users",
  "admin",
  "analysis",
  "decision",
  "decisions",
  "report",
  "reports",
]);

const METADATA_OR_DISCLAIMER_CLAIM_PATTERN =
  /\b(?:fictional\s+sample\s+content|not\s+a\s+real\s+(?:company\s+)?policy|for\s+testing\s+purposes)\b|^(?:document\s+ownership\s+is\s+assigned\s+to|the\s+(?:owner|author|last\s+updated\s+date|effective\s+date)\s+of\s+(?:the\s+)?(?:document|policy|sop|standard\s+operating\s+procedure|procedure|faq)\b|document\s+was\s+last\s+updated\s+on\b|(?:customer\s+refund\s+policy|support\s+standard\s+operating\s+procedure)\s+(?:is\s+owned\s+by|has\s+effective\s+date|is\s+designated\s+as)\b)/i;

const EXPLICIT_POLICY_DEPENDENCY_PATTERN =
  /\b(?:implements|governed\s+by|pursuant\s+to|in\s+accordance\s+with|depends\s+on|must\s+be\s+reviewed\s+(?:if|when|upon)|reviewed\s+(?:if|when|upon)\s+(?:the\s+)?(?:[\w\s()-]{0,40}?)policy\s+changes?)\b/i;

const EXPLICIT_EXCEPTION_CARVEOUT_PATTERN =
  /\b(?:exception|outside\s+the\s+.*window|non-?refundable|manager\s+approval|unless|except|carve-?out)\b/i;

function isNonOperationalMetadataClaim(record: ClaimDetailRecord): boolean {
  if (record.claim.validationStatus === "rejected") {
    return true;
  }
  if (
    record.claim.validationIssues.some(
      (i) => i.startsWith("SYNTHETIC_DISCLAIMER") || i.startsWith("METADATA_NOT_OPERATIONAL"),
    )
  ) {
    return true;
  }
  const combined = `${record.claim.claimStatement} ${record.evidence.map((e) => e.evidence.verbatimQuote).join(" ")}`;
  if (METADATA_OR_DISCLAIMER_CLAIM_PATTERN.test(combined)) {
    return true;
  }
  return false;
}

function extractCoreDomainTopics(text: string): string[] {
  return extractDomainTokens(text).filter((tok) => !GENERIC_NON_DOMAIN_TOKENS.has(tok));
}

function buildFindingFingerprint(input: {
  analysisGeneration?: number;
  claimChangeFingerprint: string;
  changedClaimId: string | null;
  affectedDocumentId: string;
  affectedClaimId: string;
  relationshipType: ImpactRelationshipType;
}): string {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        analysisGeneration: input.analysisGeneration ?? 1,
        claimChangeFingerprint: input.claimChangeFingerprint,
        changedClaimId: input.changedClaimId ?? null,
        affectedDocumentId: input.affectedDocumentId,
        affectedClaimId: input.affectedClaimId,
        relationshipType: input.relationshipType,
      }),
    )
    .digest("hex");
}

function textMatchesNumericOrDurationValue(text: string, targetValue: string | null): boolean {
  if (!targetValue) return false;

  const targetDurations = extractDurationSignals(targetValue);
  const textDurations = extractDurationSignals(text);
  if (targetDurations.length > 0 && textDurations.length > 0) {
    for (const td of targetDurations) {
      if (
        textDurations.some((cand) => Math.abs(cand.normalizedDays - td.normalizedDays) <= 0.001)
      ) {
        return true;
      }
    }
  }

  const targetNums = extractNumericSignals(targetValue);
  const textNums = extractNumericSignals(text);
  if (targetNums.length > 0 && textNums.length > 0) {
    for (const tn of targetNums) {
      if (textNums.some((cand) => cand.unit === tn.unit && cand.amount === tn.amount)) {
        return true;
      }
    }
  }

  return false;
}

interface GraphIndex {
  entityById: Map<string, KnowledgeEntityRow>;
  entityIdsByClaimId: Map<string, Set<string>>;
  teamEntityIdsByClaimId: Map<string, Set<string>>;
  processEntityIdsByClaimId: Map<string, Set<string>>;
  claimPairContradictions: Set<string>;
}

function addToSetMap(map: Map<string, Set<string>>, key: string, value: string): void {
  const existing = map.get(key) ?? new Set<string>();
  existing.add(value);
  map.set(key, existing);
}

function buildGraphIndex(context?: ImpactKnowledgeGraphContext): GraphIndex {
  const entityById = new Map<string, KnowledgeEntityRow>();
  const entityIdsByClaimId = new Map<string, Set<string>>();
  const teamEntityIdsByClaimId = new Map<string, Set<string>>();
  const processEntityIdsByClaimId = new Map<string, Set<string>>();
  const claimPairContradictions = new Set<string>();

  if (!context) {
    return {
      entityById,
      entityIdsByClaimId,
      teamEntityIdsByClaimId,
      processEntityIdsByClaimId,
      claimPairContradictions,
    };
  }

  for (const ent of context.entities) {
    entityById.set(ent.id, ent);
  }

  for (const rel of context.relationships) {
    if (rel.status === "rejected" || rel.status === "superseded") {
      continue;
    }

    if (rel.relationType === "contradicts_claim" && rel.sourceClaimId && rel.targetClaimId) {
      const pair =
        rel.sourceClaimId < rel.targetClaimId
          ? `${rel.sourceClaimId}::${rel.targetClaimId}`
          : `${rel.targetClaimId}::${rel.sourceClaimId}`;
      claimPairContradictions.add(pair);
    }

    const claimEndpoint = rel.sourceClaimId ?? rel.targetClaimId;
    const entityEndpoint = rel.targetEntityId ?? rel.sourceEntityId;
    if (!claimEndpoint || !entityEndpoint) continue;

    const entity = entityById.get(entityEndpoint);
    if (!entity) continue;

    addToSetMap(entityIdsByClaimId, claimEndpoint, entity.id);
    if (
      rel.relationType === "affects_team" ||
      rel.relationType === "owned_by" ||
      rel.relationType === "enforced_by" ||
      entity.entityType === "team" ||
      entity.entityType === "role"
    ) {
      addToSetMap(teamEntityIdsByClaimId, claimEndpoint, entity.id);
    }
    if (
      rel.relationType === "affects_process" ||
      rel.relationType === "governs" ||
      entity.entityType === "process"
    ) {
      addToSetMap(processEntityIdsByClaimId, claimEndpoint, entity.id);
    }
  }

  return {
    entityById,
    entityIdsByClaimId,
    teamEntityIdsByClaimId,
    processEntityIdsByClaimId,
    claimPairContradictions,
  };
}

function classifyImpactCategory(input: {
  change: DetectedClaimChange;
  changedClaim?: ClaimDetailRecord;
  affectedClaim: ClaimDetailRecord;
  hasContradictionEdge: boolean;
}): ImpactCategory {
  if (input.change.changeType === "removed") return "rule_removal";
  if (input.change.changeType === "added") return "rule_addition";
  if (input.change.changeField === "duration") return "deadline_shift";

  const cat = input.changedClaim?.claim.category ?? input.affectedClaim.claim.category;
  if (cat === "prohibition" || cat === "penalty_consequence") return "prohibition_change";
  if (cat === "definition") return "definition_change";
  if (cat === "procedure") return "procedure_change";
  if (input.change.changeField === "scope") return "scope_change";
  if (input.hasContradictionEdge) return "contradiction_risk";
  return "obligation_change";
}

function computeDeterministicConfidence(factors: ConfidenceFactorsSnapshot): {
  confidence: number;
  rationale: string;
} {
  let score = 0.25 * factors.evidenceCompleteness;
  const reasons: string[] = [`evidence completeness=${String(factors.evidenceCompleteness)}`];

  if (factors.exactClaimSupersession) {
    score += 0.18;
    reasons.push("exact claim supersession verified");
  }

  if (factors.relationshipDirectness === "direct") {
    score += 0.42;
    reasons.push("direct rule/value correspondence");
  } else if (factors.relationshipDirectness === "indirect") {
    score += 0.24;
    reasons.push("indirect shared topic/entity dependency");
  } else {
    score += 0.1;
    reasons.push("uncertain/tangential linkage");
  }

  if (factors.directEntityMatches > 0) {
    const bonus = Math.min(0.1, factors.directEntityMatches * 0.05);
    score += bonus;
    reasons.push(`${String(factors.directEntityMatches)} KB entity link(s)`);
  }

  if (
    factors.scopeJurisdictionCompatible &&
    factors.effectiveDateCompatible &&
    factors.exceptionCompatible
  ) {
    score += 0.05;
    reasons.push("compatible scope, jurisdiction, dates, and exceptions");
  } else if (!factors.exceptionCompatible) {
    score -= 0.08;
    reasons.push("exception/general-rule asymmetry requires review");
  }

  const bounded = Math.round(Math.max(0.25, Math.min(0.98, score)) * 100) / 100;
  return {
    confidence: bounded,
    rationale: `Heuristic certainty score ${String(Math.round(bounded * 100))}/100 (non-probabilistic) computed deterministically from: ${reasons.join("; ")}.`,
  };
}

function computeIndependentSeverity(input: {
  impactClassification: ImpactClassification;
  relationshipType: ImpactRelationshipType;
  impactCategory: ImpactCategory;
  changeSignificance: DetectedClaimChange["significance"];
  affectedClaim: ClaimDetailRecord;
  affectedTeamsCount: number;
  hasContradictionEdge: boolean;
}): { severity: ImpactSeverityLevel; rationale: string } {
  // Severity measures operational/regulatory consequence independently from verification confidence.
  if (input.impactClassification === "related_unaffected") {
    return {
      severity: "low",
      rationale:
        "Low consequence severity: target document already aligns with or is not materially altered by the revised rule; no urgent operational remediation required.",
    };
  }

  const isProhibitionOrPenalty =
    input.impactCategory === "prohibition_change" ||
    input.affectedClaim.claim.category === "prohibition" ||
    input.affectedClaim.claim.category === "penalty_consequence";
  const isExternalObligation =
    input.impactCategory === "deadline_shift" ||
    isProhibitionOrPenalty ||
    /customer|consumer|public|statutory|faq|template/i.test(input.affectedClaim.documentFilename);

  if (
    input.impactClassification === "confirmed_outdated" &&
    (isProhibitionOrPenalty ||
      (input.changeSignificance === "high" && input.hasContradictionEdge && isExternalObligation))
  ) {
    return {
      severity: "critical",
      rationale:
        "Critical consequence severity: confirmed outdated provision conflicts directly with an active high-impact/prohibition/external rule.",
    };
  }

  if (
    input.impactClassification === "confirmed_outdated" ||
    (input.relationshipType === "direct" && isProhibitionOrPenalty)
  ) {
    return {
      severity: "high",
      rationale: `High consequence severity: ${
        input.impactClassification === "confirmed_outdated"
          ? "confirmed stale value"
          : "direct prohibition/penalty impact"
      } in "${input.affectedClaim.documentFilename}" affecting active ${input.affectedTeamsCount > 0 ? "team/customer workflows" : "obligations"}.`,
    };
  }

  if (input.relationshipType === "indirect") {
    return {
      severity: "medium",
      rationale:
        "Medium consequence severity: explicit indirect policy dependency requires review without confirmed stale threshold conflict.",
    };
  }

  if (input.relationshipType === "uncertain" && input.affectedTeamsCount > 0) {
    return {
      severity: "medium",
      rationale:
        "Medium consequence severity: uncertain exception or scoped workflow dependency involves active team responsibilities and warrants review.",
    };
  }

  return {
    severity: "low",
    rationale:
      "Low consequence severity: indirect or uncertain contextual reference with limited direct operational exposure.",
  };
}

/**
 * Supported relationship types for bounded multi-hop impact propagation.
 * Excludes contradiction, supersession, document-membership, evidence, and person-member edges
 * so indirect propagation follows meaningful organizational dependencies only.
 */
const SUPPORTED_IMPACT_DEPENDENCY_RELATION_TYPES: KnowledgeRelationType[] = [
  "governs",
  "applies_to",
  "owned_by",
  "enforced_by",
  "affects_process",
  "affects_team",
  "owns",
  "contains_workflow",
  "uses_system",
  "describes_process",
  "supports_claim",
  "depends_on",
  "has_department",
  "has_team",
  "has_role",
];

function isBetterDependencyPath(
  candidate: DependencyPathResult,
  existing: DependencyPathResult | undefined,
): boolean {
  if (!existing) return true;
  if (candidate.allVerified !== existing.allVerified) {
    return candidate.allVerified;
  }
  if (candidate.depth !== existing.depth) {
    return candidate.depth < existing.depth;
  }
  return candidate.propagatedConfidence > existing.propagatedConfidence;
}

export function analyzeOrganizationalImpact(input: {
  changes: DetectedClaimChange[];
  candidateDocuments: CandidateDocumentClaims[];
  previousClaims?: ClaimDetailRecord[];
  newClaims?: ClaimDetailRecord[];
  knowledgeGraph?: ImpactKnowledgeGraphContext;
  analysisGeneration?: number;
  organizationId?: string;
}): DetectedImpactFinding[] {
  const findings: DetectedImpactFinding[] = [];
  const seenFingerprints = new Set<string>();
  const graph = buildGraphIndex(input.knowledgeGraph);

  const claimLookup = new Map<string, ClaimDetailRecord>();
  for (const c of input.previousClaims ?? []) claimLookup.set(c.claim.id, c);
  for (const c of input.newClaims ?? []) claimLookup.set(c.claim.id, c);

  for (const change of input.changes) {
    const prevClaimRecord = change.previousClaimId
      ? claimLookup.get(change.previousClaimId)
      : undefined;
    const newClaimRecord = change.newClaimId ? claimLookup.get(change.newClaimId) : undefined;
    const changedClaimRecord = newClaimRecord ?? prevClaimRecord;

    const changeDomainSource = [
      change.affectedConcept,
      changedClaimRecord?.claim.applicabilityScope ?? "",
      ...change.previousEvidence.map((e) => e.verbatimQuote),
      ...change.newEvidence.map((e) => e.verbatimQuote),
    ].join(" ");
    const changeCoreTopics = new Set(extractCoreDomainTopics(changeDomainSource));
    const changeMarkers = extractDisjointMarkers(changeDomainSource);
    const changedIsException = changedClaimRecord ? isExceptionClaim(changedClaimRecord) : false;

    // Collect KB entities attached to either previousClaimId or newClaimId
    const changedEntityIds = new Set<string>();
    if (change.previousClaimId) {
      for (const id of graph.entityIdsByClaimId.get(change.previousClaimId) ?? []) {
        changedEntityIds.add(id);
      }
    }
    if (change.newClaimId) {
      for (const id of graph.entityIdsByClaimId.get(change.newClaimId) ?? []) {
        changedEntityIds.add(id);
      }
    }

    if (changeCoreTopics.size === 0 && changedEntityIds.size === 0) {
      continue;
    }

    // Bounded, cycle-safe, tenant-scoped organizational dependency traversal from changed entities
    const transitivePathsByTargetEntityId = new Map<string, DependencyPathResult>();
    const orgId =
      input.organizationId ??
      input.candidateDocuments[0]?.document.organizationId ??
      input.knowledgeGraph?.entities[0]?.organizationId;
    if (input.knowledgeGraph && orgId && changedEntityIds.size > 0) {
      for (const rootEntityId of changedEntityIds) {
        const traversal = traverseOrganizationalDependencies({
          organizationId: orgId,
          rootEntityId,
          entities: input.knowledgeGraph.entities,
          relationships: input.knowledgeGraph.relationships,
          direction: "downstream",
          maxDepth: 3,
          maxPaths: 50,
          relationTypes: SUPPORTED_IMPACT_DEPENDENCY_RELATION_TYPES,
          includeUnverified: true,
        });
        for (const depPath of traversal.paths) {
          if (changedEntityIds.has(depPath.targetEntityId)) continue;
          const existing = transitivePathsByTargetEntityId.get(depPath.targetEntityId);
          if (isBetterDependencyPath(depPath, existing)) {
            transitivePathsByTargetEntityId.set(depPath.targetEntityId, depPath);
          }
        }
      }
    }

    for (const candidateDoc of input.candidateDocuments) {
      const candSyncState = candidateDoc.sourceProvenance?.syncState ?? null;
      if (candSyncState === "deleted" || candSyncState === "access_lost") {
        continue;
      }
      const candIsProposedPr =
        candidateDoc.sourceProvenance?.statusClassification === "proposed_change";
      const candIsReportedIssue =
        candidateDoc.sourceProvenance?.statusClassification === "reported_requirement";

      // For operational SOP/procedure documents, collect verified teams explicitly named in
      // operational claims of that same document so an individual SOP rule (e.g. a deadline step
      // without repeating the team name in the same sentence) still attributes to its SOP team.
      const isOperationalSopDoc =
        /\b(?:sop|standard\s+operating\s+procedure|procedure|runbook|playbook)\b/i.test(
          candidateDoc.document.filename,
        );
      const sopDocGroundedTeams = new Set<string>();
      if (isOperationalSopDoc) {
        for (const docClaim of candidateDoc.claims) {
          if (docClaim.evidence.length === 0 || isNonOperationalMetadataClaim(docClaim)) {
            continue;
          }
          if (classifyClaimContext(docClaim).kind !== "operational") {
            continue;
          }
          for (const eid of graph.teamEntityIdsByClaimId.get(docClaim.claim.id) ?? []) {
            const ent = graph.entityById.get(eid);
            if (ent) sopDocGroundedTeams.add(ent.canonicalName);
          }
          const claimGrounded = extractGroundedTeamsAndProcesses([
            docClaim.claim.subject,
            docClaim.claim.claimStatement,
            ...docClaim.evidence.map(
              (e) => `${e.sectionHeading ?? ""} ${e.evidence.verbatimQuote}`,
            ),
          ]);
          for (const t of claimGrounded.teams) sopDocGroundedTeams.add(t);
        }
      }

      for (const claimRecord of candidateDoc.claims) {
        // Never mark a document affected without verified supporting evidence or from metadata/disclaimers
        if (claimRecord.evidence.length === 0 || isNonOperationalMetadataClaim(claimRecord)) {
          continue;
        }

        const claimContext = classifyClaimContext(claimRecord);
        if (
          claimContext.kind === "illustrative_or_demo" ||
          claimContext.kind === "historical_or_superseded"
        ) {
          continue;
        }

        const claimSig = extractRuleSignals(claimRecord);
        const claimCombinedText = [
          candidateDoc.document.filename,
          claimRecord.claim.subject,
          claimRecord.claim.predicate,
          claimRecord.claim.objectValue,
          claimRecord.claim.claimStatement,
          claimRecord.claim.applicabilityScope ?? "",
          claimRecord.claim.conditions.join(" "),
          ...claimRecord.evidence.map((e) => e.evidence.verbatimQuote),
        ].join(" ");

        const candMarkers = extractDisjointMarkers(claimCombinedText);
        if (
          setsHaveNonEmptyDisjointValues(candMarkers.jurisdictions, changeMarkers.jurisdictions) ||
          setsHaveNonEmptyDisjointValues(candMarkers.scopes, changeMarkers.scopes)
        ) {
          continue;
        }

        if (
          changedClaimRecord &&
          !doEffectiveWindowsOverlap(
            {
              validFrom: changedClaimRecord.claim.validFrom,
              validUntil: changedClaimRecord.claim.validUntil,
            },
            { validFrom: claimRecord.claim.validFrom, validUntil: claimRecord.claim.validUntil },
          )
        ) {
          continue;
        }

        const claimCoreTopics = extractCoreDomainTopics(
          `${claimRecord.claim.subject} ${claimRecord.claim.predicate} ${claimRecord.claim.claimStatement} ${claimRecord.claim.sourceSection ?? ""} ${claimRecord.evidence.map((e) => `${e.sectionHeading ?? ""} ${e.evidence.verbatimQuote}`).join(" ")}`,
        );
        const sharedCoreTopics = claimCoreTopics.filter((tok) => changeCoreTopics.has(tok));
        const hasGroundedRefundTopic = claimCoreTopics.includes("refund");

        const candEntityIds =
          graph.entityIdsByClaimId.get(claimRecord.claim.id) ?? new Set<string>();
        const sharedEntityIds = [...candEntityIds].filter((id) => {
          if (!changedEntityIds.has(id)) return false;
          const ent = graph.entityById.get(id);
          if (ent?.canonicalName === "Refund Processing" && !hasGroundedRefundTopic) {
            return false;
          }
          return true;
        });

        const contradictionPairKeyA = change.newClaimId
          ? change.newClaimId < claimRecord.claim.id
            ? `${change.newClaimId}::${claimRecord.claim.id}`
            : `${claimRecord.claim.id}::${change.newClaimId}`
          : null;
        const hasContradictionEdge = Boolean(
          contradictionPairKeyA && graph.claimPairContradictions.has(contradictionPairKeyA),
        );

        // Require grounded core topic overlap OR explicit knowledge-graph claim/entity bridge
        let bestTransitivePath: DependencyPathResult | undefined;
        for (const eid of candEntityIds) {
          if (changedEntityIds.has(eid)) continue;
          const candidatePath = transitivePathsByTargetEntityId.get(eid);
          if (candidatePath && isBetterDependencyPath(candidatePath, bestTransitivePath)) {
            bestTransitivePath = candidatePath;
          }
        }

        if (
          sharedCoreTopics.length === 0 &&
          sharedEntityIds.length === 0 &&
          !hasContradictionEdge &&
          !bestTransitivePath
        ) {
          continue;
        }

        const isTransitiveOnlyMatch =
          sharedCoreTopics.length === 0 &&
          sharedEntityIds.length === 0 &&
          !hasContradictionEdge &&
          Boolean(bestTransitivePath);

        const candIsException = isExceptionClaim(claimRecord);
        const candHasExplicitException =
          candIsException && EXPLICIT_EXCEPTION_CARVEOUT_PATTERN.test(claimCombinedText);
        const exceptionMismatch =
          Boolean(changedClaimRecord) &&
          changedIsException !== candIsException &&
          (candHasExplicitException || !changedIsException);

        const referencesPreviousValue = textMatchesNumericOrDurationValue(
          claimCombinedText,
          change.previousValue,
        );
        const referencesUpdatedValue = textMatchesNumericOrDurationValue(
          claimCombinedText,
          change.newValue,
        );
        const hasPolicyDependencyRef = EXPLICIT_POLICY_DEPENDENCY_PATTERN.test(claimCombinedText);
        const hasExceptionReviewCue = EXPLICIT_EXCEPTION_CARVEOUT_PATTERN.test(claimCombinedText);
        const isDurationRuleChange =
          change.changeField === "duration" &&
          extractDurationSignals(change.previousValue ?? "").length > 0;

        let impactClassification: ImpactClassification;
        let relationshipType: ImpactRelationshipType;
        let relationshipExplanation: string;
        let reason: string;
        let recommendedAction: string;

        if (claimContext.kind === "ambiguous_context") {
          impactClassification = "potentially_affected";
          relationshipType = "uncertain";
          relationshipExplanation = `Uncertain historical vs active context: ${claimContext.reason}`;
          reason = `Document "${candidateDoc.document.filename}" contains phrasing that mixes historical and active rule language for ${change.affectedConcept}; confirm whether this obligation remains active.`;
          recommendedAction = `Verify in "${candidateDoc.document.filename}" whether this statement reflects a historical baseline or an active rule requiring update.`;
        } else if (
          !isTransitiveOnlyMatch &&
          !candHasExplicitException &&
          (!exceptionMismatch || isDurationRuleChange) &&
          change.changeType === "modified" &&
          referencesPreviousValue &&
          !referencesUpdatedValue
        ) {
          impactClassification = "confirmed_outdated";
          relationshipType = "direct";
          relationshipExplanation = `Direct value & topic match: "${candidateDoc.document.filename}" cites superseded threshold "${change.previousValue ?? claimRecord.claim.objectValue}" sharing core topic(s) [${sharedCoreTopics.join(", ") || change.affectedConcept}]${sharedEntityIds.length > 0 ? ` and ${String(sharedEntityIds.length)} KB entity link(s)` : ""}.`;
          reason = `Document "${candidateDoc.document.filename}" still states "${change.previousValue ?? claimRecord.claim.objectValue}" for ${change.affectedConcept}, which changed to "${change.newValue ?? "updated rule"}".`;
          recommendedAction = `Update "${candidateDoc.document.filename}" from "${change.previousValue ?? "previous rule"}" to "${change.newValue ?? "updated rule"}".`;
        } else if (
          !exceptionMismatch &&
          change.changeType === "modified" &&
          referencesUpdatedValue &&
          !referencesPreviousValue
        ) {
          impactClassification = "related_unaffected";
          relationshipType = "direct";
          relationshipExplanation = `Direct alignment: "${candidateDoc.document.filename}" references ${change.affectedConcept} and already reflects updated value "${change.newValue ?? "current rule"}".`;
          reason = `Document "${candidateDoc.document.filename}" references ${change.affectedConcept} and already reflects "${change.newValue ?? "the updated value"}".`;
          recommendedAction = "No document update needed; already aligned with updated policy.";
        } else if (
          !isTransitiveOnlyMatch &&
          !exceptionMismatch &&
          change.changeType === "removed" &&
          referencesPreviousValue
        ) {
          impactClassification = "confirmed_outdated";
          relationshipType = "direct";
          relationshipExplanation = `Direct dependency on removed rule: "${candidateDoc.document.filename}" explicitly cites removed value "${change.previousValue ?? ""}".`;
          reason = `Document "${candidateDoc.document.filename}" still references removed rule value "${change.previousValue ?? ""}" for ${change.affectedConcept}.`;
          recommendedAction = `Remove or update stale reference to "${change.previousValue ?? change.affectedConcept}" in "${candidateDoc.document.filename}".`;
        } else if (hasContradictionEdge) {
          impactClassification = "confirmed_outdated";
          relationshipType = "direct";
          relationshipExplanation = `Direct knowledge graph link: active contradiction relationship exists between "${change.affectedConcept}" and this claim.`;
          reason = `Active conflict detected against "${candidateDoc.document.filename}" regarding ${change.affectedConcept}.`;
          recommendedAction = `Reconcile conflicting obligation in "${candidateDoc.document.filename}" with "${change.newValue ?? change.affectedConcept}".`;
        } else if (
          !isTransitiveOnlyMatch &&
          (hasPolicyDependencyRef ||
            hasExceptionReviewCue ||
            candHasExplicitException ||
            (claimSig.durations.length > 0 &&
              extractDurationSignals(change.newValue ?? "").length > 0))
        ) {
          impactClassification = "potentially_affected";
          relationshipType =
            hasPolicyDependencyRef || (!exceptionMismatch && sharedEntityIds.length > 0)
              ? "indirect"
              : "uncertain";
          relationshipExplanation = hasPolicyDependencyRef
            ? `Indirect policy dependency: "${candidateDoc.document.filename}" explicitly references or implements the changed policy.`
            : exceptionMismatch || hasExceptionReviewCue
              ? `Uncertain exception/verification relationship: provision in "${candidateDoc.document.filename}" depends on scope, verification, or exception handling for ${change.affectedConcept}.`
              : `Uncertain link: "${candidateDoc.document.filename}" mentions [${sharedCoreTopics.join(", ")}] with a different timeframe ("${claimSig.durations[0]?.formattedValue ?? claimRecord.claim.objectValue}").`;
          reason = `Document "${candidateDoc.document.filename}" references ${sharedCoreTopics.join(", ") || change.affectedConcept} (${claimSig.durations[0]?.formattedValue ?? claimRecord.claim.objectValue}) that should be verified against the updated ${change.affectedConcept}.`;
          recommendedAction = `Review section in "${candidateDoc.document.filename}" to verify whether this obligation depends on ${change.affectedConcept}.`;
        } else if (isTransitiveOnlyMatch && bestTransitivePath) {
          // Never convert an indirect or unverified dependency path into a confirmed_outdated impact
          impactClassification = "potentially_affected";
          relationshipType = bestTransitivePath.allVerified ? "indirect" : "uncertain";
          relationshipExplanation = `${bestTransitivePath.allVerified ? "Verified" : "Unverified"} organizational dependency path (depth ${String(bestTransitivePath.depth)}, conf ${(bestTransitivePath.propagatedConfidence * 100).toFixed(0)}%): ${bestTransitivePath.explanation}`;
          reason = `Document "${candidateDoc.document.filename}" is linked to ${change.affectedConcept} via an organizational dependency path reaching "${bestTransitivePath.targetEntityName}"${bestTransitivePath.allVerified ? "" : " (contains unverified relationship(s) requiring human review)"}.`;
          recommendedAction = `Review "${candidateDoc.document.filename}" to confirm whether the change to ${change.affectedConcept} propagates through "${bestTransitivePath.targetEntityName}".`;
        } else {
          impactClassification = "related_unaffected";
          relationshipType = "indirect";
          relationshipExplanation = `Related procedural/topic overlap across [${sharedCoreTopics.join(", ") || change.affectedConcept}] without referencing the superseded rule value or an explicit policy dependency.`;
          reason = `Document "${candidateDoc.document.filename}" shares general domain context (${sharedCoreTopics.join(", ") || "linked entities"}) with ${change.affectedConcept} without requiring an immediate rule change.`;
          recommendedAction = `No immediate rule change required; verify only if "${candidateDoc.document.filename}" workflow steps are affected.`;
        }

        if (bestTransitivePath && !isTransitiveOnlyMatch) {
          relationshipExplanation = `${relationshipExplanation} Organizational dependency path (depth ${String(bestTransitivePath.depth)}${bestTransitivePath.allVerified ? "" : ", unverified"}): ${bestTransitivePath.explanation}`;
        }

        if (candIsProposedPr && impactClassification === "confirmed_outdated") {
          impactClassification = "potentially_affected";
          relationshipType = "uncertain";
          relationshipExplanation = `Unmerged pull request proposal: "${candidateDoc.document.filename}" cites "${change.previousValue ?? claimRecord.claim.objectValue}" but is an unmerged GitHub PR (${candidateDoc.sourceProvenance?.externalResourceId ?? "PR"}), not implemented organizational policy.`;
          reason = `Unmerged PR "${candidateDoc.document.filename}" references superseded value "${change.previousValue ?? claimRecord.claim.objectValue}" for ${change.affectedConcept}; confirm before merging.`;
          recommendedAction = `Update or close unmerged PR "${candidateDoc.document.filename}" before merging so it aligns with "${change.newValue ?? "updated rule"}".`;
        } else if (candIsReportedIssue && impactClassification === "confirmed_outdated") {
          impactClassification = "potentially_affected";
          relationshipType = "uncertain";
          relationshipExplanation = `Reported GitHub issue: "${candidateDoc.document.filename}" cites "${change.previousValue ?? claimRecord.claim.objectValue}" but is a reported issue (${candidateDoc.sourceProvenance?.externalResourceId ?? "Issue"}), not implemented organizational policy.`;
          reason = `GitHub issue "${candidateDoc.document.filename}" references superseded value "${change.previousValue ?? claimRecord.claim.objectValue}" for ${change.affectedConcept}; review during issue triage.`;
          recommendedAction = `Triage or update GitHub issue "${candidateDoc.document.filename}" against "${change.newValue ?? "updated rule"}".`;
        }

        // Gather teams & processes strictly from KB entity relationships and explicit claim text
        const teamSet = new Set<string>();
        const processSet = new Set<string>();
        const matchedEntityIdSet = new Set<string>(sharedEntityIds);
        if (bestTransitivePath) {
          matchedEntityIdSet.add(bestTransitivePath.targetEntityId);
          for (const hop of bestTransitivePath.hops) {
            matchedEntityIdSet.add(hop.fromEntityId);
            matchedEntityIdSet.add(hop.toEntityId);
            if (hop.verified) {
              if (hop.toEntityType === "team" || hop.toEntityType === "department") {
                teamSet.add(hop.toEntityName);
              } else if (hop.toEntityType === "process" || hop.toEntityType === "workflow") {
                processSet.add(hop.toEntityName);
              }
            }
          }
        }

        for (const eid of graph.teamEntityIdsByClaimId.get(claimRecord.claim.id) ?? []) {
          const ent = graph.entityById.get(eid);
          if (ent) {
            teamSet.add(ent.canonicalName);
            matchedEntityIdSet.add(ent.id);
          }
        }
        for (const eid of graph.processEntityIdsByClaimId.get(claimRecord.claim.id) ?? []) {
          const ent = graph.entityById.get(eid);
          if (ent) {
            if (ent.canonicalName === "Refund Processing" && !hasGroundedRefundTopic) {
              continue;
            }
            processSet.add(ent.canonicalName);
            matchedEntityIdSet.add(ent.id);
          }
        }

        const groundedEntities = extractGroundedTeamsAndProcesses([
          claimRecord.claim.subject,
          claimRecord.claim.claimStatement,
          ...claimRecord.evidence.map(
            (e) => `${e.sectionHeading ?? ""} ${e.evidence.verbatimQuote}`,
          ),
        ]);
        for (const t of groundedEntities.teams) teamSet.add(t);
        for (const p of groundedEntities.processes) processSet.add(p);

        if (
          isOperationalSopDoc &&
          teamSet.size === 0 &&
          (impactClassification === "confirmed_outdated" ||
            impactClassification === "potentially_affected")
        ) {
          for (const t of sopDocGroundedTeams) {
            teamSet.add(t);
          }
        }

        const evidenceSideCount =
          (change.previousEvidence.length > 0 ? 1 : 0) +
          (change.newEvidence.length > 0 ? 1 : 0) +
          (claimRecord.evidence.length > 0 ? 1 : 0);
        const evidenceCompleteness = Math.round((evidenceSideCount / 3) * 100) / 100;

        const confidenceFactors: ConfidenceFactorsSnapshot = {
          exactClaimSupersession: Boolean(change.previousClaimId),
          directEntityMatches: sharedEntityIds.length,
          evidenceCompleteness,
          scopeJurisdictionCompatible: true,
          effectiveDateCompatible: true,
          exceptionCompatible: !exceptionMismatch,
          relationshipDirectness: relationshipType,
        };
        const { confidence, rationale: confidenceRationale } =
          computeDeterministicConfidence(confidenceFactors);

        const affectedTeams = [...teamSet];
        const affectedProcesses = [...processSet];
        const { severity, rationale: severityRationale } = computeIndependentSeverity({
          impactClassification,
          relationshipType,
          impactCategory: classifyImpactCategory({
            change,
            changedClaim: changedClaimRecord,
            affectedClaim: claimRecord,
            hasContradictionEdge,
          }),
          changeSignificance: change.significance,
          affectedClaim: claimRecord,
          affectedTeamsCount: affectedTeams.length,
          hasContradictionEdge,
        });

        const impactCategory = classifyImpactCategory({
          change,
          changedClaim: changedClaimRecord,
          affectedClaim: claimRecord,
          hasContradictionEdge,
        });

        const findingFingerprint = buildFindingFingerprint({
          ...(input.analysisGeneration !== undefined
            ? { analysisGeneration: input.analysisGeneration }
            : {}),
          claimChangeFingerprint: change.changeFingerprint,
          changedClaimId: change.newClaimId ?? change.previousClaimId,
          affectedDocumentId: candidateDoc.document.id,
          affectedClaimId: claimRecord.claim.id,
          relationshipType,
        });

        if (seenFingerprints.has(findingFingerprint)) {
          continue;
        }
        seenFingerprints.add(findingFingerprint);

        findings.push({
          claimChangeFingerprint: change.changeFingerprint,
          changedClaimId: change.newClaimId ?? change.previousClaimId,
          affectedDocumentId: candidateDoc.document.id,
          affectedClaimId: claimRecord.claim.id,
          impactClassification,
          impactCategory,
          relationshipType,
          relationshipExplanation,
          previousRuleSummary: prevClaimRecord?.claim.claimStatement ?? change.previousValue,
          revisedRuleSummary: newClaimRecord?.claim.claimStatement ?? change.newValue,
          affectedTeams,
          affectedProcesses,
          matchedEntityIds: [...matchedEntityIdSet],
          reason,
          recommendedAction,
          previousPolicyEvidence: change.previousEvidence,
          updatedPolicyEvidence: change.newEvidence,
          affectedDocumentEvidence: toEvidenceSnapshots(claimRecord),
          confidence,
          confidenceRationale,
          confidenceFactors,
          severity,
          severityRationale,
          findingFingerprint,
        });
      }
    }
  }

  return findings;
}
