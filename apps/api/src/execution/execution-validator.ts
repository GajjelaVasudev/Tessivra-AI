import type { ExecutionSnapshot } from "../db/execution-schema.js";
import { sha256Hex } from "../remediation/hash.js";
import {
  computeExecutionSnapshotHash,
  normalizeAndValidateTargetFilePath,
} from "./execution-policy.js";

export interface ExecutionValidationResult {
  valid: boolean;
  code?: string;
  message?: string;
}

export function validateExecutionSnapshotIntegrity(input: {
  snapshot: ExecutionSnapshot;
  storedSnapshotHash: string;
  expectedApprovedContentHash: string;
  expectedOrganizationId: string;
}): ExecutionValidationResult {
  if (input.snapshot.organizationId !== input.expectedOrganizationId) {
    return {
      valid: false,
      code: "ORGANIZATION_MISMATCH",
      message: "Execution snapshot organization does not match active tenant.",
    };
  }
  if (input.snapshot.approvedContentHash !== input.expectedApprovedContentHash) {
    return {
      valid: false,
      code: "APPROVED_HASH_MISMATCH",
      message: "Snapshot approved content hash does not match stored approved content hash.",
    };
  }
  const recomputedSnapshotHash = computeExecutionSnapshotHash(input.snapshot);
  if (recomputedSnapshotHash !== input.storedSnapshotHash) {
    return {
      valid: false,
      code: "SNAPSHOT_INTEGRITY_FAILED",
      message: "Execution snapshot SHA-256 hash verification failed.",
    };
  }
  const pathCheck = normalizeAndValidateTargetFilePath(input.snapshot.targetFilePath);
  if (!pathCheck.valid) {
    return {
      valid: false,
      code: "INVALID_TARGET_FILE_PATH",
      message: pathCheck.reason ?? "Target file path failed policy validation.",
    };
  }
  const recomputedProposedHash = sha256Hex(input.snapshot.approvedProposedFileContent);
  if (recomputedProposedHash !== input.snapshot.resultingFileContentHash) {
    return {
      valid: false,
      code: "PROPOSED_CONTENT_HASH_MISMATCH",
      message: "Approved resulting file content hash verification failed.",
    };
  }
  return { valid: true };
}

export function validateRemoteFilePrecondition(input: {
  currentBaseSha: string;
  expectedBaseSha: string | null;
  currentFileContent: string;
  expectedOriginalContentHash: string;
}): ExecutionValidationResult {
  if (input.expectedBaseSha && input.currentBaseSha !== input.expectedBaseSha) {
    return {
      valid: false,
      code: "BASE_BRANCH_ADVANCED",
      message: `Target branch head SHA changed (expected ${input.expectedBaseSha}, actual ${input.currentBaseSha}).`,
    };
  }
  const currentHash = sha256Hex(input.currentFileContent);
  if (currentHash !== input.expectedOriginalContentHash) {
    return {
      valid: false,
      code: "TARGET_FILE_CHANGED",
      message:
        "Target repository file content no longer matches the approved original content hash.",
    };
  }
  return { valid: true };
}
