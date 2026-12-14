import type { ClaimDetailRecord } from "../db/extraction-repository.js";
import type { EvidenceSnapshot } from "../db/schema.js";
import { extractRuleSignals, toEvidenceSnapshots } from "../impact/rule-signals.js";
import { doEffectiveWindowsOverlap } from "./temporal.js";

export interface ContradictionPairResult {
  sourceClaimId: string;
  targetClaimId: string;
  confidence: number;
  rationale: string;
  conflictField: "duration" | "numeric_value" | "modality";
  sourceValue: string;
  targetValue: string;
  sourceEvidence: EvidenceSnapshot[];
  targetEvidence: EvidenceSnapshot[];
  sourceDocumentId: string;
  targetDocumentId: string;
  sourceDocumentVersionNumber: number;
  validFrom: Date | null;
}

const JURISDICTION_MARKERS: Array<{ pattern: RegExp; key: string }> = [
  { pattern: /\beuropean union\b|\beu\b|\bgdpr\b/i, key: "jurisdiction:eu" },
  { pattern: /\bunited kingdom\b|\buk\b|\buk gdpr\b/i, key: "jurisdiction:uk" },
  { pattern: /\bcalifornia\b|\bccpa\b|\bcpra\b/i, key: "jurisdiction:california" },
  { pattern: /\bunited states\b|\bu\.s\.\b|\bfederal\b/i, key: "jurisdiction:us" },
  { pattern: /\bindia\b|\bcentral government\b|\bgazette of india\b/i, key: "jurisdiction:india" },
  { pattern: /\bcanada\b|\bpipeda\b/i, key: "jurisdiction:canada" },
];

const SCOPE_MARKERS: Array<{ pattern: RegExp; key: string }> = [
  { pattern: /\bmarketplace e-commerce\b/i, key: "scope:marketplace" },
  { pattern: /\binventory e-commerce\b/i, key: "scope:inventory" },
  { pattern: /\bdigital goods\b|\bdownloadable software\b/i, key: "scope:digital_goods" },
  { pattern: /\bphysical goods\b|\bhardware\b|\bopened electronics\b/i, key: "scope:hardware" },
  { pattern: /\benterprise customers?\b|\bb2b\b/i, key: "scope:enterprise" },
  { pattern: /\b(?:retail\s+)?consumers?\b|\bb2c\b/i, key: "scope:retail" },
  { pattern: /\btravel expense\b|\bexpense reports?\b/i, key: "scope:travel_expense" },
  { pattern: /\brefund\b|\breturns?\b/i, key: "scope:refunds" },
];

const DISJOINT_SCOPE_FAMILIES: string[][] = [
  ["scope:marketplace", "scope:inventory"],
  ["scope:digital_goods", "scope:hardware"],
  ["scope:enterprise", "scope:retail"],
  ["scope:travel_expense", "scope:refunds"],
];

function haveDisjointQualifierScopes(a: Set<string>, b: Set<string>): boolean {
  for (const family of DISJOINT_SCOPE_FAMILIES) {
    const aFam = new Set(family.filter((k) => a.has(k)));
    const bFam = new Set(family.filter((k) => b.has(k)));
    if (setsHaveNonEmptyDisjointValues(aFam, bFam)) {
      return true;
    }
  }
  return false;
}

export function extractDisjointMarkers(text: string): {
  jurisdictions: Set<string>;
  scopes: Set<string>;
} {
  const jurisdictions = new Set<string>();
  const scopes = new Set<string>();
  for (const m of JURISDICTION_MARKERS) {
    if (m.pattern.test(text)) jurisdictions.add(m.key);
  }
  for (const s of SCOPE_MARKERS) {
    if (s.pattern.test(text)) scopes.add(s.key);
  }
  return { jurisdictions, scopes };
}

export function setsHaveNonEmptyDisjointValues(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  for (const val of a) {
    if (b.has(val)) return false;
  }
  return true;
}

export function isExceptionClaim(rec: ClaimDetailRecord): boolean {
  return (
    rec.claim.category === "condition_exception" ||
    /^(?:except|unless|provided that|does not apply)\b/i.test(rec.claim.claimStatement.trim())
  );
}

function claimCombinedText(rec: ClaimDetailRecord): string {
  return [
    rec.documentFilename,
    rec.claim.subject,
    rec.claim.predicate,
    rec.claim.objectValue,
    rec.claim.claimStatement,
    rec.claim.applicabilityScope ?? "",
    rec.claim.conditions.join(" "),
    ...rec.evidence.map((ev) => ev.evidence.verbatimQuote),
  ].join(" ");
}

function shareStrongTopic(
  tokensA: string[],
  tokensB: string[],
  conceptA: string,
  conceptB: string,
): boolean {
  const setA = new Set(tokensA);
  let overlap = 0;
  for (const t of tokensB) {
    if (setA.has(t)) overlap++;
  }
  if (overlap === 0) return false;
  if (conceptA === conceptB && overlap >= 1) return true;
  const union = setA.size + new Set(tokensB).size - overlap;
  return union > 0 && overlap / union >= 0.3;
}

/**
 * Evaluates active grounded claims for genuine semantic contradictions (conflicting durations,
 * numeric limits, or opposing mandatory/prohibited modalities on the same rule scope) while
 * guarding against false positives caused by disjoint jurisdictions, scopes, exceptions, or
 * non-overlapping effective date intervals.
 */
export function detectActiveContradictions(input: {
  claims: Array<ClaimDetailRecord & { documentVersionNumber?: number }>;
  supersededClaimIds?: Set<string>;
}): ContradictionPairResult[] {
  const results: ContradictionPairResult[] = [];
  const seenPairs = new Set<string>();
  const supersededIds = input.supersededClaimIds ?? new Set<string>();

  // Only compare grounded, non-rejected, non-superseded active claims
  const candidates = input.claims.filter(
    (c) =>
      c.evidence.length > 0 &&
      c.claim.reviewStatus !== "rejected" &&
      c.claim.isActive &&
      c.claim.temporalStatus !== "superseded" &&
      c.claim.temporalStatus !== "historical" &&
      !supersededIds.has(c.claim.id),
  );

  const enriched = candidates.map((rec) => {
    const text = claimCombinedText(rec);
    return {
      rec,
      sig: extractRuleSignals(rec),
      markers: extractDisjointMarkers(text),
      isException: isExceptionClaim(rec),
    };
  });

  for (let i = 0; i < enriched.length; i++) {
    for (let j = i + 1; j < enriched.length; j++) {
      const a = enriched[i];
      const b = enriched[j];
      if (!a || !b) continue;

      const isSameDocument = a.rec.claim.documentId === b.rec.claim.documentId;
      if (isSameDocument) {
        // Safeguard: same-document contradiction detection only compares active claims
        // from distinct sections (never duplicate/compound rules in the same section).
        const aSectionIds = new Set(a.rec.evidence.map((e) => e.evidence.sectionId));
        const bSectionIds = new Set(b.rec.evidence.map((e) => e.evidence.sectionId));
        if (aSectionIds.size === 0 || bSectionIds.size === 0) {
          continue;
        }
        const sharesSection = [...aSectionIds].some((id) => bSectionIds.has(id));
        if (sharesSection) {
          continue;
        }
      }

      // Guard 1: Non-overlapping effective date windows -> temporal succession, not contradiction
      if (
        !doEffectiveWindowsOverlap(
          { validFrom: a.rec.claim.validFrom, validUntil: a.rec.claim.validUntil },
          { validFrom: b.rec.claim.validFrom, validUntil: b.rec.claim.validUntil },
        )
      ) {
        continue;
      }

      // Guard 2: Disjoint explicit jurisdictions or commercial product/rule scopes -> no conflict
      if (
        setsHaveNonEmptyDisjointValues(a.markers.jurisdictions, b.markers.jurisdictions) ||
        setsHaveNonEmptyDisjointValues(a.markers.scopes, b.markers.scopes) ||
        haveDisjointQualifierScopes(a.markers.scopes, b.markers.scopes)
      ) {
        continue;
      }

      // Guard 3: Exceptions refining a general obligation are refinements, not contradictions
      if (a.isException !== b.isException) {
        continue;
      }

      if (
        !shareStrongTopic(
          a.sig.domainTokens,
          b.sig.domainTokens,
          a.sig.affectedConcept,
          b.sig.affectedConcept,
        )
      ) {
        continue;
      }

      const [first, second] = a.rec.claim.id < b.rec.claim.id ? [a, b] : [b, a];
      const pairKey = `${first.rec.claim.id}::${second.rec.claim.id}`;
      if (seenPairs.has(pairKey)) continue;

      const firstEv = toEvidenceSnapshots(first.rec);
      const secondEv = toEvidenceSnapshots(second.rec);
      const docVer = first.rec.documentVersionNumber ?? 1;

      // 1. Conflicting single durations (e.g., 7 days vs 14 days on refund eligibility)
      if (first.sig.durations.length === 1 && second.sig.durations.length === 1) {
        const d1 = first.sig.durations[0];
        const d2 = second.sig.durations[0];
        if (d1 && d2 && Math.abs(d1.normalizedDays - d2.normalizedDays) > 0.001) {
          seenPairs.add(pairKey);
          const firstHeading = first.rec.evidence[0]?.sectionHeading ?? "Unknown Section";
          const secondHeading = second.rec.evidence[0]?.sectionHeading ?? "Unknown Section";
          const isInternalConflict = first.rec.claim.documentId === second.rec.claim.documentId;
          results.push({
            sourceClaimId: first.rec.claim.id,
            targetClaimId: second.rec.claim.id,
            confidence: 0.92,
            conflictField: "duration",
            sourceValue: d1.formattedValue,
            targetValue: d2.formattedValue,
            rationale: isInternalConflict
              ? `Internal same-document conflict for "${first.sig.affectedConcept}" in "${first.rec.documentFilename}": section "${firstHeading}" states ${d1.formattedValue} whereas section "${secondHeading}" states ${d2.formattedValue}.`
              : `Conflicting timeframe for "${first.sig.affectedConcept}": "${first.rec.documentFilename}" states ${d1.formattedValue} whereas "${second.rec.documentFilename}" states ${d2.formattedValue}.`,
            sourceEvidence: firstEv,
            targetEvidence: secondEv,
            sourceDocumentId: first.rec.claim.documentId,
            targetDocumentId: second.rec.claim.documentId,
            sourceDocumentVersionNumber: docVer,
            validFrom: second.rec.claim.validFrom ?? first.rec.claim.validFrom,
          });
          continue;
        }
      }

      // Same-document contradiction detection is scoped strictly to duration conflicts initially
      if (isSameDocument) {
        continue;
      }

      // 2. Conflicting numeric amounts/percentages with the same unit
      if (first.sig.numerics.length === 1 && second.sig.numerics.length === 1) {
        const n1 = first.sig.numerics[0];
        const n2 = second.sig.numerics[0];
        if (n1 && n2 && n1.unit === n2.unit && n1.amount !== n2.amount) {
          seenPairs.add(pairKey);
          results.push({
            sourceClaimId: first.rec.claim.id,
            targetClaimId: second.rec.claim.id,
            confidence: 0.9,
            conflictField: "numeric_value",
            sourceValue: n1.raw,
            targetValue: n2.raw,
            rationale: `Conflicting numeric threshold for "${first.sig.affectedConcept}": "${first.rec.documentFilename}" specifies ${n1.raw} whereas "${second.rec.documentFilename}" specifies ${n2.raw}.`,
            sourceEvidence: firstEv,
            targetEvidence: secondEv,
            sourceDocumentId: first.rec.claim.documentId,
            targetDocumentId: second.rec.claim.documentId,
            sourceDocumentVersionNumber: docVer,
            validFrom: second.rec.claim.validFrom ?? first.rec.claim.validFrom,
          });
          continue;
        }
      }

      // 3. Direct deontic opposition (mandatory/permissive vs prohibited) with identical condition count
      const opposesModality =
        ((first.sig.modality === "mandatory" || first.sig.modality === "permissive") &&
          second.sig.modality === "prohibited") ||
        ((second.sig.modality === "mandatory" || second.sig.modality === "permissive") &&
          first.sig.modality === "prohibited");

      if (opposesModality && first.sig.affectedConcept === second.sig.affectedConcept) {
        seenPairs.add(pairKey);
        results.push({
          sourceClaimId: first.rec.claim.id,
          targetClaimId: second.rec.claim.id,
          confidence: 0.85,
          conflictField: "modality",
          sourceValue: first.sig.modality,
          targetValue: second.sig.modality,
          rationale: `Conflicting obligation modality for "${first.sig.affectedConcept}": "${first.rec.documentFilename}" is ${first.sig.modality} while "${second.rec.documentFilename}" is ${second.sig.modality}.`,
          sourceEvidence: firstEv,
          targetEvidence: secondEv,
          sourceDocumentId: first.rec.claim.documentId,
          targetDocumentId: second.rec.claim.documentId,
          sourceDocumentVersionNumber: docVer,
          validFrom: second.rec.claim.validFrom ?? first.rec.claim.validFrom,
        });
      }
    }
  }

  return results;
}
