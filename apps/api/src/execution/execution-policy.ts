import type { ExecutionSnapshot } from "../db/execution-schema.js";
import { canonicalJsonStringify, sha256Hex } from "../remediation/hash.js";

const ALLOWED_EXTENSIONS = [".md", ".markdown", ".txt"] as const;

export function normalizeAndValidateTargetFilePath(rawPath: string): {
  valid: boolean;
  normalized: string;
  reason?: string;
} {
  const normalized = rawPath.replace(/\\/g, "/").trim().replace(/^\/+/, "");
  if (!normalized) {
    return { valid: false, normalized, reason: "Target file path is empty." };
  }
  if (normalized.includes("\0") || normalized.includes("..")) {
    return { valid: false, normalized, reason: "Path traversal segments are forbidden." };
  }
  if (normalized.startsWith(".github/workflows/") || normalized.startsWith(".git/")) {
    return {
      valid: false,
      normalized,
      reason: "Modifying workflow or Git internal files is forbidden.",
    };
  }
  if (normalized.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) {
    return { valid: false, normalized, reason: "Invalid path segment detected." };
  }
  const lower = normalized.toLowerCase();
  if (!ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return {
      valid: false,
      normalized,
      reason: "Only existing Markdown (.md, .markdown) and plain-text (.txt) files are supported.",
    };
  }
  return { valid: true, normalized };
}

export function buildExecutionBranchName(executionId: string): string {
  return `companybrain/remediation/${executionId}`;
}

export function buildExecutionCommitMessage(proposalId: string): string {
  return `docs: apply approved remediation ${proposalId}`;
}

export function buildDraftPullRequestBody(input: {
  proposalId: string;
  proposalVersion: number;
  executionId: string;
  approvedContentHash: string;
  targetFilePath: string;
  rationale: string;
  originalText: string;
  proposedText: string;
}): string {
  return [
    "## Automated Remediation Draft Pull Request",
    "",
    "> **Human Review Required:** This draft PR was generated deterministically from a human-approved remediation proposal. It is **not** merged or deployed automatically.",
    "",
    `- **Proposal ID:** \`${input.proposalId}\` (v${String(input.proposalVersion)})`,
    `- **Execution ID:** \`${input.executionId}\``,
    `- **Approved Content Hash (SHA-256):** \`${input.approvedContentHash}\``,
    `- **Target File:** \`${input.targetFilePath}\``,
    "",
    "### Rationale",
    input.rationale,
    "",
    "### Approved Section Replacement",
    "**Original:**",
    "```text",
    input.originalText.slice(0, 1200),
    "```",
    "**Proposed:**",
    "```text",
    input.proposedText.slice(0, 1200),
    "```",
  ].join("\n");
}

export function buildExecutionIdempotencyKey(input: {
  organizationId: string;
  proposalId: string;
  proposalVersion: number;
  approvedContentHash: string;
  repositoryOwner: string;
  repositoryName: string;
  targetBranch: string;
}): string {
  return sha256Hex(
    canonicalJsonStringify({
      organizationId: input.organizationId,
      proposalId: input.proposalId,
      proposalVersion: input.proposalVersion,
      approvedContentHash: input.approvedContentHash,
      repositoryOwner: input.repositoryOwner.toLowerCase(),
      repositoryName: input.repositoryName.toLowerCase(),
      targetBranch: input.targetBranch,
    }),
  );
}

export function computeExecutionSnapshotHash(snapshot: ExecutionSnapshot): string {
  return sha256Hex(canonicalJsonStringify(snapshot));
}

export function applyApprovedSectionReplacement(input: {
  fullFileContent: string;
  originalText: string;
  proposedText: string;
}): { ok: true; updatedContent: string } | { ok: false; reason: string } {
  const occurrences = input.fullFileContent.split(input.originalText).length - 1;
  if (occurrences === 0) {
    return {
      ok: false,
      reason: "Approved originalText was not found verbatim in the current target repository file.",
    };
  }
  if (occurrences > 1) {
    return {
      ok: false,
      reason: "Approved originalText matched multiple locations; refusing ambiguous replacement.",
    };
  }
  return {
    ok: true,
    updatedContent: input.fullFileContent.replace(input.originalText, () => input.proposedText),
  };
}
