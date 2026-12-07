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
  KnowledgeRelationshipRow,
} from "../db/schema.js";
import {
  extractDisjointMarkers,
  isExceptionClaim,
  setsHaveNonEmptyDisjointValues,
} from "../knowledge/contradiction-detector.js";
import { doEffectiveWindowsOverlap } from "../knowledge/temporal.js";
import type { DetectedClaimChange } from "./change-detector.js";
import {
  extractDomainTokens,
  extractDurationSignals,
  extractGroundedTeamsAndProcesses,
  extractNumericSignals,
  extractRuleSignals,
  toEvidenceSnapshots,
} from "./rule-signals.js";

export interface CandidateDocumentClaims {
  document: DocumentRow;
  claims: ClaimDetailRecord[];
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
]);

function extractCoreDomainTopics(text: string): string[] {
  return extractDomainTokens(text).filter((tok) => !GENERIC_NON_DOMAIN_TOKENS.has(tok));
}

function buildFindingFingerprint(input: {
  claimChangeFingerprint: string;
  affectedDocumentId: string;
  affectedClaimId: string;
}): string {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        claimChangeFingerprint: input.claimChangeFingerprint,
        affectedDocumentId: input.affectedDocumentId,
        affectedClaimId: input.affectedClaimId,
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
    rationale: `Confidence ${String(Math.round(bounded * 100))}% computed deterministically from: ${reasons.join("; ")}.`,
  };
}

function computeIndependentSeverity(input: {
  impactClassification: ImpactClassification;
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
        "Low consequence severity: target document already aligns with the revised rule; no urgent operational remediation required.",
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
    (input.changeSignificance === "high" && isExternalObligation) ||
    isProhibitionOrPenalty
  ) {
    return {
      severity: "high",
      rationale: `High consequence severity: ${
        input.impactClassification === "confirmed_outdated"
          ? "confirmed stale value"
          : "high-significance rule impact"
      } in "${input.affectedClaim.documentFilename}" affecting active ${input.affectedTeamsCount > 0 ? "team/customer workflows" : "obligations"}.`,
    };
  }

  if (input.changeSignificance === "medium" || input.affectedTeamsCount > 0) {
    return {
      severity: "medium",
      rationale:
        "Medium consequence severity: potentially affected procedure or scoped obligation requires human verification.",
    };
  }

  return {
    severity: "low",
    rationale:
      "Low consequence severity: minor or indirect informational overlap with limited operational exposure.",
  };
}

export function analyzeOrganizationalImpact(input: {
  changes: DetectedClaimChange[];
  candidateDocuments: CandidateDocumentClaims[];
  previousClaims?: ClaimDetailRecord[];
  newClaims?: ClaimDetailRecord[];
  knowledgeGraph?: ImpactKnowledgeGraphContext;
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

    for (const candidateDoc of input.candidateDocuments) {
      for (const claimRecord of candidateDoc.claims) {
        // Never mark a document affected without verified supporting evidence
        if (claimRecord.evidence.length === 0) {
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

        const candEntityIds =
          graph.entityIdsByClaimId.get(claimRecord.claim.id) ?? new Set<string>();
        const sharedEntityIds = [...candEntityIds].filter((id) => changedEntityIds.has(id));

        const claimCoreTopics = extractCoreDomainTopics(
          `${claimRecord.claim.subject} ${claimRecord.claim.predicate} ${claimRecord.claim.claimStatement} ${claimRecord.evidence.map((e) => e.evidence.verbatimQuote).join(" ")}`,
        );
        const sharedCoreTopics = claimCoreTopics.filter((tok) => changeCoreTopics.has(tok));

        const contradictionPairKeyA = change.newClaimId
          ? change.newClaimId < claimRecord.claim.id
            ? `${change.newClaimId}::${claimRecord.claim.id}`
            : `${claimRecord.claim.id}::${change.newClaimId}`
          : null;
        const hasContradictionEdge = Boolean(
          contradictionPairKeyA && graph.claimPairContradictions.has(contradictionPairKeyA),
        );

        // Require grounded core topic overlap OR explicit knowledge-graph claim/entity bridge
        if (
          sharedCoreTopics.length === 0 &&
          sharedEntityIds.length === 0 &&
          !hasContradictionEdge
        ) {
          continue;
        }

        const candIsException = isExceptionClaim(claimRecord);
        const exceptionMismatch =
          Boolean(changedClaimRecord) && changedIsException !== candIsException;

        const referencesPreviousValue = textMatchesNumericOrDurationValue(
          claimCombinedText,
          change.previousValue,
        );
        const referencesUpdatedValue = textMatchesNumericOrDurationValue(
          claimCombinedText,
          change.newValue,
        );

        let impactClassification: ImpactClassification;
        let relationshipType: ImpactRelationshipType;
        let relationshipExplanation: string;
        let reason: string;
        let recommendedAction: string;

        if (
          !exceptionMismatch &&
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
          !exceptionMismatch &&
          (sharedEntityIds.length > 0 ||
            (claimSig.durations.length > 0 &&
              extractDurationSignals(change.newValue ?? "").length > 0))
        ) {
          impactClassification = "potentially_affected";
          relationshipType = sharedEntityIds.length > 0 ? "indirect" : "uncertain";
          relationshipExplanation =
            sharedEntityIds.length > 0
              ? `Indirect link via ${String(sharedEntityIds.length)} shared knowledge-graph entity relationship(s) without directly quoting "${change.previousValue ?? change.affectedConcept}".`
              : `Uncertain link: "${candidateDoc.document.filename}" mentions [${sharedCoreTopics.join(", ")}] with a different timeframe ("${claimSig.durations[0]?.formattedValue ?? claimRecord.claim.objectValue}").`;
          reason = `Document "${candidateDoc.document.filename}" mentions ${sharedCoreTopics.join(", ") || "linked organizational entities"} (${claimSig.durations[0]?.formattedValue ?? claimRecord.claim.objectValue}) that should be checked against the updated ${change.affectedConcept}.`;
          recommendedAction = `Review section in "${candidateDoc.document.filename}" to verify whether this obligation depends on ${change.affectedConcept}.`;
        } else {
          impactClassification = "potentially_affected";
          relationshipType =
            exceptionMismatch || sharedCoreTopics.length < 2 ? "uncertain" : "indirect";
          relationshipExplanation = exceptionMismatch
            ? `Uncertain exception relationship: one provision states an exception/condition while the other states a general rule for ${change.affectedConcept}.`
            : `Indirect thematic relationship across [${sharedCoreTopics.join(", ") || change.affectedConcept}] requiring human verification.`;
          reason = `Document "${candidateDoc.document.filename}" references related ${sharedCoreTopics.join(", ") || "linked entities"} rules/procedures that may be impacted by the ${change.affectedConcept} change.`;
          recommendedAction = `Review referenced section in "${candidateDoc.document.filename}" against the updated ${change.affectedConcept}.`;
        }

        // Gather teams & processes strictly from KB entity relationships and explicit claim text
        const teamSet = new Set<string>();
        const processSet = new Set<string>();
        const matchedEntityIdSet = new Set<string>(sharedEntityIds);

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
            processSet.add(ent.canonicalName);
            matchedEntityIdSet.add(ent.id);
          }
        }

        const groundedEntities = extractGroundedTeamsAndProcesses([
          candidateDoc.document.filename,
          claimRecord.claim.subject,
          claimRecord.claim.claimStatement,
          ...claimRecord.evidence.map(
            (e) => `${e.sectionHeading ?? ""} ${e.evidence.verbatimQuote}`,
          ),
        ]);
        for (const t of groundedEntities.teams) teamSet.add(t);
        for (const p of groundedEntities.processes) processSet.add(p);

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
          claimChangeFingerprint: change.changeFingerprint,
          affectedDocumentId: candidateDoc.document.id,
          affectedClaimId: claimRecord.claim.id,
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
