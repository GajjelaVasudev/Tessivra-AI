-- Phase 8: Advanced Organizational Intelligence & Dependency Mapping (Additive, RLS-protected)

ALTER TABLE "knowledge_entities"
  ADD COLUMN IF NOT EXISTS "confidence" real,
  ADD COLUMN IF NOT EXISTS "verification_status" text NOT NULL DEFAULT 'candidate',
  ADD COLUMN IF NOT EXISTS "valid_from" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "valid_until" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "source_references" jsonb NOT NULL DEFAULT '[]'::jsonb;--> statement-breakpoint

ALTER TABLE "knowledge_entities" DROP CONSTRAINT IF EXISTS "knowledge_entities_type_chk";--> statement-breakpoint
ALTER TABLE "knowledge_entities"
  ADD CONSTRAINT "knowledge_entities_type_chk" CHECK (
    "entity_type" IN (
      'organization', 'department', 'team', 'person', 'role', 'policy',
      'process', 'workflow', 'system_application', 'document',
      'regulatory_authority', 'product_service', 'domain_entity'
    )
  );--> statement-breakpoint

ALTER TABLE "knowledge_entities" DROP CONSTRAINT IF EXISTS "knowledge_entities_verification_chk";--> statement-breakpoint
ALTER TABLE "knowledge_entities"
  ADD CONSTRAINT "knowledge_entities_verification_chk" CHECK (
    "verification_status" IN ('candidate', 'verified', 'rejected', 'superseded')
  );--> statement-breakpoint

ALTER TABLE "knowledge_entities" DROP CONSTRAINT IF EXISTS "knowledge_entities_confidence_chk";--> statement-breakpoint
ALTER TABLE "knowledge_entities"
  ADD CONSTRAINT "knowledge_entities_confidence_chk" CHECK (
    "confidence" IS NULL OR ("confidence" >= 0 AND "confidence" <= 1)
  );--> statement-breakpoint

ALTER TABLE "knowledge_relationships" DROP CONSTRAINT IF EXISTS "knowledge_relationships_type_chk";--> statement-breakpoint
ALTER TABLE "knowledge_relationships"
  ADD CONSTRAINT "knowledge_relationships_type_chk" CHECK (
    "relation_type" IN (
      'has_department', 'has_team', 'has_member', 'has_role', 'owns',
      'contains_workflow', 'uses_system', 'describes_process', 'supports_claim', 'depends_on',
      'governs', 'applies_to', 'owned_by', 'enforced_by', 'affects_process', 'affects_team',
      'belongs_to_document', 'supersedes_document', 'supersedes_claim',
      'contradicts_claim', 'supported_by_evidence'
    )
  );--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "entity_resolution_candidates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" text NOT NULL,
  "canonical_entity_id" uuid NOT NULL REFERENCES "knowledge_entities"("id") ON DELETE CASCADE,
  "duplicate_entity_id" uuid NOT NULL REFERENCES "knowledge_entities"("id") ON DELETE CASCADE,
  "match_reason" text NOT NULL,
  "confidence" real NOT NULL,
  "status" text NOT NULL DEFAULT 'candidate',
  "review_comment" text,
  "reviewed_by" text,
  "reviewed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "entity_resolution_candidates_status_chk" CHECK ("status" IN ('candidate', 'approved', 'rejected')),
  CONSTRAINT "entity_resolution_candidates_confidence_chk" CHECK ("confidence" >= 0 AND "confidence" <= 1),
  CONSTRAINT "entity_resolution_candidates_distinct_chk" CHECK ("canonical_entity_id" <> "duplicate_entity_id")
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "entity_resolution_candidates_org_pair_uq"
  ON "entity_resolution_candidates" ("organization_id", "canonical_entity_id", "duplicate_entity_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "entity_resolution_candidates_org_status_idx"
  ON "entity_resolution_candidates" ("organization_id", "status");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "governance_findings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" text NOT NULL,
  "finding_type" text NOT NULL,
  "entity_id" uuid REFERENCES "knowledge_entities"("id") ON DELETE CASCADE,
  "document_id" uuid REFERENCES "documents"("id") ON DELETE SET NULL,
  "relationship_id" uuid REFERENCES "knowledge_relationships"("id") ON DELETE SET NULL,
  "explanation" text NOT NULL,
  "evidence_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "confidence" real NOT NULL,
  "severity" text DEFAULT 'medium' NOT NULL,
  "suggested_remediation" text NOT NULL,
  "review_status" text DEFAULT 'proposed' NOT NULL,
  "review_comment" text,
  "finding_fingerprint" text NOT NULL,
  "reviewed_by" text,
  "reviewed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "governance_findings_type_chk" CHECK (
    "finding_type" IN (
      'policy_without_owner', 'process_without_owner', 'workflow_missing_documentation',
      'unverified_relationship', 'conflicting_ownership', 'document_referencing_superseded_policy',
      'process_depending_on_outdated_rule', 'system_undocumented_dependency'
    )
  ),
  CONSTRAINT "governance_findings_status_chk" CHECK ("review_status" IN ('proposed', 'acknowledged', 'resolved', 'dismissed')),
  CONSTRAINT "governance_findings_severity_chk" CHECK ("severity" IN ('critical', 'high', 'medium', 'low')),
  CONSTRAINT "governance_findings_confidence_chk" CHECK ("confidence" >= 0 AND "confidence" <= 1),
  CONSTRAINT "governance_findings_fp_chk" CHECK ("finding_fingerprint" ~ '^[0-9a-f]{64}$')
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "governance_findings_org_fp_uq"
  ON "governance_findings" ("organization_id", "finding_fingerprint");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "governance_findings_org_status_idx"
  ON "governance_findings" ("organization_id", "review_status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "governance_findings_org_type_idx"
  ON "governance_findings" ("organization_id", "finding_type");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "knowledge_relationship_review_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" text NOT NULL,
  "relationship_id" uuid NOT NULL REFERENCES "knowledge_relationships"("id") ON DELETE CASCADE,
  "action" text NOT NULL,
  "previous_status" text NOT NULL,
  "new_status" text NOT NULL,
  "comment" text,
  "reviewer_identity" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "kg_rel_review_events_action_chk" CHECK ("action" IN ('approve', 'reject', 'supersede', 'correct')),
  CONSTRAINT "kg_rel_review_events_prev_status_chk" CHECK ("previous_status" IN ('proposed', 'confirmed', 'rejected', 'superseded')),
  CONSTRAINT "kg_rel_review_events_new_status_chk" CHECK ("new_status" IN ('proposed', 'confirmed', 'rejected', 'superseded'))
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "kg_rel_review_events_rel_idx"
  ON "knowledge_relationship_review_events" ("relationship_id", "created_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kg_rel_review_events_org_idx"
  ON "knowledge_relationship_review_events" ("organization_id", "created_at" DESC);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "change_analysis_contradictions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" text NOT NULL,
  "analysis_id" uuid NOT NULL REFERENCES "change_analyses"("id") ON DELETE CASCADE,
  "relationship_id" uuid NOT NULL REFERENCES "knowledge_relationships"("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "change_analysis_contradictions_uq"
  ON "change_analysis_contradictions" ("organization_id", "analysis_id", "relationship_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "change_analysis_contradictions_analysis_idx"
  ON "change_analysis_contradictions" ("analysis_id");--> statement-breakpoint

ALTER TABLE "entity_resolution_candidates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "entity_resolution_candidates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "entity_resolution_candidates_tenant_isolation" ON "entity_resolution_candidates";--> statement-breakpoint
CREATE POLICY "entity_resolution_candidates_tenant_isolation" ON "entity_resolution_candidates"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint

ALTER TABLE "governance_findings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "governance_findings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "governance_findings_tenant_isolation" ON "governance_findings";--> statement-breakpoint
CREATE POLICY "governance_findings_tenant_isolation" ON "governance_findings"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint

ALTER TABLE "knowledge_relationship_review_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "knowledge_relationship_review_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "kg_rel_review_events_tenant_isolation" ON "knowledge_relationship_review_events";--> statement-breakpoint
CREATE POLICY "kg_rel_review_events_tenant_isolation" ON "knowledge_relationship_review_events"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint

ALTER TABLE "change_analysis_contradictions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "change_analysis_contradictions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "change_analysis_contradictions_tenant_isolation" ON "change_analysis_contradictions";--> statement-breakpoint
CREATE POLICY "change_analysis_contradictions_tenant_isolation" ON "change_analysis_contradictions"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));
