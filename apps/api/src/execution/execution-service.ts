import crypto from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { PgBoss } from "pg-boss";
import type { AppDatabase } from "../db/client.js";
import type {
  ExecutionSnapshot,
  ExecutionStatus,
  RemediationExecutionEventRow,
  RemediationExecutionRow,
} from "../db/execution-schema.js";
import { integrationConnections } from "../db/integration-schema.js";
import { remediationProposalApprovals, remediationProposals } from "../db/remediation-schema.js";
import { AppError } from "../middleware/error-handler.js";
import { sha256Hex } from "../remediation/hash.js";
import {
  applyApprovedSectionReplacement,
  buildExecutionIdempotencyKey,
  computeExecutionSnapshotHash,
  normalizeAndValidateTargetFilePath,
} from "./execution-policy.js";
import type { DrizzleExecutionRepository, ExecutionDetail } from "./execution-repository.js";
import { EXECUTION_POLICY_VERSION, type ExecutionJobPayload } from "./execution-types.js";
import type { GitHubExecutionClient } from "./github-execution-client.js";

export const EXECUTION_QUEUE_NAME = "execution.github-pr";
export const EXECUTION_JOB_RETRY_LIMIT = 2;

export interface ExecutionQueue {
  enqueue(payload: ExecutionJobPayload): Promise<string | null>;
}

export class PgBossExecutionQueue implements ExecutionQueue {
  private readonly boss: PgBoss;

  constructor(boss: PgBoss) {
    this.boss = boss;
  }

  async ensureQueue(): Promise<void> {
    await this.boss.createQueue(EXECUTION_QUEUE_NAME, {
      retryLimit: EXECUTION_JOB_RETRY_LIMIT,
      retryDelay: 5,
      retryBackoff: true,
      expireInSeconds: 180,
    });
  }

  async enqueue(payload: ExecutionJobPayload): Promise<string | null> {
    return this.boss.send(EXECUTION_QUEUE_NAME, payload, {
      singletonKey: `exec:${payload.executionId}`,
      retryLimit: EXECUTION_JOB_RETRY_LIMIT,
      retryDelay: 5,
      retryBackoff: true,
    });
  }
}

export interface ExecutionPrecheckResult {
  proposalId: string;
  proposalVersion: number;
  approvalId: string;
  approvedContentHash: string;
  skillId: string;
  skillVersion: string;
  originalText: string;
  proposedText: string;
  rationale: string;
  githubInstallationId: string;
  repositoryOwner: string;
  repositoryName: string;
  targetBranch: string;
  targetFilePath: string;
  idempotencyKey: string;
}

function isRepositoryAllowed(
  configJson: Record<string, unknown>,
  owner: string,
  name: string,
): boolean {
  const fullName = `${owner}/${name}`.toLowerCase();
  const candidates = [configJson.selectedRepositories, configJson.repositories];
  for (const raw of candidates) {
    if (!Array.isArray(raw) || raw.length === 0) {
      continue;
    }
    const matched = raw.some((item) => {
      if (typeof item === "string") {
        return item.toLowerCase() === fullName;
      }
      if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        if (typeof obj.fullName === "string" && obj.fullName.toLowerCase() === fullName) {
          return true;
        }
        if (typeof obj.full_name === "string" && obj.full_name.toLowerCase() === fullName) {
          return true;
        }
        if (
          typeof obj.owner === "string" &&
          typeof obj.name === "string" &&
          `${obj.owner}/${obj.name}`.toLowerCase() === fullName
        ) {
          return true;
        }
      }
      return false;
    });
    return matched;
  }
  return true;
}

export class ExecutionService {
  private readonly db: AppDatabase;
  private readonly repository: DrizzleExecutionRepository;
  private readonly githubClient: GitHubExecutionClient;
  private readonly queue: ExecutionQueue;

  constructor(config: {
    db: AppDatabase;
    repository: DrizzleExecutionRepository;
    githubClient: GitHubExecutionClient;
    queue: ExecutionQueue;
  }) {
    this.db = config.db;
    this.repository = config.repository;
    this.githubClient = config.githubClient;
    this.queue = config.queue;
  }

  /**
   * Step 1 (short tenant DB read, no GitHub HTTP calls): validate proposal, approval,
   * content hash, path policy, and active GitHub installation.
   */
  async validateAndPreparePrecheck(input: {
    organizationId: string;
    proposalId: string;
    expectedContentHash: string;
    repositoryOwner: string;
    repositoryName: string;
    targetBranch: string;
    targetFilePath: string;
  }): Promise<{
    precheck: ExecutionPrecheckResult;
    existingExecution: RemediationExecutionRow | null;
  }> {
    const pathCheck = normalizeAndValidateTargetFilePath(input.targetFilePath);
    if (!pathCheck.valid) {
      throw new AppError(
        400,
        "INVALID_TARGET_FILE_PATH",
        pathCheck.reason ?? "Target file path is not allowed for automated execution.",
      );
    }

    const [proposal] = await this.db
      .select()
      .from(remediationProposals)
      .where(
        and(
          eq(remediationProposals.organizationId, input.organizationId),
          eq(remediationProposals.id, input.proposalId),
        ),
      )
      .limit(1);

    if (!proposal) {
      throw new AppError(404, "PROPOSAL_NOT_FOUND", "Remediation proposal not found");
    }
    if (proposal.status !== "approved") {
      throw new AppError(
        409,
        "PROPOSAL_NOT_APPROVED",
        `Only approved proposals can be executed (current status: ${proposal.status})`,
      );
    }
    if (proposal.skillId !== "update_document_section_value") {
      throw new AppError(
        400,
        "UNSUPPORTED_EXECUTION_SKILL",
        "Only approved 'update_document_section_value' proposals support GitHub PR execution.",
      );
    }
    if (!proposal.contentHash || proposal.contentHash !== input.expectedContentHash) {
      throw new AppError(
        409,
        "PROPOSAL_HASH_MISMATCH",
        "Approved content hash does not match the current proposal version.",
      );
    }
    if (!proposal.originalText || !proposal.proposedText) {
      throw new AppError(
        400,
        "PROPOSAL_CONTENT_INCOMPLETE",
        "Approved proposal is missing originalText or proposedText required for execution.",
      );
    }

    const [approval] = await this.db
      .select()
      .from(remediationProposalApprovals)
      .where(
        and(
          eq(remediationProposalApprovals.organizationId, input.organizationId),
          eq(remediationProposalApprovals.proposalId, proposal.id),
          eq(remediationProposalApprovals.approvedContentHash, proposal.contentHash),
          eq(remediationProposalApprovals.decision, "approved"),
        ),
      )
      .orderBy(desc(remediationProposalApprovals.createdAt))
      .limit(1);

    if (!approval) {
      throw new AppError(
        409,
        "APPROVAL_RECORD_MISSING",
        "No matching approval record found for this proposal content hash.",
      );
    }

    const [connection] = await this.db
      .select()
      .from(integrationConnections)
      .where(
        and(
          eq(integrationConnections.organizationId, input.organizationId),
          eq(integrationConnections.connectorType, "github"),
          eq(integrationConnections.status, "active"),
        ),
      )
      .orderBy(desc(integrationConnections.updatedAt))
      .limit(1);

    if (
      !connection ||
      !connection.externalAccountId ||
      !/^\d+$/.test(connection.externalAccountId)
    ) {
      throw new AppError(
        409,
        "GITHUB_NOT_CONNECTED",
        "No active GitHub App installation is connected for this organization.",
      );
    }

    if (!isRepositoryAllowed(connection.configJson, input.repositoryOwner, input.repositoryName)) {
      throw new AppError(
        403,
        "REPOSITORY_NOT_AUTHORIZED",
        `Repository ${input.repositoryOwner}/${input.repositoryName} is not authorized in this organization's GitHub integration.`,
      );
    }

    const idempotencyKey = buildExecutionIdempotencyKey({
      organizationId: input.organizationId,
      proposalId: proposal.id,
      proposalVersion: proposal.version,
      approvedContentHash: proposal.contentHash,
      repositoryOwner: input.repositoryOwner,
      repositoryName: input.repositoryName,
      targetBranch: input.targetBranch,
    });

    const existingExecution = await this.repository.findByIdempotencyKey(
      input.organizationId,
      idempotencyKey,
    );

    return {
      existingExecution,
      precheck: {
        proposalId: proposal.id,
        proposalVersion: proposal.version,
        approvalId: approval.id,
        approvedContentHash: proposal.contentHash,
        skillId: proposal.skillId,
        skillVersion: proposal.skillVersion,
        originalText: proposal.originalText,
        proposedText: proposal.proposedText,
        rationale: proposal.rationale,
        githubInstallationId: connection.externalAccountId,
        repositoryOwner: input.repositoryOwner,
        repositoryName: input.repositoryName,
        targetBranch: input.targetBranch,
        targetFilePath: pathCheck.normalized,
        idempotencyKey,
      },
    };
  }

  /**
   * Step 2 (outside any DB transaction): fetch base branch SHA and target file from GitHub,
   * then deterministically apply the single approved replacement.
   */
  async buildSnapshotFromRemote(input: {
    organizationId: string;
    initiatedByUserId: string;
    precheck: ExecutionPrecheckResult;
  }): Promise<{ id: string; snapshot: ExecutionSnapshot; snapshotHash: string }> {
    const p = input.precheck;
    const baseSha = await this.githubClient.getBranchHeadSha({
      installationId: p.githubInstallationId,
      owner: p.repositoryOwner,
      repo: p.repositoryName,
      branch: p.targetBranch,
    });
    const remoteFile = await this.githubClient.getFileContent({
      installationId: p.githubInstallationId,
      owner: p.repositoryOwner,
      repo: p.repositoryName,
      path: p.targetFilePath,
      ref: baseSha,
    });

    const replacement = applyApprovedSectionReplacement({
      fullFileContent: remoteFile.content,
      originalText: p.originalText,
      proposedText: p.proposedText,
    });
    if (!replacement.ok) {
      throw new AppError(409, "TARGET_CONTENT_MISMATCH", replacement.reason);
    }

    const id = crypto.randomUUID();
    const snapshot: ExecutionSnapshot = {
      executionId: id,
      organizationId: input.organizationId,
      initiatedByUserId: input.initiatedByUserId,
      proposalId: p.proposalId,
      proposalVersion: p.proposalVersion,
      approvalId: p.approvalId,
      approvedContentHash: p.approvedContentHash,
      skillId: p.skillId,
      skillVersion: p.skillVersion,
      repositoryOwner: p.repositoryOwner,
      repositoryName: p.repositoryName,
      githubInstallationId: p.githubInstallationId,
      targetBranch: p.targetBranch,
      targetFilePath: p.targetFilePath,
      expectedBaseSha: baseSha,
      expectedOriginalContentHash: sha256Hex(remoteFile.content),
      approvedProposedFileContent: replacement.updatedContent,
      resultingFileContentHash: sha256Hex(replacement.updatedContent),
      executionPolicyVersion: EXECUTION_POLICY_VERSION,
      createdAt: new Date().toISOString(),
    };
    const snapshotHash = computeExecutionSnapshotHash(snapshot);
    return { id, snapshot, snapshotHash };
  }

  /**
   * Step 3 (short tenant write transaction): persist immutable execution snapshot + audit events.
   */
  async persistQueuedExecution(input: {
    id: string;
    organizationId: string;
    proposalId: string;
    approvalId: string;
    initiatedBy: string;
    initiatedByUserId: string;
    idempotencyKey: string;
    snapshot: ExecutionSnapshot;
    snapshotHash: string;
  }): Promise<{ execution: RemediationExecutionRow; created: boolean }> {
    return this.repository.createQueuedExecution(input);
  }

  /**
   * Step 4 (strictly AFTER DB commit): enqueue pg-boss job.
   */
  async enqueueExecution(execution: RemediationExecutionRow): Promise<void> {
    await this.queue.enqueue({
      executionId: execution.id,
      organizationId: execution.organizationId,
      proposalId: execution.proposalId,
      idempotencyKey: execution.idempotencyKey,
    });
  }

  async listExecutions(input: {
    organizationId: string;
    proposalId?: string;
    status?: ExecutionStatus;
  }): Promise<RemediationExecutionRow[]> {
    return this.repository.list(input);
  }

  async getExecutionDetail(
    organizationId: string,
    executionId: string,
  ): Promise<ExecutionDetail | null> {
    return this.repository.getDetail(organizationId, executionId);
  }

  async listExecutionEvents(
    organizationId: string,
    executionId: string,
  ): Promise<RemediationExecutionEventRow[]> {
    return this.repository.listEvents(organizationId, executionId);
  }

  async prepareRetry(input: {
    organizationId: string;
    executionId: string;
    actorUserId: string;
  }): Promise<RemediationExecutionRow> {
    const existing = await this.repository.getById(input.organizationId, input.executionId);
    if (!existing) {
      throw new AppError(404, "EXECUTION_NOT_FOUND", "Execution not found");
    }
    if (existing.executionStatus !== "failed" && existing.executionStatus !== "needs_review") {
      throw new AppError(
        409,
        "EXECUTION_NOT_RETRYABLE",
        `Cannot retry execution in status '${existing.executionStatus}'`,
      );
    }
    return this.repository.transitionStatus({
      organizationId: input.organizationId,
      executionId: existing.id,
      nextStatus: "queued",
      eventType: "execution.retry_requested",
      actorType: "user",
      actorId: input.actorUserId,
      patch: {
        failureCode: null,
        failureMessage: null,
      },
    });
  }

  async cancelExecution(input: {
    organizationId: string;
    executionId: string;
    actorUserId: string;
    reason?: string;
  }): Promise<RemediationExecutionRow> {
    return this.repository.transitionStatus({
      organizationId: input.organizationId,
      executionId: input.executionId,
      nextStatus: "cancelled",
      eventType: "execution.cancelled",
      actorType: "user",
      actorId: input.actorUserId,
      eventPayload: input.reason ? { reason: input.reason } : {},
      patch: {
        completedAt: new Date(),
      },
    });
  }
}
