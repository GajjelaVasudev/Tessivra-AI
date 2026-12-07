import crypto from "node:crypto";
import type { ClaimDetailRecord } from "../db/extraction-repository.js";
import type { DocumentRow, EvidenceSnapshot, ImpactClassification } from "../db/schema.js";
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

export interface DetectedImpactFinding {
  claimChangeFingerprint: string;
  affectedDocumentId: string;
  affectedClaimId: string;
  impactClassification: ImpactClassification;
  affectedTeams: string[];
  affectedProcesses: string[];
  reason: string;
  recommendedAction: string;
  previousPolicyEvidence: EvidenceSnapshot[];
  updatedPolicyEvidence: EvidenceSnapshot[];
  affectedDocumentEvidence: EvidenceSnapshot[];
  confidence: number | null;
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

export function analyzeOrganizationalImpact(input: {
  changes: DetectedClaimChange[];
  candidateDocuments: CandidateDocumentClaims[];
}): DetectedImpactFinding[] {
  const findings: DetectedImpactFinding[] = [];
  const seenFingerprints = new Set<string>();

  for (const change of input.changes) {
    const changeDomainSource = [
      change.affectedConcept,
      ...change.previousEvidence.map((e) => e.verbatimQuote),
      ...change.newEvidence.map((e) => e.verbatimQuote),
    ].join(" ");
    const changeCoreTopics = new Set(extractCoreDomainTopics(changeDomainSource));

    if (changeCoreTopics.size === 0) {
      continue;
    }

    for (const candidateDoc of input.candidateDocuments) {
      for (const claimRecord of candidateDoc.claims) {
        // Never mark a document affected without verified supporting evidence
        if (claimRecord.evidence.length === 0) {
          continue;
        }

        const claimSig = extractRuleSignals(claimRecord);
        const claimCoreTopics = extractCoreDomainTopics(
          `${claimRecord.claim.subject} ${claimRecord.claim.predicate} ${claimRecord.claim.claimStatement} ${claimRecord.evidence.map((e) => e.evidence.verbatimQuote).join(" ")}`,
        );

        const sharedCoreTopics = claimCoreTopics.filter((tok) => changeCoreTopics.has(tok));
        if (sharedCoreTopics.length === 0) {
          // Unrelated topic or identical numeric duration under an unrelated business domain (e.g. expense reports vs refunds)
          continue;
        }

        const claimCombinedText = [
          claimRecord.claim.claimStatement,
          claimRecord.claim.objectValue,
          claimRecord.claim.conditions.join(" "),
          ...claimRecord.evidence.map((e) => e.evidence.verbatimQuote),
        ].join(" ");

        const referencesPreviousValue = textMatchesNumericOrDurationValue(
          claimCombinedText,
          change.previousValue,
        );
        const referencesUpdatedValue = textMatchesNumericOrDurationValue(
          claimCombinedText,
          change.newValue,
        );

        let impactClassification: ImpactClassification;
        let reason: string;
        let recommendedAction: string;
        let confidence: number;

        if (
          change.changeType === "modified" &&
          referencesPreviousValue &&
          !referencesUpdatedValue
        ) {
          impactClassification = "confirmed_outdated";
          reason = `Document "${candidateDoc.document.filename}" still states "${change.previousValue ?? claimRecord.claim.objectValue}" for ${change.affectedConcept}, which changed to "${change.newValue ?? "updated rule"}".`;
          recommendedAction = `Update "${candidateDoc.document.filename}" from "${change.previousValue ?? "previous rule"}" to "${change.newValue ?? "updated rule"}".`;
          confidence = 0.94;
        } else if (
          change.changeType === "modified" &&
          referencesUpdatedValue &&
          !referencesPreviousValue
        ) {
          impactClassification = "related_unaffected";
          reason = `Document "${candidateDoc.document.filename}" references ${change.affectedConcept} and already reflects "${change.newValue ?? "the updated value"}".`;
          recommendedAction = "No document update needed; already aligned with updated policy.";
          confidence = 0.92;
        } else if (change.changeType === "removed" && referencesPreviousValue) {
          impactClassification = "confirmed_outdated";
          reason = `Document "${candidateDoc.document.filename}" still references removed rule value "${change.previousValue ?? ""}" for ${change.affectedConcept}.`;
          recommendedAction = `Remove or update stale reference to "${change.previousValue ?? change.affectedConcept}" in "${candidateDoc.document.filename}".`;
          confidence = 0.9;
        } else if (
          claimSig.durations.length > 0 &&
          extractDurationSignals(change.newValue ?? "").length > 0 &&
          !referencesPreviousValue &&
          !referencesUpdatedValue
        ) {
          // Different duration on a tangential sub-clause (or distinct obligation) -> flag for review rather than claiming confirmed contradiction
          impactClassification = "potentially_affected";
          reason = `Document "${candidateDoc.document.filename}" mentions ${sharedCoreTopics.join(", ")} with a different timeframe/rule ("${claimSig.durations[0]?.formattedValue ?? claimRecord.claim.objectValue}") that should be checked against the updated ${change.affectedConcept}.`;
          recommendedAction = `Review section in "${candidateDoc.document.filename}" to verify whether this threshold depends on ${change.affectedConcept}.`;
          confidence = 0.7;
        } else {
          impactClassification = "potentially_affected";
          reason = `Document "${candidateDoc.document.filename}" references related ${sharedCoreTopics.join(", ")} rules/procedures that may be impacted by the ${change.affectedConcept} change.`;
          recommendedAction = `Review referenced section in "${candidateDoc.document.filename}" against the updated ${change.affectedConcept}.`;
          confidence = 0.72;
        }

        const groundedEntities = extractGroundedTeamsAndProcesses([
          candidateDoc.document.filename,
          claimRecord.claim.subject,
          claimRecord.claim.claimStatement,
          ...claimRecord.evidence.map(
            (e) => `${e.sectionHeading ?? ""} ${e.evidence.verbatimQuote}`,
          ),
        ]);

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
          affectedDocumentId: candidateDoc.document.id,
          affectedClaimId: claimRecord.claim.id,
          impactClassification,
          affectedTeams: groundedEntities.teams,
          affectedProcesses: groundedEntities.processes,
          reason,
          recommendedAction,
          previousPolicyEvidence: change.previousEvidence,
          updatedPolicyEvidence: change.newEvidence,
          affectedDocumentEvidence: toEvidenceSnapshots(claimRecord),
          confidence,
          findingFingerprint,
        });
      }
    }
  }

  return findings;
}
