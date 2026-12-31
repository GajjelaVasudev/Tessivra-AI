import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { remediationProposalApprovals, remediationProposals } from "./remediation-schema.js";

export const EXECUTION_TYPES = ["create_github_pull_request"] as const;

export const EXECUTION_STATUSES = [
  "requested",
  "validating",
  "queued",
  "creating_branch",
  "creating_commit",
  "creating_pull_request",
  "completed",
  "failed",
  "needs_review",
  "cancelled",
] as const;

export const EXECUTION_ACTOR_TYPES = ["user", "system", "worker"] as const;
export const EXECUTION_ARTIFACT_TYPES = ["branch", "commit", "pull_request"] as const;

export type ExecutionType = (typeof EXECUTION_TYPES)[number];
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];
export type ExecutionActorType = (typeof EXECUTION_ACTOR_TYPES)[number];
export type ExecutionArtifactType = (typeof EXECUTION_ARTIFACT_TYPES)[number];

export interface ExecutionSnapshot {
  executionId: string;
  organizationId: string;
  initiatedByUserId: string;
  proposalId: string;
  proposalVersion: number;
  approvalId: string;
  approvedContentHash: string;
  skillId: string;
  skillVersion: string;
  repositoryOwner: string;
  repositoryName: string;
  githubInstallationId: string;
  targetBranch: string;
  targetFilePath: string;
  expectedBaseSha: string | null;
  expectedOriginalContentHash: string;
  approvedProposedFileContent: string;
  resultingFileContentHash: string;
  executionPolicyVersion: string;
  createdAt: string;
}

export const remediationExecutions = pgTable(
  "remediation_executions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => remediationProposals.id, { onDelete: "restrict" }),
    approvalId: uuid("approval_id")
      .notNull()
      .references(() => remediationProposalApprovals.id, { onDelete: "restrict" }),
    initiatedBy: text("initiated_by").notNull(),
    initiatedByUserId: text("initiated_by_user_id").notNull(),
    executionType: text("execution_type").notNull().default("create_github_pull_request"),
    executionStatus: text("execution_status").notNull().default("requested"),
    idempotencyKey: text("idempotency_key").notNull(),
    snapshotJson: jsonb("snapshot_json").$type<ExecutionSnapshot>().notNull(),
    snapshotHash: text("snapshot_hash").notNull(),
    approvedContentHash: text("approved_content_hash").notNull(),
    repositoryOwner: text("repository_owner").notNull(),
    repositoryName: text("repository_name").notNull(),
    githubInstallationId: text("github_installation_id").notNull(),
    targetBranch: text("target_branch").notNull(),
    targetFilePath: text("target_file_path").notNull(),
    expectedBaseSha: text("expected_base_sha"),
    expectedOriginalContentHash: text("expected_original_content_hash").notNull(),
    proposedContentHash: text("proposed_content_hash").notNull(),
    githubBranch: text("github_branch"),
    githubCommitSha: text("github_commit_sha"),
    githubPullRequestNumber: integer("github_pull_request_number"),
    githubPullRequestUrl: text("github_pull_request_url"),
    failureCode: text("failure_code"),
    failureMessage: text("failure_message"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("remediation_executions_org_idemp_uq").on(
      table.organizationId,
      table.idempotencyKey,
    ),
    index("remediation_executions_org_status_idx").on(
      table.organizationId,
      table.executionStatus,
      table.createdAt.desc(),
    ),
    index("remediation_executions_proposal_idx").on(table.proposalId, table.createdAt.desc()),
    check(
      "remediation_executions_type_chk",
      sql`${table.executionType} IN ('create_github_pull_request')`,
    ),
    check(
      "remediation_executions_status_chk",
      sql`${table.executionStatus} IN ('requested', 'validating', 'queued', 'creating_branch', 'creating_commit', 'creating_pull_request', 'completed', 'failed', 'needs_review', 'cancelled')`,
    ),
  ],
);

export const remediationExecutionEvents = pgTable(
  "remediation_execution_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    executionId: uuid("execution_id")
      .notNull()
      .references(() => remediationExecutions.id, { onDelete: "restrict" }),
    eventType: text("event_type").notNull(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id").notNull(),
    eventPayload: jsonb("event_payload").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("remediation_execution_events_exec_idx").on(table.executionId, table.createdAt.desc()),
    index("remediation_execution_events_org_idx").on(table.organizationId, table.createdAt.desc()),
    check(
      "remediation_execution_events_actor_type_chk",
      sql`${table.actorType} IN ('user', 'system', 'worker')`,
    ),
  ],
);

export const remediationExecutionArtifacts = pgTable(
  "remediation_execution_artifacts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    executionId: uuid("execution_id")
      .notNull()
      .references(() => remediationExecutions.id, { onDelete: "restrict" }),
    artifactType: text("artifact_type").notNull(),
    externalIdentifier: text("external_identifier").notNull(),
    artifactUrl: text("artifact_url"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("remediation_execution_artifacts_uq").on(
      table.organizationId,
      table.executionId,
      table.artifactType,
      table.externalIdentifier,
    ),
    index("remediation_execution_artifacts_exec_idx").on(table.executionId, table.createdAt.desc()),
    check(
      "remediation_execution_artifacts_type_chk",
      sql`${table.artifactType} IN ('branch', 'commit', 'pull_request')`,
    ),
  ],
);

export type RemediationExecutionRow = typeof remediationExecutions.$inferSelect;
export type NewRemediationExecutionRow = typeof remediationExecutions.$inferInsert;
export type RemediationExecutionEventRow = typeof remediationExecutionEvents.$inferSelect;
export type RemediationExecutionArtifactRow = typeof remediationExecutionArtifacts.$inferSelect;
