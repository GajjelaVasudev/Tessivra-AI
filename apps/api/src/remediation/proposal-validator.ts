import type {
  RemediationSkillId,
  RemediationValidationCheckResult,
  RemediationValidationStatus,
} from "../db/remediation-schema.js";
import { hashOriginalText } from "./hash.js";

export interface ProposalValidationContext {
  skillId: RemediationSkillId;
  organizationId: string;
  targetDocumentId: string;
  targetParseAttemptId: string | null;
  targetDocumentVersion: number;
  targetSectionId: string | null;
  currentDocumentActiveParseAttemptId: string | null;
  currentDocumentVersion: number;
  currentSectionContent: string | null;
  currentSectionContentHash: string | null;
  findingDocumentId: string;
  findingClassification: string;
  previousValue: string | null;
  newValue: string | null;
  allowedEvidenceClaimIds: Set<string>;
  crossTenantEvidenceClaimIds?: Set<string>;
  supersededClaimIds?: Set<string>;
  // Candidate proposal content
  originalText: string | null;
  originalTextHash: string | null;
  proposedText: string | null;
  evidenceClaimIds: string[];
}

export interface ProposalValidationOutcome {
  status: RemediationValidationStatus;
  checks: RemediationValidationCheckResult[];
  issues: string[];
}

/**
 * Runs all deterministic Phase 10 proposal validators before a proposal can become approvable.
 * A failed or flagged proposal MUST never be treated as a fully validated proposal.
 */
export function validateRemediationProposal(
  ctx: ProposalValidationContext,
): ProposalValidationOutcome {
  const checks: RemediationValidationCheckResult[] = [];
  const issues: string[] = [];

  // 1. Scope validator — proposal must only target the finding's document & allowed skill
  if (ctx.targetDocumentId !== ctx.findingDocumentId) {
    checks.push({
      validator: "scope",
      status: "failed",
      message: "Proposal target document does not match the impact finding document.",
    });
    issues.push("SCOPE_MISMATCH: target document differs from finding document.");
  } else if (
    ctx.skillId === "update_document_section_value" &&
    ctx.findingClassification !== "confirmed_outdated"
  ) {
    checks.push({
      validator: "scope",
      status: "failed",
      message:
        "update_document_section_value is restricted strictly to confirmed_outdated findings.",
    });
    issues.push("SCOPE_INVALID_SKILL: replacement skill requires confirmed_outdated finding.");
  } else if (ctx.skillId === "flag_document_for_review" && ctx.proposedText !== null) {
    checks.push({
      validator: "scope",
      status: "failed",
      message: "flag_document_for_review must never emit authoritative replacement text.",
    });
    issues.push("SCOPE_UNEXPECTED_REPLACEMENT: review-flag skill emitted replacement text.");
  } else {
    checks.push({
      validator: "scope",
      status: "passed",
      message: "Target document and skill eligibility match the finding scope.",
    });
  }

  // 2. Evidence validator — all referenced claims must exist in the same org & not be superseded
  const missingOrForeign = ctx.evidenceClaimIds.filter(
    (id) => !ctx.allowedEvidenceClaimIds.has(id) || ctx.crossTenantEvidenceClaimIds?.has(id),
  );
  const supersededRefs = ctx.evidenceClaimIds.filter((id) => ctx.supersededClaimIds?.has(id));
  if (ctx.evidenceClaimIds.length === 0) {
    checks.push({
      validator: "evidence",
      status: "failed",
      message: "Proposal references zero supporting evidence claims.",
    });
    issues.push("EVIDENCE_MISSING: at least one verified claim ID is required.");
  } else if (missingOrForeign.length > 0) {
    checks.push({
      validator: "evidence",
      status: "failed",
      message: `Proposal references invalid or cross-tenant claim ID(s): ${missingOrForeign.join(", ")}.`,
    });
    issues.push("EVIDENCE_INVALID: referenced claim missing or outside organization scope.");
  } else if (supersededRefs.length > 0) {
    checks.push({
      validator: "evidence",
      status: "flagged",
      message: `Proposal references superseded claim ID(s): ${supersededRefs.join(", ")}.`,
    });
    issues.push("EVIDENCE_SUPERSEDED: verify historical claim citation.");
  } else {
    checks.push({
      validator: "evidence",
      status: "passed",
      message: `All ${String(ctx.evidenceClaimIds.length)} referenced evidence claim(s) verified in organization scope.`,
    });
  }

  // 3. Staleness validator — target document version, parse attempt, and section hash must be current
  const docVersionChanged = ctx.targetDocumentVersion !== ctx.currentDocumentVersion;
  const parseAttemptChanged =
    Boolean(ctx.targetParseAttemptId) &&
    Boolean(ctx.currentDocumentActiveParseAttemptId) &&
    ctx.targetParseAttemptId !== ctx.currentDocumentActiveParseAttemptId;
  const sectionHashChanged =
    ctx.skillId === "update_document_section_value" &&
    Boolean(ctx.originalTextHash) &&
    ctx.currentSectionContent !== null &&
    !ctx.currentSectionContent.includes(ctx.originalText ?? "");

  if (docVersionChanged || parseAttemptChanged || sectionHashChanged) {
    checks.push({
      validator: "staleness",
      status: "failed",
      message:
        "Target document version, parse attempt, or section content has changed since proposal context was assembled.",
    });
    issues.push("PROPOSAL_STALE: target document or section no longer matches proposal anchor.");
  } else {
    checks.push({
      validator: "staleness",
      status: "passed",
      message: "Target document version and section identity are current.",
    });
  }

  // Remaining validators apply specifically to replacement-generating skill
  if (ctx.skillId === "update_document_section_value") {
    // 4. Target anchor validator — exact verbatim match in current section text
    if (
      !ctx.originalText ||
      !ctx.currentSectionContent ||
      !ctx.currentSectionContent.includes(ctx.originalText)
    ) {
      checks.push({
        validator: "target_anchor",
        status: "failed",
        message: "originalText does not match the exact target section content verbatim.",
      });
      issues.push("ANCHOR_MISMATCH: originalText not found verbatim in target section.");
    } else if (
      ctx.originalTextHash &&
      hashOriginalText(ctx.originalText) !== ctx.originalTextHash
    ) {
      checks.push({
        validator: "target_anchor",
        status: "failed",
        message: "Stored originalTextHash does not match computed SHA-256 of originalText.",
      });
      issues.push("ANCHOR_HASH_MISMATCH: original text hash integrity check failed.");
    } else {
      checks.push({
        validator: "target_anchor",
        status: "passed",
        message: "originalText matches the exact target document section verbatim.",
      });
    }

    // 5. Value consistency validator — when structured old/new values exist, verify replacement
    const prevVal = ctx.previousValue?.trim();
    const newVal = ctx.newValue?.trim();
    if (!ctx.proposedText || ctx.proposedText === ctx.originalText) {
      checks.push({
        validator: "value_consistency",
        status: "failed",
        message: "Proposed replacement text is empty or identical to originalText.",
      });
      issues.push("VALUE_UNCHANGED: proposedText must make the required policy update.");
    } else if (prevVal && newVal) {
      const hasNewValue = ctx.proposedText.toLowerCase().includes(newVal.toLowerCase());
      const stillHasOldValue = ctx.proposedText.toLowerCase().includes(prevVal.toLowerCase());
      if (!hasNewValue) {
        checks.push({
          validator: "value_consistency",
          status: "failed",
          message: `Proposed text does not contain the updated rule value "${newVal}".`,
        });
        issues.push(`VALUE_MISSING_NEW: expected "${newVal}" in proposedText.`);
      } else if (stillHasOldValue && prevVal.toLowerCase() !== newVal.toLowerCase()) {
        checks.push({
          validator: "value_consistency",
          status: "flagged",
          message: `Proposed text includes "${newVal}" but still retains "${prevVal}"; confirm whether intentional.`,
        });
        issues.push(`VALUE_STALE_RETAINED: "${prevVal}" still present in proposedText.`);
      } else {
        checks.push({
          validator: "value_consistency",
          status: "passed",
          message: `Proposed text replaces "${prevVal}" with "${newVal}".`,
        });
      }
    } else {
      checks.push({
        validator: "value_consistency",
        status: "flagged",
        message:
          "Structured previous/new rule values unavailable; human reviewer must verify semantic accuracy.",
      });
      issues.push("VALUE_UNCERTAIN: no structured old/new value pair for deterministic check.");
    }

    // 6. Minimality validator — flag unexpectedly large rewrites
    if (ctx.originalText && ctx.proposedText) {
      const origLen = ctx.originalText.length;
      const propLen = ctx.proposedText.length;
      const ratio = origLen > 0 ? Math.abs(propLen - origLen) / origLen : 0;
      if (ratio > 0.6 && Math.abs(propLen - origLen) > 40) {
        checks.push({
          validator: "minimality",
          status: "flagged",
          message: `Proposed edit changes text length by ${String(Math.round(ratio * 100))}%; verify change is minimal.`,
        });
        issues.push("MINIMALITY_LARGE_DIFF: proposed replacement significantly changes length.");
      } else {
        checks.push({
          validator: "minimality",
          status: "passed",
          message: "Proposed replacement is minimal and localized.",
        });
      }
    }
  }

  const hasFailed = checks.some((c) => c.status === "failed");
  const hasFlagged = checks.some((c) => c.status === "flagged");
  const status: RemediationValidationStatus = hasFailed
    ? "failed"
    : hasFlagged
      ? "flagged"
      : "passed";

  return { status, checks, issues };
}
