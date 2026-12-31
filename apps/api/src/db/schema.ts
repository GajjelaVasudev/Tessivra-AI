import { sql, type SQL } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  foreignKey,
  halfvec,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export * from "./auth-schema.js";

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

export const ALLOWED_DOCUMENT_MIME_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/msword",
  "text/plain",
  "text/csv",
  "text/markdown",
] as const;

export const DOCUMENT_STATUSES = [
  "uploaded",
  "queued",
  "processing",
  "parsed",
  "failed",
  "archived",
] as const;

export const PARSE_EXECUTION_STATUSES = [
  "queued",
  "processing",
  "succeeded",
  "failed",
  "superseded",
] as const;

export const EXTRACTION_EXECUTION_STATUSES = [
  "queued",
  "processing",
  "succeeded",
  "failed",
  "superseded",
] as const;

export const DOCUMENT_CATEGORIES = [
  "act_legislation",
  "rules_regulations",
  "amendment",
  "guidelines",
  "internal_policy",
  "sop_procedure",
  "faq",
  "contract_agreement",
  "training_material",
  "report",
  "other_unknown",
] as const;

export const EXTRACTION_CLAIM_CATEGORIES = [
  "requirement",
  "prohibition",
  "permission",
  "definition",
  "deadline",
  "condition_exception",
  "procedure",
  "penalty_consequence",
  "policy",
  "amendment_change",
  "informational_statement",
] as const;

export const CLAIM_CATEGORIES = [
  ...EXTRACTION_CLAIM_CATEGORIES,
  // Legacy categories retained for backward compatibility with existing records
  "business_rule",
  "responsibility",
] as const;

export const CLAIM_VALIDATION_STATUSES = ["accepted", "flagged", "rejected"] as const;

export const CLAIM_REVIEW_STATUSES = ["proposed", "approved", "rejected"] as const;

export const AI_USAGE_SOURCES = ["provider_reported", "estimated", "unavailable"] as const;
export const AI_COST_BASES = ["actual_tokens", "estimated_tokens", "not_available"] as const;
export const AI_REQUEST_STATUSES = ["succeeded", "failed", "blocked"] as const;
export const CHANGE_ANALYSIS_STATUSES = [
  "queued",
  "processing",
  "succeeded",
  "failed",
  "superseded",
] as const;
export const CLAIM_CHANGE_TYPES = ["modified", "added", "removed", "ambiguous"] as const;
export const CHANGE_SIGNIFICANCE_LEVELS = ["high", "medium", "low"] as const;
export const IMPACT_CLASSIFICATIONS = [
  "confirmed_outdated",
  "potentially_affected",
  "related_unaffected",
] as const;
export const IMPACT_CATEGORIES = [
  "deadline_shift",
  "obligation_change",
  "prohibition_change",
  "scope_change",
  "definition_change",
  "procedure_change",
  "rule_removal",
  "rule_addition",
  "contradiction_risk",
] as const;
export const IMPACT_RELATIONSHIP_TYPES = ["direct", "indirect", "uncertain"] as const;
export const IMPACT_SEVERITY_LEVELS = ["critical", "high", "medium", "low"] as const;
export const IMPACT_REVIEW_ACTIONS = ["approve", "reject"] as const;
export const EXTRACTION_SECTION_OUTCOMES = [
  "extracted_claims",
  "no_relevant_claims",
  "failed",
  "skipped_unsupported_language",
  "incomplete_input",
] as const;
export const CLAIM_REJECTION_STAGES = ["evidence_verification", "quality_validation"] as const;
export const KNOWLEDGE_ENTITY_TYPES = [
  "organization",
  "department",
  "team",
  "person",
  "role",
  "policy",
  "process",
  "workflow",
  "system_application",
  "document",
  "regulatory_authority",
  "product_service",
  "domain_entity",
] as const;
export const KNOWLEDGE_ENTITY_VERIFICATION_STATUSES = [
  "candidate",
  "verified",
  "rejected",
  "superseded",
] as const;
export const KNOWLEDGE_RELATION_TYPES = [
  "has_department",
  "has_team",
  "has_member",
  "has_role",
  "owns",
  "contains_workflow",
  "uses_system",
  "describes_process",
  "supports_claim",
  "depends_on",
  "governs",
  "applies_to",
  "owned_by",
  "enforced_by",
  "affects_process",
  "affects_team",
  "belongs_to_document",
  "supersedes_document",
  "supersedes_claim",
  "contradicts_claim",
  "supported_by_evidence",
] as const;
export const GOVERNANCE_FINDING_TYPES = [
  "policy_without_owner",
  "process_without_owner",
  "workflow_missing_documentation",
  "unverified_relationship",
  "conflicting_ownership",
  "document_referencing_superseded_policy",
  "process_depending_on_outdated_rule",
  "system_undocumented_dependency",
] as const;
export const GOVERNANCE_FINDING_STATUSES = [
  "proposed",
  "acknowledged",
  "resolved",
  "dismissed",
] as const;
export const ENTITY_RESOLUTION_STATUSES = ["candidate", "approved", "rejected"] as const;
export const KNOWLEDGE_RELATIONSHIP_STATUSES = [
  "proposed",
  "confirmed",
  "rejected",
  "superseded",
] as const;
export const CLAIM_TEMPORAL_STATUSES = [
  "current",
  "historical",
  "superseded",
  "future",
  "unverified",
] as const;

export type DocumentMimeType = (typeof ALLOWED_DOCUMENT_MIME_TYPES)[number];
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];
export type ParseExecutionStatus = (typeof PARSE_EXECUTION_STATUSES)[number];
export type ExtractionExecutionStatus = (typeof EXTRACTION_EXECUTION_STATUSES)[number];
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];
export type ExtractionClaimCategory = (typeof EXTRACTION_CLAIM_CATEGORIES)[number];
export type ClaimCategory = (typeof CLAIM_CATEGORIES)[number];
export type ClaimValidationStatus = (typeof CLAIM_VALIDATION_STATUSES)[number];
export type ClaimReviewStatus = (typeof CLAIM_REVIEW_STATUSES)[number];
export type AiUsageSource = (typeof AI_USAGE_SOURCES)[number];
export type AiCostBasis = (typeof AI_COST_BASES)[number];
export type AiRequestStatus = (typeof AI_REQUEST_STATUSES)[number];
export type ChangeAnalysisStatus = (typeof CHANGE_ANALYSIS_STATUSES)[number];
export type ClaimChangeType = (typeof CLAIM_CHANGE_TYPES)[number];
export type ChangeSignificanceLevel = (typeof CHANGE_SIGNIFICANCE_LEVELS)[number];
export type ImpactClassification = (typeof IMPACT_CLASSIFICATIONS)[number];
export type ImpactCategory = (typeof IMPACT_CATEGORIES)[number];
export type ImpactRelationshipType = (typeof IMPACT_RELATIONSHIP_TYPES)[number];
export type ImpactSeverityLevel = (typeof IMPACT_SEVERITY_LEVELS)[number];
export type ImpactReviewAction = (typeof IMPACT_REVIEW_ACTIONS)[number];
export type ExtractionSectionOutcome = (typeof EXTRACTION_SECTION_OUTCOMES)[number];
export type ClaimRejectionStage = (typeof CLAIM_REJECTION_STAGES)[number];
export type KnowledgeEntityType = (typeof KNOWLEDGE_ENTITY_TYPES)[number];
export type KnowledgeEntityVerificationStatus =
  (typeof KNOWLEDGE_ENTITY_VERIFICATION_STATUSES)[number];
export type KnowledgeRelationType = (typeof KNOWLEDGE_RELATION_TYPES)[number];
export type KnowledgeRelationshipStatus = (typeof KNOWLEDGE_RELATIONSHIP_STATUSES)[number];
export type GovernanceFindingType = (typeof GOVERNANCE_FINDING_TYPES)[number];
export type GovernanceFindingStatus = (typeof GOVERNANCE_FINDING_STATUSES)[number];
export type EntityResolutionStatus = (typeof ENTITY_RESOLUTION_STATUSES)[number];
export type ClaimTemporalStatus = (typeof CLAIM_TEMPORAL_STATUSES)[number];

export interface RejectedEvidenceCheckSnapshot {
  sectionId: string;
  verbatimQuote: string;
  matched: boolean;
  reason: string | null;
}

export interface PageCoverageReport {
  totalPages: number;
  parsedPages: number[];
  failedPages: number[];
  coverageRatio: number;
}

export interface ClassificationEvidenceSnapshot {
  sectionId: string;
  verbatimQuote: string;
  pageNo: number | null;
}

export interface AmendmentDetails {
  targetInstrument: string | null;
  amendedProvision: string | null;
  replacementOrInsertedText: string | null;
  effectiveDate: string | null;
  sourceReference: string | null;
}

export interface EvidenceSnapshot {
  sectionId: string;
  sectionHeading: string | null;
  sectionPath: string[] | null;
  verbatimQuote: string;
  pageNo: number | null;
  anchor: EvidenceAnchor;
}

export interface ConfidenceFactorsSnapshot {
  exactClaimSupersession: boolean;
  directEntityMatches: number;
  evidenceCompleteness: number;
  scopeJurisdictionCompatible: boolean;
  effectiveDateCompatible: boolean;
  exceptionCompatible: boolean;
  relationshipDirectness: ImpactRelationshipType;
}

export interface ReviewEvidenceAuditSnapshot {
  previousPolicyEvidence: EvidenceSnapshot[];
  updatedPolicyEvidence: EvidenceSnapshot[];
  affectedDocumentEvidence: EvidenceSnapshot[];
}

export interface PdfBoundingBox {
  l: number;
  t: number;
  r: number;
  b: number;
  coordOrigin: string;
}

export type EvidenceAnchor =
  | {
      kind: "pdf_bbox";
      pageNo: number;
      bbox: PdfBoundingBox | null;
      charspan: [number, number] | null;
      doclingItemRef: string | null;
      sectionPath: string[];
    }
  | {
      kind: "structured_node";
      sectionPath: string[];
      itemType: string;
      doclingItemRef: string | null;
    };

/**
 * Logical document identity grouping immutable document versions cleanly within one organization.
 */
export const logicalDocuments = pgTable(
  "logical_documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    title: text("title").notNull(),
    currentDocumentId: uuid("current_document_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("logical_documents_org_updated_idx").on(table.organizationId, table.updatedAt.desc()),
    check("logical_documents_title_len_chk", sql`char_length(${table.title}) BETWEEN 1 AND 255`),
  ],
);

/**
 * Core `documents` metadata table scoped per organization with PostgreSQL RLS isolation.
 */
export const documents = pgTable(
  "documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    logicalDocumentId: uuid("logical_document_id").references(() => logicalDocuments.id, {
      onDelete: "set null",
    }),
    versionNumber: integer("version_number").notNull().default(1),
    previousVersionId: uuid("previous_version_id").references((): AnyPgColumn => documents.id, {
      onDelete: "set null",
    }),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    storageKey: text("storage_key").notNull(),
    contentHash: text("content_hash").notNull(),
    status: text("status").notNull().default("uploaded"),
    parseGeneration: integer("parse_generation").notNull().default(0),
    activeParseAttemptId: uuid("active_parse_attempt_id").references(
      (): AnyPgColumn => parseAttempts.id,
      { onDelete: "set null" },
    ),
    extractionGeneration: integer("extraction_generation").notNull().default(0),
    activeExtractionRunId: uuid("active_extraction_run_id").references(
      (): AnyPgColumn => extractionRuns.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("documents_storage_key_uq").on(table.storageKey),
    uniqueIndex("documents_org_content_hash_uq").on(table.organizationId, table.contentHash),
    uniqueIndex("documents_logical_version_uq")
      .on(table.logicalDocumentId, table.versionNumber)
      .where(sql`${table.logicalDocumentId} IS NOT NULL`),
    index("documents_logical_doc_idx").on(table.logicalDocumentId, table.versionNumber),
    index("documents_org_id_idx").on(table.organizationId, table.createdAt.desc()),
    index("documents_created_at_idx").on(table.createdAt.desc()),
    index("documents_status_idx").on(table.status),
    check("documents_version_number_chk", sql`${table.versionNumber} >= 1`),
    check("documents_filename_len_chk", sql`char_length(${table.filename}) BETWEEN 1 AND 255`),
    check(
      "documents_mime_type_chk",
      sql`${table.mimeType} IN ('application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/msword', 'text/plain', 'text/csv', 'text/markdown')`,
    ),
    check(
      "documents_size_bytes_chk",
      sql`${table.sizeBytes} > 0 AND ${table.sizeBytes} <= 20971520`,
    ),
    check("documents_content_hash_chk", sql`${table.contentHash} ~ '^[0-9a-f]{64}$'`),
    check(
      "documents_status_chk",
      sql`${table.status} IN ('uploaded', 'queued', 'processing', 'parsed', 'failed', 'archived')`,
    ),
    check("documents_parse_generation_chk", sql`${table.parseGeneration} >= 0`),
    check("documents_extraction_generation_chk", sql`${table.extractionGeneration} >= 0`),
  ],
);

/**
 * Per-attempt execution ledger for Docling document parsing.
 * Enforces one active (`queued` or `processing`) attempt and one published attempt per document.
 */
export const parseAttempts = pgTable(
  "parse_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    jobGeneration: integer("job_generation").notNull(),
    attemptNumber: integer("attempt_number").notNull().default(1),
    pgBossJobId: text("pg_boss_job_id"),
    executionStatus: text("execution_status").notNull().default("queued"),
    parserVersion: text("parser_version"),
    doclingStatus: text("docling_status"),
    pageCount: integer("page_count"),
    parsedPagesCount: integer("parsed_pages_count"),
    failedPagesCount: integer("failed_pages_count"),
    pageCoverage: jsonb("page_coverage").$type<PageCoverageReport | null>(),
    sectionCount: integer("section_count"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    isPublished: boolean("is_published").notNull().default(false),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("parse_attempts_doc_id_id_uq").on(table.documentId, table.id),
    uniqueIndex("parse_attempts_doc_gen_attempt_uq").on(
      table.documentId,
      table.jobGeneration,
      table.attemptNumber,
    ),
    uniqueIndex("parse_attempts_active_doc_uq")
      .on(table.documentId)
      .where(sql`${table.executionStatus} IN ('queued', 'processing')`),
    uniqueIndex("parse_attempts_published_doc_uq")
      .on(table.documentId)
      .where(sql`${table.isPublished} = true`),
    index("parse_attempts_document_id_idx").on(table.documentId, table.createdAt.desc()),
    check(
      "parse_attempts_execution_status_chk",
      sql`${table.executionStatus} IN ('queued', 'processing', 'succeeded', 'failed', 'superseded')`,
    ),
    check("parse_attempts_job_generation_chk", sql`${table.jobGeneration} >= 1`),
    check("parse_attempts_attempt_number_chk", sql`${table.attemptNumber} >= 1`),
    check(
      "parse_attempts_page_count_chk",
      sql`${table.pageCount} IS NULL OR ${table.pageCount} >= 0`,
    ),
    check(
      "parse_attempts_parsed_pages_chk",
      sql`${table.parsedPagesCount} IS NULL OR ${table.parsedPagesCount} >= 0`,
    ),
    check(
      "parse_attempts_failed_pages_chk",
      sql`${table.failedPagesCount} IS NULL OR ${table.failedPagesCount} >= 0`,
    ),
    check(
      "parse_attempts_section_count_chk",
      sql`${table.sectionCount} IS NULL OR ${table.sectionCount} >= 0`,
    ),
  ],
);

/**
 * Evidence-preserving normalized sections emitted by Docling parsing.
 * Scoped strictly to a single `(document_id, parse_attempt_id)` via composite FK.
 */
export const documentSections = pgTable(
  "document_sections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    parseAttemptId: uuid("parse_attempt_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    heading: text("heading").notNull(),
    headingLevel: integer("heading_level").notNull().default(1),
    sectionPath: jsonb("section_path").$type<string[]>().notNull(),
    content: text("content").notNull(),
    contentHash: text("content_hash").notNull(),
    pageNo: integer("page_no"),
    pageEnd: integer("page_end"),
    anchor: jsonb("anchor").$type<EvidenceAnchor>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.documentId, table.parseAttemptId],
      foreignColumns: [parseAttempts.documentId, parseAttempts.id],
      name: "document_sections_doc_attempt_fk",
    }).onDelete("cascade"),
    uniqueIndex("document_sections_doc_id_id_uq").on(table.documentId, table.id),
    uniqueIndex("document_sections_attempt_ordinal_uq").on(table.parseAttemptId, table.ordinal),
    index("document_sections_document_id_idx").on(table.documentId, table.ordinal),
    check("document_sections_ordinal_chk", sql`${table.ordinal} >= 0`),
    check("document_sections_heading_level_chk", sql`${table.headingLevel} BETWEEN 1 AND 6`),
    check("document_sections_page_no_chk", sql`${table.pageNo} IS NULL OR ${table.pageNo} >= 1`),
    check("document_sections_page_end_chk", sql`${table.pageEnd} IS NULL OR ${table.pageEnd} >= 1`),
    check("document_sections_content_hash_chk", sql`${table.contentHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

/**
 * Per-run execution ledger for AI knowledge extraction against a published parse attempt.
 * Enforces at most one active (`queued` or `processing`) and one published extraction run per document.
 */
export const extractionRuns = pgTable(
  "extraction_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    parseAttemptId: uuid("parse_attempt_id").notNull(),
    jobGeneration: integer("job_generation").notNull(),
    attemptNumber: integer("attempt_number").notNull().default(1),
    pgBossJobId: text("pg_boss_job_id"),
    executionStatus: text("execution_status").notNull().default("queued"),
    aiMode: text("ai_mode").notNull(),
    modelName: text("model_name").notNull(),
    sectionsSignature: text("sections_signature").notNull(),
    documentCategory: text("document_category"),
    classificationConfidence: real("classification_confidence"),
    classificationReasoning: text("classification_reasoning"),
    classificationEvidence: jsonb("classification_evidence")
      .$type<ClassificationEvidenceSnapshot[]>()
      .notNull()
      .default([]),
    claimsExtractedCount: integer("claims_extracted_count"),
    claimsFlaggedCount: integer("claims_flagged_count"),
    claimsRejectedCount: integer("claims_rejected_count"),
    totalSectionsCount: integer("total_sections_count"),
    evaluatedSectionsCount: integer("evaluated_sections_count"),
    failedSectionsCount: integer("failed_sections_count"),
    skippedSectionsCount: integer("skipped_sections_count"),
    errorCode: text("error_code"),
    errorCategory: text("error_category"),
    errorMessage: text("error_message"),
    isPublished: boolean("is_published").notNull().default(false),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.documentId, table.parseAttemptId],
      foreignColumns: [parseAttempts.documentId, parseAttempts.id],
      name: "extraction_runs_doc_parse_attempt_fk",
    }).onDelete("cascade"),
    uniqueIndex("extraction_runs_doc_id_id_uq").on(table.documentId, table.id),
    uniqueIndex("extraction_runs_doc_gen_attempt_uq").on(
      table.documentId,
      table.jobGeneration,
      table.attemptNumber,
    ),
    uniqueIndex("extraction_runs_active_doc_uq")
      .on(table.documentId)
      .where(sql`${table.executionStatus} IN ('queued', 'processing')`),
    uniqueIndex("extraction_runs_published_doc_uq")
      .on(table.documentId)
      .where(sql`${table.isPublished} = true`),
    index("extraction_runs_document_id_idx").on(table.documentId, table.createdAt.desc()),
    check(
      "extraction_runs_execution_status_chk",
      sql`${table.executionStatus} IN ('queued', 'processing', 'succeeded', 'failed', 'superseded')`,
    ),
    check("extraction_runs_ai_mode_chk", sql`${table.aiMode} IN ('mock', 'disabled', 'live')`),
    check("extraction_runs_job_generation_chk", sql`${table.jobGeneration} >= 1`),
    check("extraction_runs_attempt_number_chk", sql`${table.attemptNumber} >= 1`),
    check("extraction_runs_sections_sig_chk", sql`${table.sectionsSignature} ~ '^[0-9a-f]{64}$'`),
    check(
      "extraction_runs_doc_category_chk",
      sql`${table.documentCategory} IS NULL OR ${table.documentCategory} IN ('act_legislation', 'rules_regulations', 'amendment', 'guidelines', 'internal_policy', 'sop_procedure', 'faq', 'contract_agreement', 'training_material', 'report', 'other_unknown')`,
    ),
    check(
      "extraction_runs_class_conf_chk",
      sql`${table.classificationConfidence} IS NULL OR (${table.classificationConfidence} >= 0 AND ${table.classificationConfidence} <= 1)`,
    ),
    check(
      "extraction_runs_total_sections_chk",
      sql`${table.totalSectionsCount} IS NULL OR ${table.totalSectionsCount} >= 0`,
    ),
    check(
      "extraction_runs_eval_sections_chk",
      sql`${table.evaluatedSectionsCount} IS NULL OR ${table.evaluatedSectionsCount} >= 0`,
    ),
    check(
      "extraction_runs_failed_sections_chk",
      sql`${table.failedSectionsCount} IS NULL OR ${table.failedSectionsCount} >= 0`,
    ),
    check(
      "extraction_runs_skipped_sections_chk",
      sql`${table.skippedSectionsCount} IS NULL OR ${table.skippedSectionsCount} >= 0`,
    ),
  ],
);

/**
 * Structured organizational claims extracted from parsed document sections.
 * Never automatically approved; starts in `proposed` review status.
 */
export const claims = pgTable(
  "claims",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    organizationId: text("organization_id").notNull(),
    parseAttemptId: uuid("parse_attempt_id").notNull(),
    extractionRunId: uuid("extraction_run_id").notNull(),
    category: text("category").notNull(),
    claimStatement: text("claim_statement").notNull(),
    subject: text("subject").notNull(),
    predicate: text("predicate").notNull(),
    objectValue: text("object_value").notNull(),
    conditions: jsonb("conditions").$type<string[]>().notNull(),
    applicabilityScope: text("applicability_scope"),
    effectiveDate: text("effective_date"),
    deadlineOrDuration: text("deadline_or_duration"),
    sourceSection: text("source_section"),
    sourcePage: integer("source_page"),
    amendmentDetails: jsonb("amendment_details").$type<AmendmentDetails | null>(),
    validationStatus: text("validation_status").notNull().default("accepted"),
    validationIssues: jsonb("validation_issues").$type<string[]>().notNull().default([]),
    confidence: real("confidence"),
    claimFingerprint: text("claim_fingerprint").notNull(),
    reviewStatus: text("review_status").notNull().default("proposed"),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    isActive: boolean("is_active").notNull().default(true),
    validFrom: timestamp("valid_from", { withTimezone: true }),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    observedAt: timestamp("observed_at", { withTimezone: true }).defaultNow().notNull(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    supersededByClaimId: uuid("superseded_by_claim_id").references((): AnyPgColumn => claims.id, {
      onDelete: "set null",
    }),
    temporalStatus: text("temporal_status").notNull().default("current"),
    embeddingContentHash: text("embedding_content_hash"),
    embeddingModel: text("embedding_model"),
    embedding: halfvec("embedding", { dimensions: 1536 }),
    searchTsv: tsvector("search_tsv").generatedAlwaysAs(
      (): SQL =>
        sql`to_tsvector('english', coalesce(${claims.subject}, '') || ' ' || coalesce(${claims.predicate}, '') || ' ' || coalesce(${claims.objectValue}, '') || ' ' || coalesce(${claims.claimStatement}, '') || ' ' || coalesce(${claims.sourceSection}, ''))`,
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.documentId, table.extractionRunId],
      foreignColumns: [extractionRuns.documentId, extractionRuns.id],
      name: "claims_doc_extraction_run_fk",
    }).onDelete("cascade"),
    uniqueIndex("claims_doc_id_id_uq").on(table.documentId, table.id),
    uniqueIndex("claims_run_fingerprint_uq").on(table.extractionRunId, table.claimFingerprint),
    index("claims_document_id_idx").on(table.documentId, table.createdAt.desc()),
    index("claims_review_status_idx").on(table.reviewStatus, table.createdAt.desc()),
    index("claims_active_idx").on(table.isActive, table.reviewStatus),
    index("claims_validation_status_idx").on(table.validationStatus, table.isActive),
    index("claims_org_temporal_idx").on(table.organizationId, table.temporalStatus, table.isActive),
    index("claims_superseded_by_idx").on(table.supersededByClaimId),
    index("claims_search_tsv_gin_idx").using("gin", table.searchTsv),
    index("claims_embedding_hnsw_idx").using("hnsw", table.embedding.op("halfvec_cosine_ops")),
    check(
      "claims_temporal_status_chk",
      sql`${table.temporalStatus} IN ('current', 'historical', 'superseded', 'future', 'unverified')`,
    ),
    check(
      "claims_category_chk",
      sql`${table.category} IN ('requirement', 'prohibition', 'permission', 'definition', 'deadline', 'condition_exception', 'procedure', 'penalty_consequence', 'policy', 'amendment_change', 'informational_statement', 'business_rule', 'responsibility')`,
    ),
    check(
      "claims_validation_status_chk",
      sql`${table.validationStatus} IN ('accepted', 'flagged', 'rejected')`,
    ),
    check("claims_source_page_chk", sql`${table.sourcePage} IS NULL OR ${table.sourcePage} >= 1`),
    check(
      "claims_review_status_chk",
      sql`${table.reviewStatus} IN ('proposed', 'approved', 'rejected')`,
    ),
    check(
      "claims_confidence_chk",
      sql`${table.confidence} IS NULL OR (${table.confidence} >= 0 AND ${table.confidence} <= 1)`,
    ),
    check("claims_fingerprint_chk", sql`${table.claimFingerprint} ~ '^[0-9a-f]{64}$'`),
  ],
);

/**
 * Verified source evidence linking each claim back to exact document section quotations
 * and Docling evidence anchors without modifying or fabricating provenance.
 */
export const claimEvidence = pgTable(
  "claim_evidence",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    claimId: uuid("claim_id").notNull(),
    sectionId: uuid("section_id").notNull(),
    verbatimQuote: text("verbatim_quote").notNull(),
    quoteHash: text("quote_hash").notNull(),
    matchType: text("match_type").notNull(),
    charStart: integer("char_start").notNull(),
    charEnd: integer("char_end").notNull(),
    pageNo: integer("page_no"),
    anchor: jsonb("anchor").$type<EvidenceAnchor>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.documentId, table.claimId],
      foreignColumns: [claims.documentId, claims.id],
      name: "claim_evidence_doc_claim_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.documentId, table.sectionId],
      foreignColumns: [documentSections.documentId, documentSections.id],
      name: "claim_evidence_doc_section_fk",
    }).onDelete("cascade"),
    uniqueIndex("claim_evidence_claim_section_quote_uq").on(
      table.claimId,
      table.sectionId,
      table.quoteHash,
    ),
    index("claim_evidence_claim_id_idx").on(table.claimId),
    index("claim_evidence_section_id_idx").on(table.sectionId),
    check(
      "claim_evidence_match_type_chk",
      sql`${table.matchType} IN ('exact', 'whitespace_normalized')`,
    ),
    check(
      "claim_evidence_char_range_chk",
      sql`${table.charStart} >= 0 AND ${table.charEnd} > ${table.charStart}`,
    ),
    check("claim_evidence_page_no_chk", sql`${table.pageNo} IS NULL OR ${table.pageNo} >= 1`),
    check("claim_evidence_quote_hash_chk", sql`${table.quoteHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

/**
 * Append-only audit history of human review decisions (`approved` / `rejected`).
 */
export const claimReviewDecisions = pgTable(
  "claim_review_decisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    claimId: uuid("claim_id").notNull(),
    previousStatus: text("previous_status").notNull(),
    newStatus: text("new_status").notNull(),
    decisionNote: text("decision_note"),
    reviewerIdentity: text("reviewer_identity").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.documentId, table.claimId],
      foreignColumns: [claims.documentId, claims.id],
      name: "claim_review_decisions_doc_claim_fk",
    }).onDelete("cascade"),
    index("claim_review_decisions_claim_id_idx").on(table.claimId, table.createdAt.desc()),
    check(
      "claim_review_prev_status_chk",
      sql`${table.previousStatus} IN ('proposed', 'approved', 'rejected')`,
    ),
    check("claim_review_new_status_chk", sql`${table.newStatus} IN ('approved', 'rejected')`),
  ],
);

/**
 * Per-request AI token usage and configurable cost telemetry.
 * Explicitly separates provider-reported tokens from locally estimated counts.
 */
export const aiUsageRecords = pgTable(
  "ai_usage_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    provider: text("provider").notNull(),
    aiMode: text("ai_mode").notNull(),
    modelName: text("model_name").notNull(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    extractionRunId: uuid("extraction_run_id"),
    changeAnalysisId: uuid("change_analysis_id"),
    remediationProposalId: uuid("remediation_proposal_id"),
    sectionBatchIndex: integer("section_batch_index").notNull().default(0),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    totalTokens: integer("total_tokens"),
    estimatedInputTokens: integer("estimated_input_tokens"),
    estimatedOutputTokens: integer("estimated_output_tokens"),
    usageSource: text("usage_source").notNull(),
    estimatedCostUsd: numeric("estimated_cost_usd", { precision: 12, scale: 6 }),
    costBasis: text("cost_basis").notNull(),
    requestStatus: text("request_status").notNull(),
    errorCategory: text("error_category"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.documentId, table.extractionRunId],
      foreignColumns: [extractionRuns.documentId, extractionRuns.id],
      name: "ai_usage_records_doc_run_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.changeAnalysisId],
      foreignColumns: [changeAnalyses.id],
      name: "ai_usage_records_change_analysis_fk",
    }).onDelete("cascade"),
    index("ai_usage_records_doc_id_idx").on(table.documentId, table.createdAt.desc()),
    index("ai_usage_records_run_id_idx").on(table.extractionRunId, table.createdAt.desc()),
    index("ai_usage_records_analysis_id_idx").on(table.changeAnalysisId, table.createdAt.desc()),
    check(
      "ai_usage_records_parent_chk",
      sql`${table.extractionRunId} IS NOT NULL OR ${table.changeAnalysisId} IS NOT NULL OR ${table.remediationProposalId} IS NOT NULL`,
    ),
    check("ai_usage_records_ai_mode_chk", sql`${table.aiMode} IN ('mock', 'disabled', 'live')`),
    check(
      "ai_usage_records_usage_source_chk",
      sql`${table.usageSource} IN ('provider_reported', 'estimated', 'unavailable')`,
    ),
    check(
      "ai_usage_records_cost_basis_chk",
      sql`${table.costBasis} IN ('actual_tokens', 'estimated_tokens', 'not_available')`,
    ),
    check(
      "ai_usage_records_request_status_chk",
      sql`${table.requestStatus} IN ('succeeded', 'failed', 'blocked')`,
    ),
  ],
);

/**
 * Policy change analysis runs comparing two extracted document versions.
 */
export const changeAnalyses = pgTable(
  "change_analyses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    logicalDocumentId: uuid("logical_document_id").references(() => logicalDocuments.id, {
      onDelete: "set null",
    }),
    previousDocumentId: uuid("previous_document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    newDocumentId: uuid("new_document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    previousExtractionRunId: uuid("previous_extraction_run_id").notNull(),
    newExtractionRunId: uuid("new_extraction_run_id").notNull(),
    analysisGeneration: integer("analysis_generation").notNull().default(1),
    pgBossJobId: text("pg_boss_job_id"),
    executionStatus: text("execution_status").notNull().default("queued"),
    aiMode: text("ai_mode").notNull(),
    modelName: text("model_name").notNull(),
    comparisonSignature: text("comparison_signature").notNull(),
    changesDetectedCount: integer("changes_detected_count"),
    unchangedCount: integer("unchanged_count"),
    contradictionsCount: integer("contradictions_count"),
    supersessionsCount: integer("supersessions_count"),
    findingsCount: integer("findings_count"),
    errorCode: text("error_code"),
    errorCategory: text("error_category"),
    errorMessage: text("error_message"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.previousDocumentId, table.previousExtractionRunId],
      foreignColumns: [extractionRuns.documentId, extractionRuns.id],
      name: "change_analyses_prev_run_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.newDocumentId, table.newExtractionRunId],
      foreignColumns: [extractionRuns.documentId, extractionRuns.id],
      name: "change_analyses_new_run_fk",
    }).onDelete("cascade"),
    uniqueIndex("change_analyses_pair_gen_uq").on(
      table.previousDocumentId,
      table.newDocumentId,
      table.analysisGeneration,
    ),
    uniqueIndex("change_analyses_active_pair_uq")
      .on(table.previousDocumentId, table.newDocumentId)
      .where(sql`${table.executionStatus} IN ('queued', 'processing')`),
    index("change_analyses_pair_idx").on(
      table.previousDocumentId,
      table.newDocumentId,
      table.createdAt.desc(),
    ),
    index("change_analyses_org_idx").on(table.organizationId, table.createdAt.desc()),
    check(
      "change_analyses_distinct_docs_chk",
      sql`${table.previousDocumentId} <> ${table.newDocumentId}`,
    ),
    check("change_analyses_gen_chk", sql`${table.analysisGeneration} >= 1`),
    check(
      "change_analyses_status_chk",
      sql`${table.executionStatus} IN ('queued', 'processing', 'succeeded', 'failed', 'superseded')`,
    ),
    check("change_analyses_ai_mode_chk", sql`${table.aiMode} IN ('mock', 'disabled', 'live')`),
    check("change_analyses_sig_chk", sql`${table.comparisonSignature} ~ '^[0-9a-f]{64}$'`),
  ],
);

/**
 * Detected policy rule changes between two document versions, preserving both evidence snapshots.
 */
export const claimChanges = pgTable(
  "claim_changes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    analysisId: uuid("analysis_id")
      .notNull()
      .references(() => changeAnalyses.id, { onDelete: "cascade" }),
    previousDocumentId: uuid("previous_document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    newDocumentId: uuid("new_document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    previousClaimId: uuid("previous_claim_id"),
    newClaimId: uuid("new_claim_id"),
    changeType: text("change_type").notNull(),
    significance: text("significance").notNull(),
    affectedConcept: text("affected_concept").notNull(),
    changeField: text("change_field"),
    previousValue: text("previous_value"),
    newValue: text("new_value"),
    direction: text("direction"),
    explanation: text("explanation").notNull(),
    previousEvidence: jsonb("previous_evidence").$type<EvidenceSnapshot[]>().notNull(),
    newEvidence: jsonb("new_evidence").$type<EvidenceSnapshot[]>().notNull(),
    changeFingerprint: text("change_fingerprint").notNull(),
    confidence: real("confidence"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.previousDocumentId, table.previousClaimId],
      foreignColumns: [claims.documentId, claims.id],
      name: "claim_changes_prev_claim_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.newDocumentId, table.newClaimId],
      foreignColumns: [claims.documentId, claims.id],
      name: "claim_changes_new_claim_fk",
    }).onDelete("cascade"),
    uniqueIndex("claim_changes_analysis_fingerprint_uq").on(
      table.analysisId,
      table.changeFingerprint,
    ),
    index("claim_changes_analysis_idx").on(table.analysisId, table.createdAt),
    check(
      "claim_changes_type_chk",
      sql`${table.changeType} IN ('modified', 'added', 'removed', 'ambiguous')`,
    ),
    check(
      "claim_changes_significance_chk",
      sql`${table.significance} IN ('high', 'medium', 'low')`,
    ),
    check(
      "claim_changes_confidence_chk",
      sql`${table.confidence} IS NULL OR (${table.confidence} >= 0 AND ${table.confidence} <= 1)`,
    ),
    check("claim_changes_fingerprint_chk", sql`${table.changeFingerprint} ~ '^[0-9a-f]{64}$'`),
  ],
);

/**
 * Evidence-backed organizational impact findings linking changed rules to other active documents.
 */
export const impactFindings = pgTable(
  "impact_findings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    analysisId: uuid("analysis_id")
      .notNull()
      .references(() => changeAnalyses.id, { onDelete: "cascade" }),
    claimChangeId: uuid("claim_change_id")
      .notNull()
      .references(() => claimChanges.id, { onDelete: "cascade" }),
    changedClaimId: uuid("changed_claim_id").references(() => claims.id, { onDelete: "set null" }),
    affectedDocumentId: uuid("affected_document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    affectedClaimId: uuid("affected_claim_id").notNull(),
    impactClassification: text("impact_classification").notNull(),
    impactCategory: text("impact_category").notNull().default("obligation_change"),
    relationshipType: text("relationship_type").notNull().default("direct"),
    relationshipExplanation: text("relationship_explanation").notNull().default(""),
    previousRuleSummary: text("previous_rule_summary"),
    revisedRuleSummary: text("revised_rule_summary"),
    affectedTeams: jsonb("affected_teams").$type<string[]>().notNull(),
    affectedProcesses: jsonb("affected_processes").$type<string[]>().notNull(),
    matchedEntityIds: jsonb("matched_entity_ids").$type<string[]>().notNull().default([]),
    reason: text("reason").notNull(),
    recommendedAction: text("recommended_action").notNull(),
    previousPolicyEvidence: jsonb("previous_policy_evidence").$type<EvidenceSnapshot[]>().notNull(),
    updatedPolicyEvidence: jsonb("updated_policy_evidence").$type<EvidenceSnapshot[]>().notNull(),
    affectedDocumentEvidence: jsonb("affected_document_evidence")
      .$type<EvidenceSnapshot[]>()
      .notNull(),
    confidence: real("confidence"),
    confidenceRationale: text("confidence_rationale"),
    confidenceFactors: jsonb("confidence_factors").$type<ConfidenceFactorsSnapshot | null>(),
    severity: text("severity").notNull().default("medium"),
    severityRationale: text("severity_rationale"),
    findingFingerprint: text("finding_fingerprint").notNull(),
    findingVersion: integer("finding_version").notNull().default(1),
    previousFindingId: uuid("previous_finding_id"),
    version: integer("version").notNull().default(1),
    reviewStatus: text("review_status").notNull().default("proposed"),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.affectedDocumentId, table.affectedClaimId],
      foreignColumns: [claims.documentId, claims.id],
      name: "impact_findings_affected_claim_fk",
    }).onDelete("cascade"),
    uniqueIndex("impact_findings_analysis_fingerprint_uq").on(
      table.analysisId,
      table.findingFingerprint,
    ),
    index("impact_findings_analysis_idx").on(table.analysisId, table.createdAt),
    index("impact_findings_review_status_idx").on(table.reviewStatus, table.createdAt.desc()),
    index("impact_findings_org_status_idx").on(
      table.organizationId,
      table.reviewStatus,
      table.severity,
    ),
    index("impact_findings_doc_idx").on(table.affectedDocumentId, table.createdAt.desc()),
    check(
      "impact_findings_classification_chk",
      sql`${table.impactClassification} IN ('confirmed_outdated', 'potentially_affected', 'related_unaffected')`,
    ),
    check(
      "impact_findings_category_chk",
      sql`${table.impactCategory} IN ('deadline_shift', 'obligation_change', 'prohibition_change', 'scope_change', 'definition_change', 'procedure_change', 'rule_removal', 'rule_addition', 'contradiction_risk')`,
    ),
    check(
      "impact_findings_rel_type_chk",
      sql`${table.relationshipType} IN ('direct', 'indirect', 'uncertain')`,
    ),
    check(
      "impact_findings_severity_chk",
      sql`${table.severity} IN ('critical', 'high', 'medium', 'low')`,
    ),
    check(
      "impact_findings_review_status_chk",
      sql`${table.reviewStatus} IN ('proposed', 'approved', 'rejected')`,
    ),
    check(
      "impact_findings_confidence_chk",
      sql`${table.confidence} IS NULL OR (${table.confidence} >= 0 AND ${table.confidence} <= 1)`,
    ),
    check("impact_findings_version_chk", sql`${table.version} >= 1`),
    check("impact_findings_finding_ver_chk", sql`${table.findingVersion} >= 1`),
    check("impact_findings_fingerprint_chk", sql`${table.findingFingerprint} ~ '^[0-9a-f]{64}$'`),
  ],
);

/**
 * Append-only audit history of human decisions on impact findings.
 */
export const impactReviewDecisions = pgTable(
  "impact_review_decisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    analysisId: uuid("analysis_id")
      .notNull()
      .references(() => changeAnalyses.id, { onDelete: "cascade" }),
    findingId: uuid("finding_id")
      .notNull()
      .references(() => impactFindings.id, { onDelete: "cascade" }),
    action: text("action").notNull().default("approve"),
    previousStatus: text("previous_status").notNull(),
    newStatus: text("new_status").notNull(),
    decisionNote: text("decision_note"),
    reviewerIdentity: text("reviewer_identity").notNull(),
    findingVersion: integer("finding_version").notNull().default(1),
    evidenceSnapshot: jsonb("evidence_snapshot").$type<ReviewEvidenceAuditSnapshot | null>(),
    idempotencyKey: text("idempotency_key"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("impact_review_decisions_finding_idx").on(table.findingId, table.createdAt.desc()),
    uniqueIndex("impact_review_decisions_finding_idemp_uq")
      .on(table.findingId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    check("impact_review_action_chk", sql`${table.action} IN ('approve', 'reject')`),
    check(
      "impact_review_prev_status_chk",
      sql`${table.previousStatus} IN ('proposed', 'approved', 'rejected')`,
    ),
    check("impact_review_new_status_chk", sql`${table.newStatus} IN ('approved', 'rejected')`),
    check("impact_review_finding_ver_chk", sql`${table.findingVersion} >= 1`),
  ],
);

export type LogicalDocumentRow = typeof logicalDocuments.$inferSelect;
export type NewLogicalDocumentRow = typeof logicalDocuments.$inferInsert;
export type DocumentRow = typeof documents.$inferSelect;
export type NewDocumentRow = typeof documents.$inferInsert;
export type ParseAttemptRow = typeof parseAttempts.$inferSelect;
export type NewParseAttemptRow = typeof parseAttempts.$inferInsert;
export type DocumentSectionRow = typeof documentSections.$inferSelect;
export type NewDocumentSectionRow = typeof documentSections.$inferInsert;
export type ExtractionRunRow = typeof extractionRuns.$inferSelect;
export type NewExtractionRunRow = typeof extractionRuns.$inferInsert;
export type ClaimRow = typeof claims.$inferSelect;
export type NewClaimRow = typeof claims.$inferInsert;
export type ClaimEvidenceRow = typeof claimEvidence.$inferSelect;
export type NewClaimEvidenceRow = typeof claimEvidence.$inferInsert;
export type ClaimReviewDecisionRow = typeof claimReviewDecisions.$inferSelect;
export type NewClaimReviewDecisionRow = typeof claimReviewDecisions.$inferInsert;
export type AiUsageRecordRow = typeof aiUsageRecords.$inferSelect;
export type NewAiUsageRecordRow = typeof aiUsageRecords.$inferInsert;
export type ChangeAnalysisRow = typeof changeAnalyses.$inferSelect;
export type NewChangeAnalysisRow = typeof changeAnalyses.$inferInsert;
export type ClaimChangeRow = typeof claimChanges.$inferSelect;
export type NewClaimChangeRow = typeof claimChanges.$inferInsert;
export type ImpactFindingRow = typeof impactFindings.$inferSelect;
export type NewImpactFindingRow = typeof impactFindings.$inferInsert;
export type ImpactReviewDecisionRow = typeof impactReviewDecisions.$inferSelect;
export type NewImpactReviewDecisionRow = typeof impactReviewDecisions.$inferInsert;

/**
 * Per-section (and optional paragraph-split chunk) outcome ledger for every extraction run.
 * Makes partial failures, skipped non-English sections, and zero-claim evaluations transparent.
 */
export const extractionSectionOutcomes = pgTable(
  "extraction_section_outcomes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    extractionRunId: uuid("extraction_run_id").notNull(),
    sectionId: uuid("section_id").notNull(),
    chunkIndex: integer("chunk_index").notNull().default(0),
    chunkCount: integer("chunk_count").notNull().default(1),
    sectionHeading: text("section_heading").notNull(),
    pageStart: integer("page_start"),
    pageEnd: integer("page_end"),
    outcome: text("outcome").notNull(),
    aiMode: text("ai_mode").notNull(),
    modelName: text("model_name").notNull(),
    claimCount: integer("claim_count").notNull().default(0),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    totalTokens: integer("total_tokens"),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.documentId, table.extractionRunId],
      foreignColumns: [extractionRuns.documentId, extractionRuns.id],
      name: "extraction_section_outcomes_run_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.documentId, table.sectionId],
      foreignColumns: [documentSections.documentId, documentSections.id],
      name: "extraction_section_outcomes_section_fk",
    }).onDelete("cascade"),
    uniqueIndex("extraction_section_outcomes_run_sec_chunk_uq").on(
      table.extractionRunId,
      table.sectionId,
      table.chunkIndex,
    ),
    index("extraction_section_outcomes_run_idx").on(table.extractionRunId, table.createdAt.asc()),
    index("extraction_section_outcomes_doc_idx").on(table.documentId, table.extractionRunId),
    check(
      "extraction_section_outcomes_outcome_chk",
      sql`${table.outcome} IN ('extracted_claims', 'no_relevant_claims', 'failed', 'skipped_unsupported_language', 'incomplete_input')`,
    ),
    check(
      "extraction_section_outcomes_ai_mode_chk",
      sql`${table.aiMode} IN ('mock', 'disabled', 'live')`,
    ),
    check("extraction_section_outcomes_chunk_idx_chk", sql`${table.chunkIndex} >= 0`),
    check("extraction_section_outcomes_chunk_cnt_chk", sql`${table.chunkCount} >= 1`),
    check("extraction_section_outcomes_claim_cnt_chk", sql`${table.claimCount} >= 0`),
  ],
);

export type ExtractionSectionOutcomeRow = typeof extractionSectionOutcomes.$inferSelect;
export type NewExtractionSectionOutcomeRow = typeof extractionSectionOutcomes.$inferInsert;

/**
 * Auditable isolation table for AI claim candidates that failed evidence grounding or deterministic quality gates.
 * Kept strictly separate from `claims` so rejected candidates never enter human review or impact analysis.
 */
export const rejectedClaimCandidates = pgTable(
  "rejected_claim_candidates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    extractionRunId: uuid("extraction_run_id").notNull(),
    sectionId: uuid("section_id"),
    chunkIndex: integer("chunk_index").notNull().default(0),
    category: text("category"),
    claimStatement: text("claim_statement").notNull(),
    subject: text("subject"),
    predicate: text("predicate"),
    objectValue: text("object_value"),
    candidatePayload: jsonb("candidate_payload").$type<Record<string, unknown>>().notNull(),
    rejectionStage: text("rejection_stage").notNull(),
    rejectionReason: text("rejection_reason").notNull(),
    validationIssues: jsonb("validation_issues").$type<string[]>().notNull().default([]),
    evidenceVerificationResult: jsonb("evidence_verification_result")
      .$type<RejectedEvidenceCheckSnapshot[]>()
      .notNull()
      .default([]),
    aiMode: text("ai_mode").notNull(),
    modelName: text("model_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.documentId, table.extractionRunId],
      foreignColumns: [extractionRuns.documentId, extractionRuns.id],
      name: "rejected_claim_candidates_run_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.documentId, table.sectionId],
      foreignColumns: [documentSections.documentId, documentSections.id],
      name: "rejected_claim_candidates_section_fk",
    }).onDelete("set null"),
    index("rejected_claim_candidates_run_idx").on(table.extractionRunId, table.createdAt.asc()),
    index("rejected_claim_candidates_doc_idx").on(table.documentId, table.createdAt.desc()),
    check(
      "rejected_claim_candidates_stage_chk",
      sql`${table.rejectionStage} IN ('evidence_verification', 'quality_validation')`,
    ),
    check(
      "rejected_claim_candidates_ai_mode_chk",
      sql`${table.aiMode} IN ('mock', 'disabled', 'live')`,
    ),
    check("rejected_claim_candidates_chunk_idx_chk", sql`${table.chunkIndex} >= 0`),
  ],
);

export type RejectedClaimCandidateRow = typeof rejectedClaimCandidates.$inferSelect;
export type NewRejectedClaimCandidateRow = typeof rejectedClaimCandidates.$inferInsert;

/**
 * Normalized organizational, regulatory, process, team, role, policy, and domain entities.
 * Resolved canonically per organization scope via normalized names and aliases.
 */
export const knowledgeEntities = pgTable(
  "knowledge_entities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    entityType: text("entity_type").notNull(),
    canonicalName: text("canonical_name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    description: text("description"),
    sourceDocumentId: uuid("source_document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    confidence: real("confidence"),
    verificationStatus: text("verification_status").notNull().default("candidate"),
    validFrom: timestamp("valid_from", { withTimezone: true }),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    sourceReferences: jsonb("source_references").$type<string[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("knowledge_entities_org_type_norm_uq").on(
      table.organizationId,
      table.entityType,
      table.normalizedName,
    ),
    index("knowledge_entities_org_type_idx").on(table.organizationId, table.entityType),
    check(
      "knowledge_entities_type_chk",
      sql`${table.entityType} IN ('organization', 'department', 'team', 'person', 'role', 'policy', 'process', 'workflow', 'system_application', 'document', 'regulatory_authority', 'product_service', 'domain_entity')`,
    ),
    check(
      "knowledge_entities_verification_chk",
      sql`${table.verificationStatus} IN ('candidate', 'verified', 'rejected', 'superseded')`,
    ),
    check(
      "knowledge_entities_confidence_chk",
      sql`${table.confidence} IS NULL OR (${table.confidence} >= 0 AND ${table.confidence} <= 1)`,
    ),
  ],
);

export type KnowledgeEntityRow = typeof knowledgeEntities.$inferSelect;
export type NewKnowledgeEntityRow = typeof knowledgeEntities.$inferInsert;

/**
 * Known surface-form aliases pointing to canonical organizational entities for deterministic resolution.
 */
export const knowledgeEntityAliases = pgTable(
  "knowledge_entity_aliases",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    entityId: uuid("entity_id")
      .notNull()
      .references(() => knowledgeEntities.id, { onDelete: "cascade" }),
    alias: text("alias").notNull(),
    normalizedAlias: text("normalized_alias").notNull(),
    source: text("source").notNull().default("extracted"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("knowledge_entity_aliases_org_norm_entity_uq").on(
      table.organizationId,
      table.normalizedAlias,
      table.entityId,
    ),
    index("knowledge_entity_aliases_org_norm_idx").on(table.organizationId, table.normalizedAlias),
    check("knowledge_entity_aliases_source_chk", sql`${table.source} IN ('extracted', 'manual')`),
  ],
);

export type KnowledgeEntityAliasRow = typeof knowledgeEntityAliases.$inferSelect;
export type NewKnowledgeEntityAliasRow = typeof knowledgeEntityAliases.$inferInsert;

/**
 * Typed organizational, temporal, supersession, contradiction, and evidence provenance relationships.
 * AI-detected contradictions and consequential relationships remain `proposed` until human review.
 */
export const knowledgeRelationships = pgTable(
  "knowledge_relationships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    relationType: text("relation_type").notNull(),
    sourceEntityId: uuid("source_entity_id").references(() => knowledgeEntities.id, {
      onDelete: "cascade",
    }),
    targetEntityId: uuid("target_entity_id").references(() => knowledgeEntities.id, {
      onDelete: "cascade",
    }),
    sourceClaimId: uuid("source_claim_id").references(() => claims.id, { onDelete: "cascade" }),
    targetClaimId: uuid("target_claim_id").references(() => claims.id, { onDelete: "cascade" }),
    sourceDocumentId: uuid("source_document_id").references(() => documents.id, {
      onDelete: "cascade",
    }),
    targetDocumentId: uuid("target_document_id").references(() => documents.id, {
      onDelete: "cascade",
    }),
    evidenceId: uuid("evidence_id").references(() => claimEvidence.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("proposed"),
    confidence: real("confidence"),
    rationale: text("rationale"),
    documentId: uuid("document_id").references(() => documents.id, { onDelete: "cascade" }),
    documentVersionNumber: integer("document_version_number"),
    extractionRunId: uuid("extraction_run_id").references(() => extractionRuns.id, {
      onDelete: "set null",
    }),
    changeAnalysisId: uuid("change_analysis_id").references(() => changeAnalyses.id, {
      onDelete: "set null",
    }),
    sectionId: uuid("section_id").references(() => documentSections.id, { onDelete: "set null" }),
    pageNo: integer("page_no"),
    verbatimQuote: text("verbatim_quote"),
    charStart: integer("char_start"),
    charEnd: integer("char_end"),
    anchor: jsonb("anchor").$type<EvidenceAnchor | null>(),
    relationshipFingerprint: text("relationship_fingerprint").notNull(),
    validFrom: timestamp("valid_from", { withTimezone: true }),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    observedAt: timestamp("observed_at", { withTimezone: true }).defaultNow().notNull(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("knowledge_relationships_org_fp_uq").on(
      table.organizationId,
      table.relationshipFingerprint,
    ),
    index("knowledge_relationships_org_type_status_idx").on(
      table.organizationId,
      table.relationType,
      table.status,
    ),
    index("knowledge_relationships_src_claim_idx").on(table.sourceClaimId),
    index("knowledge_relationships_tgt_claim_idx").on(table.targetClaimId),
    index("knowledge_relationships_src_entity_idx").on(table.sourceEntityId),
    index("knowledge_relationships_tgt_entity_idx").on(table.targetEntityId),
    index("knowledge_relationships_doc_idx").on(table.documentId),
    check(
      "knowledge_relationships_type_chk",
      sql`${table.relationType} IN ('has_department', 'has_team', 'has_member', 'has_role', 'owns', 'contains_workflow', 'uses_system', 'describes_process', 'supports_claim', 'depends_on', 'governs', 'applies_to', 'owned_by', 'enforced_by', 'affects_process', 'affects_team', 'belongs_to_document', 'supersedes_document', 'supersedes_claim', 'contradicts_claim', 'supported_by_evidence')`,
    ),
    check(
      "knowledge_relationships_status_chk",
      sql`${table.status} IN ('proposed', 'confirmed', 'rejected', 'superseded')`,
    ),
    check(
      "knowledge_relationships_endpoints_chk",
      sql`(${table.sourceEntityId} IS NOT NULL OR ${table.sourceClaimId} IS NOT NULL OR ${table.sourceDocumentId} IS NOT NULL) AND (${table.targetEntityId} IS NOT NULL OR ${table.targetClaimId} IS NOT NULL OR ${table.targetDocumentId} IS NOT NULL OR ${table.evidenceId} IS NOT NULL)`,
    ),
    check(
      "knowledge_relationships_confidence_chk",
      sql`${table.confidence} IS NULL OR (${table.confidence} >= 0 AND ${table.confidence} <= 1)`,
    ),
    check(
      "knowledge_relationships_fp_chk",
      sql`${table.relationshipFingerprint} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export type KnowledgeRelationshipRow = typeof knowledgeRelationships.$inferSelect;
export type NewKnowledgeRelationshipRow = typeof knowledgeRelationships.$inferInsert;

/**
 * Phase 8: Candidate duplicate entity pairs awaiting human review (never silently merged).
 */
export const entityResolutionCandidates = pgTable(
  "entity_resolution_candidates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    canonicalEntityId: uuid("canonical_entity_id")
      .notNull()
      .references(() => knowledgeEntities.id, { onDelete: "cascade" }),
    duplicateEntityId: uuid("duplicate_entity_id")
      .notNull()
      .references(() => knowledgeEntities.id, { onDelete: "cascade" }),
    matchReason: text("match_reason").notNull(),
    confidence: real("confidence").notNull(),
    status: text("status").notNull().default("candidate"),
    reviewComment: text("review_comment"),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("entity_resolution_candidates_org_pair_uq").on(
      table.organizationId,
      table.canonicalEntityId,
      table.duplicateEntityId,
    ),
    index("entity_resolution_candidates_org_status_idx").on(table.organizationId, table.status),
    check(
      "entity_resolution_candidates_status_chk",
      sql`${table.status} IN ('candidate', 'approved', 'rejected')`,
    ),
    check(
      "entity_resolution_candidates_confidence_chk",
      sql`${table.confidence} >= 0 AND ${table.confidence} <= 1`,
    ),
    check(
      "entity_resolution_candidates_distinct_chk",
      sql`${table.canonicalEntityId} <> ${table.duplicateEntityId}`,
    ),
  ],
);

export type EntityResolutionCandidateRow = typeof entityResolutionCandidates.$inferSelect;
export type NewEntityResolutionCandidateRow = typeof entityResolutionCandidates.$inferInsert;

/**
 * Phase 8: Evidence-based organizational governance gap findings.
 */
export const governanceFindings = pgTable(
  "governance_findings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    findingType: text("finding_type").notNull(),
    entityId: uuid("entity_id").references(() => knowledgeEntities.id, { onDelete: "cascade" }),
    documentId: uuid("document_id").references(() => documents.id, { onDelete: "set null" }),
    relationshipId: uuid("relationship_id").references(() => knowledgeRelationships.id, {
      onDelete: "set null",
    }),
    explanation: text("explanation").notNull(),
    evidenceSnapshot: jsonb("evidence_snapshot")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    confidence: real("confidence").notNull(),
    severity: text("severity").notNull().default("medium"),
    suggestedRemediation: text("suggested_remediation").notNull(),
    reviewStatus: text("review_status").notNull().default("proposed"),
    reviewComment: text("review_comment"),
    findingFingerprint: text("finding_fingerprint").notNull(),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("governance_findings_org_fp_uq").on(table.organizationId, table.findingFingerprint),
    index("governance_findings_org_status_idx").on(table.organizationId, table.reviewStatus),
    index("governance_findings_org_type_idx").on(table.organizationId, table.findingType),
    check(
      "governance_findings_type_chk",
      sql`${table.findingType} IN ('policy_without_owner', 'process_without_owner', 'workflow_missing_documentation', 'unverified_relationship', 'conflicting_ownership', 'document_referencing_superseded_policy', 'process_depending_on_outdated_rule', 'system_undocumented_dependency')`,
    ),
    check(
      "governance_findings_status_chk",
      sql`${table.reviewStatus} IN ('proposed', 'acknowledged', 'resolved', 'dismissed')`,
    ),
    check(
      "governance_findings_severity_chk",
      sql`${table.severity} IN ('critical', 'high', 'medium', 'low')`,
    ),
    check(
      "governance_findings_confidence_chk",
      sql`${table.confidence} >= 0 AND ${table.confidence} <= 1`,
    ),
    check("governance_findings_fp_chk", sql`${table.findingFingerprint} ~ '^[0-9a-f]{64}$'`),
  ],
);

export type GovernanceFindingRow = typeof governanceFindings.$inferSelect;
export type NewGovernanceFindingRow = typeof governanceFindings.$inferInsert;

/**
 * Phase 8: Append-only audit events for organizational relationship human review & corrections.
 */
export const knowledgeRelationshipReviewEvents = pgTable(
  "knowledge_relationship_review_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => knowledgeRelationships.id, { onDelete: "cascade" }),
    action: text("action").notNull(),
    previousStatus: text("previous_status").notNull(),
    newStatus: text("new_status").notNull(),
    comment: text("comment"),
    reviewerIdentity: text("reviewer_identity").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("kg_rel_review_events_rel_idx").on(table.relationshipId, table.createdAt.desc()),
    index("kg_rel_review_events_org_idx").on(table.organizationId, table.createdAt.desc()),
    check(
      "kg_rel_review_events_action_chk",
      sql`${table.action} IN ('approve', 'reject', 'supersede', 'correct')`,
    ),
    check(
      "kg_rel_review_events_prev_status_chk",
      sql`${table.previousStatus} IN ('proposed', 'confirmed', 'rejected', 'superseded')`,
    ),
    check(
      "kg_rel_review_events_new_status_chk",
      sql`${table.newStatus} IN ('proposed', 'confirmed', 'rejected', 'superseded')`,
    ),
  ],
);

export type KnowledgeRelationshipReviewEventRow =
  typeof knowledgeRelationshipReviewEvents.$inferSelect;
export type NewKnowledgeRelationshipReviewEventRow =
  typeof knowledgeRelationshipReviewEvents.$inferInsert;

/**
 * Phase 8: Additive many-to-many join tracking which contradictions were detected in each analysis generation.
 */
export const changeAnalysisContradictions = pgTable(
  "change_analysis_contradictions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    analysisId: uuid("analysis_id")
      .notNull()
      .references(() => changeAnalyses.id, { onDelete: "cascade" }),
    relationshipId: uuid("relationship_id")
      .notNull()
      .references(() => knowledgeRelationships.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("change_analysis_contradictions_uq").on(
      table.organizationId,
      table.analysisId,
      table.relationshipId,
    ),
    index("change_analysis_contradictions_analysis_idx").on(table.analysisId),
  ],
);

export type ChangeAnalysisContradictionRow = typeof changeAnalysisContradictions.$inferSelect;
export type NewChangeAnalysisContradictionRow = typeof changeAnalysisContradictions.$inferInsert;

export * from "./integration-schema.js";
export * from "./remediation-schema.js";
export * from "./execution-schema.js";
