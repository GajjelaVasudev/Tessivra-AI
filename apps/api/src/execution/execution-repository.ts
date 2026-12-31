import { and, desc, eq } from "drizzle-orm";
import type { AppDatabase } from "../db/client.js";
import {
  remediationExecutionArtifacts,
  remediationExecutionEvents,
  remediationExecutions,
  type ExecutionActorType,
  type ExecutionArtifactType,
  type ExecutionSnapshot,
  type ExecutionStatus,
  type RemediationExecutionArtifactRow,
  type RemediationExecutionEventRow,
  type RemediationExecutionRow,
} from "../db/execution-schema.js";
import { AppError } from "../middleware/error-handler.js";
import { appendExecutionEvent } from "./execution-audit.js";
import { canTransitionExecutionStatus } from "./execution-types.js";

export interface ExecutionDetail {
  execution: RemediationExecutionRow;
  artifacts: RemediationExecutionArtifactRow[];
  events: RemediationExecutionEventRow[];
}

export class DrizzleExecutionRepository {
  private readonly db: AppDatabase;

  constructor(db: AppDatabase) {
    this.db = db;
  }

  async findByIdempotencyKey(
    organizationId: string,
    idempotencyKey: string,
  ): Promise<RemediationExecutionRow | null> {
    const rows = await this.db
      .select()
      .from(remediationExecutions)
      .where(
        and(
          eq(remediationExecutions.organizationId, organizationId),
          eq(remediationExecutions.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async getById(
    organizationId: string,
    executionId: string,
  ): Promise<RemediationExecutionRow | null> {
    const rows = await this.db
      .select()
      .from(remediationExecutions)
      .where(
        and(
          eq(remediationExecutions.organizationId, organizationId),
          eq(remediationExecutions.id, executionId),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async getDetail(organizationId: string, executionId: string): Promise<ExecutionDetail | null> {
    const execution = await this.getById(organizationId, executionId);
    if (!execution) {
      return null;
    }
    const [artifacts, events] = await Promise.all([
      this.db
        .select()
        .from(remediationExecutionArtifacts)
        .where(
          and(
            eq(remediationExecutionArtifacts.organizationId, organizationId),
            eq(remediationExecutionArtifacts.executionId, executionId),
          ),
        )
        .orderBy(desc(remediationExecutionArtifacts.createdAt)),
      this.db
        .select()
        .from(remediationExecutionEvents)
        .where(
          and(
            eq(remediationExecutionEvents.organizationId, organizationId),
            eq(remediationExecutionEvents.executionId, executionId),
          ),
        )
        .orderBy(desc(remediationExecutionEvents.createdAt)),
    ]);
    return { execution, artifacts, events };
  }

  async list(input: {
    organizationId: string;
    proposalId?: string;
    status?: ExecutionStatus;
  }): Promise<RemediationExecutionRow[]> {
    const conditions = [eq(remediationExecutions.organizationId, input.organizationId)];
    if (input.proposalId) {
      conditions.push(eq(remediationExecutions.proposalId, input.proposalId));
    }
    if (input.status) {
      conditions.push(eq(remediationExecutions.executionStatus, input.status));
    }
    return this.db
      .select()
      .from(remediationExecutions)
      .where(and(...conditions))
      .orderBy(desc(remediationExecutions.createdAt));
  }

  async listEvents(
    organizationId: string,
    executionId: string,
  ): Promise<RemediationExecutionEventRow[]> {
    return this.db
      .select()
      .from(remediationExecutionEvents)
      .where(
        and(
          eq(remediationExecutionEvents.organizationId, organizationId),
          eq(remediationExecutionEvents.executionId, executionId),
        ),
      )
      .orderBy(desc(remediationExecutionEvents.createdAt));
  }

  async createQueuedExecution(input: {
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
    const existing = await this.findByIdempotencyKey(input.organizationId, input.idempotencyKey);
    if (existing) {
      return { execution: existing, created: false };
    }

    const [created] = await this.db
      .insert(remediationExecutions)
      .values({
        id: input.id,
        organizationId: input.organizationId,
        proposalId: input.proposalId,
        approvalId: input.approvalId,
        initiatedBy: input.initiatedBy,
        initiatedByUserId: input.initiatedByUserId,
        executionType: "create_github_pull_request",
        executionStatus: "queued",
        idempotencyKey: input.idempotencyKey,
        snapshotJson: input.snapshot,
        snapshotHash: input.snapshotHash,
        approvedContentHash: input.snapshot.approvedContentHash,
        repositoryOwner: input.snapshot.repositoryOwner,
        repositoryName: input.snapshot.repositoryName,
        githubInstallationId: input.snapshot.githubInstallationId,
        targetBranch: input.snapshot.targetBranch,
        targetFilePath: input.snapshot.targetFilePath,
        expectedBaseSha: input.snapshot.expectedBaseSha,
        expectedOriginalContentHash: input.snapshot.expectedOriginalContentHash,
        proposedContentHash: input.snapshot.resultingFileContentHash,
      })
      .returning();

    if (!created) {
      throw new Error("Failed to insert remediation execution");
    }

    await appendExecutionEvent(this.db, {
      organizationId: input.organizationId,
      executionId: created.id,
      eventType: "execution.requested",
      actorType: "user",
      actorId: input.initiatedByUserId,
      eventPayload: {
        proposalId: input.proposalId,
        approvalId: input.approvalId,
        approvedContentHash: input.snapshot.approvedContentHash,
        snapshotHash: input.snapshotHash,
        repositoryOwner: input.snapshot.repositoryOwner,
        repositoryName: input.snapshot.repositoryName,
        targetBranch: input.snapshot.targetBranch,
        targetFilePath: input.snapshot.targetFilePath,
      },
    });
    await appendExecutionEvent(this.db, {
      organizationId: input.organizationId,
      executionId: created.id,
      eventType: "execution.queued",
      actorType: "system",
      actorId: "execution-service",
      eventPayload: { idempotencyKey: input.idempotencyKey },
    });

    return { execution: created, created: true };
  }

  async transitionStatus(input: {
    organizationId: string;
    executionId: string;
    expectedCurrentStatus?: ExecutionStatus;
    nextStatus: ExecutionStatus;
    eventType: string;
    actorType: ExecutionActorType;
    actorId: string;
    eventPayload?: Record<string, unknown>;
    patch?: {
      githubBranch?: string;
      githubCommitSha?: string;
      githubPullRequestNumber?: number;
      githubPullRequestUrl?: string;
      failureCode?: string | null;
      failureMessage?: string | null;
      startedAt?: Date;
      completedAt?: Date;
    };
  }): Promise<RemediationExecutionRow> {
    const current = await this.getById(input.organizationId, input.executionId);
    if (!current) {
      throw new AppError(404, "EXECUTION_NOT_FOUND", "Execution not found");
    }
    const from = current.executionStatus as ExecutionStatus;
    if (input.expectedCurrentStatus && from !== input.expectedCurrentStatus) {
      throw new AppError(
        409,
        "EXECUTION_STATE_CONFLICT",
        `Expected execution status '${input.expectedCurrentStatus}' but found '${from}'`,
      );
    }
    if (!canTransitionExecutionStatus(from, input.nextStatus)) {
      throw new AppError(
        409,
        "INVALID_EXECUTION_TRANSITION",
        `Cannot transition execution from '${from}' to '${input.nextStatus}'`,
      );
    }

    const [updated] = await this.db
      .update(remediationExecutions)
      .set({
        executionStatus: input.nextStatus,
        ...(input.patch?.githubBranch !== undefined
          ? { githubBranch: input.patch.githubBranch }
          : {}),
        ...(input.patch?.githubCommitSha !== undefined
          ? { githubCommitSha: input.patch.githubCommitSha }
          : {}),
        ...(input.patch?.githubPullRequestNumber !== undefined
          ? { githubPullRequestNumber: input.patch.githubPullRequestNumber }
          : {}),
        ...(input.patch?.githubPullRequestUrl !== undefined
          ? { githubPullRequestUrl: input.patch.githubPullRequestUrl }
          : {}),
        ...(input.patch?.failureCode !== undefined ? { failureCode: input.patch.failureCode } : {}),
        ...(input.patch?.failureMessage !== undefined
          ? { failureMessage: input.patch.failureMessage }
          : {}),
        ...(input.patch?.startedAt !== undefined ? { startedAt: input.patch.startedAt } : {}),
        ...(input.patch?.completedAt !== undefined ? { completedAt: input.patch.completedAt } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(remediationExecutions.organizationId, input.organizationId),
          eq(remediationExecutions.id, input.executionId),
          eq(remediationExecutions.executionStatus, from),
        ),
      )
      .returning();

    if (!updated) {
      throw new AppError(
        409,
        "EXECUTION_STATE_CONFLICT",
        "Execution status changed concurrently during update",
      );
    }

    await appendExecutionEvent(this.db, {
      organizationId: input.organizationId,
      executionId: input.executionId,
      eventType: input.eventType,
      actorType: input.actorType,
      actorId: input.actorId,
      eventPayload: {
        fromStatus: from,
        toStatus: input.nextStatus,
        ...(input.eventPayload ?? {}),
      },
    });

    return updated;
  }

  async upsertArtifact(input: {
    organizationId: string;
    executionId: string;
    artifactType: ExecutionArtifactType;
    externalIdentifier: string;
    artifactUrl?: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    await this.db
      .insert(remediationExecutionArtifacts)
      .values({
        organizationId: input.organizationId,
        executionId: input.executionId,
        artifactType: input.artifactType,
        externalIdentifier: input.externalIdentifier,
        artifactUrl: input.artifactUrl ?? null,
        metadata: input.metadata ?? {},
      })
      .onConflictDoNothing();
  }
}
