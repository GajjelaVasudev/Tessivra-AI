import crypto from "node:crypto";
import type { RemediationEvidenceSnapshot, RemediationSkillId } from "../db/remediation-schema.js";

/**
 * Deterministic canonical JSON serialization with recursively sorted object keys.
 * Guarantees reproducible SHA-256 hashes across Node processes and property insertion orders.
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const entries = sortedKeys.map(
    (key) => `${JSON.stringify(key)}:${canonicalJsonStringify(record[key])}`,
  );
  return `{${entries.join(",")}}`;
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function hashOriginalText(text: string): string {
  return sha256Hex(text);
}

export function hashContextSnapshot(context: Record<string, unknown>): string {
  return sha256Hex(canonicalJsonStringify(context));
}

export interface ProposalContentHashInput {
  skillId: RemediationSkillId;
  skillVersion: string;
  targetDocumentId: string;
  targetDocumentVersion: number;
  targetParseAttemptId: string | null;
  targetSectionId: string | null;
  originalText: string | null;
  proposedText: string | null;
  rationale: string;
  recommendedReview: string | null;
  evidenceSnapshot: RemediationEvidenceSnapshot;
  evidenceClaimIds: string[];
}

export function hashProposalContent(input: ProposalContentHashInput): string {
  return sha256Hex(
    canonicalJsonStringify({
      skillId: input.skillId,
      skillVersion: input.skillVersion,
      targetDocumentId: input.targetDocumentId,
      targetDocumentVersion: input.targetDocumentVersion,
      targetParseAttemptId: input.targetParseAttemptId,
      targetSectionId: input.targetSectionId,
      originalText: input.originalText,
      proposedText: input.proposedText,
      rationale: input.rationale,
      recommendedReview: input.recommendedReview,
      evidenceSnapshot: input.evidenceSnapshot,
      evidenceClaimIds: [...input.evidenceClaimIds].sort(),
    }),
  );
}
