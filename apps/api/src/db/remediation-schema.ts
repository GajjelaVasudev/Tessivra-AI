import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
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
import { documents, documentSections, impactFindings } from "./schema.js";

export const REMEDIATION_SKILL_IDS = [
  "update_document_section_value",
  "flag_document_for_review",
] as const;

export const REMEDIATION_PROPOSAL_STATUSES = [
  "queued",
  "generating",
  "proposed",
  "validation_failed",
  "approved",
  "rejected",
  "superseded",
  "stale",
  "failed",
  "manually_applied",
] as const;

export const REMEDIATION_VALIDATION_STATUSES = ["pending", "passed", "flagged", "failed"] as const;

export const REMEDIATION_EVENT_TYPES = [
  "created",
  "generation_started",
  "generation_completed",
  "generation_failed",
  "validated",
  "validation_failed",
  "approved",
  "rejected",
  "superseded",
  "marked_stale",
  "manually_applied",
] as const;

export type RemediationSkillId = (typeof REMEDIATION_SKILL_IDS)[number];
export type RemediationProposalStatus = (typeof REMEDIATION_PROPOSAL_STATUSES)[number];
export type RemediationValidationStatus = (typeof REMEDIATION_VALIDATION_STATUSES)[number];
export type RemediationEventType = (typeof REMEDIATION_EVENT_TYPES)[number];

export interface RemediationValidationCheckResult {
  validator: string;
  status: "passed" | "flagged" | "failed";
  message: string;
}

export interface RemediationEvidenceSnapshot {
  findingId: string;
  findingClassification: string;
  previousValue: string | null;
  newValue: string | null;
  previousPolicyQuotes: string[];
  updatedPolicyQuotes: string[];
  affectedDocumentQuotes: string[];
  targetDocumentFilename: string;
  targetSectionHeading: string | null;
  targetSectionPath: string[];
  referencedClaimIds: string[];
}

export const remediationProposals = pgTable(
  "remediation_proposals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    findingId: uuid("finding_id")
      .notNull()
      .references(() => impactFindings.id, { onDelete: "restrict" }),
    skillId: text("skill_id").notNull(),
    skillVersion: text("skill_version").notNull(),
    targetDocumentId: uuid("target_document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "restrict" }),
    targetParseAttemptId: uuid("target_parse_attempt_id"),
    targetDocumentVersion: integer("target_document_version").notNull(),
    targetSectionId: uuid("target_section_id").references(() => documentSections.id, {
      onDelete: "set null",
    }),
    version: integer("version").notNull().default(1),
    previousProposalId: uuid("previous_proposal_id").references(
      (): AnyPgColumn => remediationProposals.id,
      { onDelete: "restrict" },
    ),
    status: text("status").notNull().default("queued"),
    originalText: text("original_text"),
    originalTextHash: text("original_text_hash"),
    proposedText: text("proposed_text"),
    rationale: text("rationale").notNull().default(""),
    recommendedReview: text("recommended_review"),
    unresolvedIssues: jsonb("unresolved_issues").$type<string[]>().notNull().default([]),
    evidenceSnapshot: jsonb("evidence_snapshot").$type<RemediationEvidenceSnapshot>().notNull(),
    evidenceClaimIds: jsonb("evidence_claim_ids").$type<string[]>().notNull().default([]),
    contextSnapshotHash: text("context_snapshot_hash").notNull(),
    contentHash: text("content_hash"),
    promptVersion: text("prompt_version").notNull(),
    modelName: text("model_name").notNull(),
    aiMode: text("ai_mode").notNull(),
    validationStatus: text("validation_status").notNull().default("pending"),
    validationIssues: jsonb("validation_issues").$type<string[]>().notNull().default([]),
    validationResults: jsonb("validation_results")
      .$type<RemediationValidationCheckResult[]>()
      .notNull()
      .default([]),
    requestedBy: text("requested_by").notNull(),
    requestedByUserId: text("requested_by_user_id").notNull(),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    manuallyAppliedAt: timestamp("manually_applied_at", { withTimezone: true }),
    manuallyAppliedBy: text("manually_applied_by"),
    manuallyAppliedNote: text("manually_applied_note"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("remediation_proposals_org_finding_skill_ver_uq").on(
      table.organizationId,
      table.findingId,
      table.skillId,
      table.version,
    ),
    index("remediation_proposals_org_status_idx").on(
      table.organizationId,
      table.status,
      table.createdAt.desc(),
    ),
    index("remediation_proposals_finding_idx").on(table.findingId, table.createdAt.desc()),
    index("remediation_proposals_target_doc_idx").on(
      table.targetDocumentId,
      table.createdAt.desc(),
    ),
    check(
      "remediation_proposals_skill_chk",
      sql`${table.skillId} IN ('update_document_section_value', 'flag_document_for_review')`,
    ),
    check(
      "remediation_proposals_status_chk",
      sql`${table.status} IN ('queued', 'generating', 'proposed', 'validation_failed', 'approved', 'rejected', 'superseded', 'stale', 'failed', 'manually_applied')`,
    ),
    check(
      "remediation_proposals_validation_status_chk",
      sql`${table.validationStatus} IN ('pending', 'passed', 'flagged', 'failed')`,
    ),
    check(
      "remediation_proposals_ai_mode_chk",
      sql`${table.aiMode} IN ('mock', 'disabled', 'live')`,
    ),
    check("remediation_proposals_version_chk", sql`${table.version} >= 1`),
    check("remediation_proposals_target_ver_chk", sql`${table.targetDocumentVersion} >= 1`),
    check(
      "remediation_proposals_ctx_hash_chk",
      sql`${table.contextSnapshotHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "remediation_proposals_content_hash_chk",
      sql`${table.contentHash} IS NULL OR ${table.contentHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "remediation_proposals_orig_hash_chk",
      sql`${table.originalTextHash} IS NULL OR ${table.originalTextHash} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const remediationProposalApprovals = pgTable(
  "remediation_proposal_approvals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => remediationProposals.id, { onDelete: "restrict" }),
    approvedContentHash: text("approved_content_hash").notNull(),
    decision: text("decision").notNull(),
    decisionNote: text("decision_note"),
    reviewerIdentity: text("reviewer_identity").notNull(),
    reviewerUserId: text("reviewer_user_id").notNull(),
    selfApprovalException: boolean("self_approval_exception").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("remediation_proposal_approvals_uq").on(
      table.organizationId,
      table.proposalId,
      table.reviewerUserId,
      table.approvedContentHash,
      table.decision,
    ),
    index("remediation_proposal_approvals_proposal_idx").on(
      table.proposalId,
      table.createdAt.desc(),
    ),
    check(
      "remediation_proposal_approvals_decision_chk",
      sql`${table.decision} IN ('approved', 'rejected')`,
    ),
    check(
      "remediation_proposal_approvals_hash_chk",
      sql`${table.approvedContentHash} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const remediationProposalEvents = pgTable(
  "remediation_proposal_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => remediationProposals.id, { onDelete: "restrict" }),
    eventType: text("event_type").notNull(),
    actorIdentity: text("actor_identity").notNull(),
    actorUserId: text("actor_user_id"),
    previousStatus: text("previous_status"),
    newStatus: text("new_status").notNull(),
    contentHash: text("content_hash"),
    note: text("note"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("remediation_proposal_events_proposal_idx").on(table.proposalId, table.createdAt.desc()),
    index("remediation_proposal_events_org_idx").on(table.organizationId, table.createdAt.desc()),
  ],
);

export type RemediationProposalRow = typeof remediationProposals.$inferSelect;
export type NewRemediationProposalRow = typeof remediationProposals.$inferInsert;
export type RemediationProposalApprovalRow = typeof remediationProposalApprovals.$inferSelect;
export type NewRemediationProposalApprovalRow = typeof remediationProposalApprovals.$inferInsert;
export type RemediationProposalEventRow = typeof remediationProposalEvents.$inferSelect;
export type NewRemediationProposalEventRow = typeof remediationProposalEvents.$inferInsert;
