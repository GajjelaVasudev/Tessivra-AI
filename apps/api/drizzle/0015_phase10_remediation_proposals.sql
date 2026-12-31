-- Phase 10: Proposal-First Executable Skills Engine (Additive, RLS-protected)
-- Three minimal tables: remediation_proposals, remediation_proposal_approvals, remediation_proposal_events
-- Audit/approval tables use ON DELETE RESTRICT on proposal_id so history cannot be silently wiped.

CREATE TABLE IF NOT EXISTS "remediation_proposals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" text NOT NULL,
  "finding_id" uuid NOT NULL REFERENCES "impact_findings"("id") ON DELETE RESTRICT,
  "skill_id" text NOT NULL,
  "skill_version" text NOT NULL,
  "target_document_id" uuid NOT NULL REFERENCES "documents"("id") ON DELETE RESTRICT,
  "target_parse_attempt_id" uuid,
  "target_document_version" integer NOT NULL,
  "target_section_id" uuid REFERENCES "document_sections"("id") ON DELETE SET NULL,
  "version" integer NOT NULL DEFAULT 1,
  "previous_proposal_id" uuid REFERENCES "remediation_proposals"("id") ON DELETE RESTRICT,
  "status" text NOT NULL DEFAULT 'queued',
  "original_text" text,
  "original_text_hash" text,
  "proposed_text" text,
  "rationale" text NOT NULL DEFAULT '',
  "recommended_review" text,
  "unresolved_issues" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "evidence_snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "evidence_claim_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "context_snapshot_hash" text NOT NULL,
  "content_hash" text,
  "prompt_version" text NOT NULL,
  "model_name" text NOT NULL,
  "ai_mode" text NOT NULL,
  "validation_status" text NOT NULL DEFAULT 'pending',
  "validation_issues" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "validation_results" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "requested_by" text NOT NULL,
  "requested_by_user_id" text NOT NULL,
  "error_code" text,
  "error_message" text,
  "manually_applied_at" timestamp with time zone,
  "manually_applied_by" text,
  "manually_applied_note" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "remediation_proposals_skill_chk" CHECK (
    "skill_id" IN ('update_document_section_value', 'flag_document_for_review')
  ),
  CONSTRAINT "remediation_proposals_status_chk" CHECK (
    "status" IN (
      'queued', 'generating', 'proposed', 'validation_failed',
      'approved', 'rejected', 'superseded', 'stale', 'failed', 'manually_applied'
    )
  ),
  CONSTRAINT "remediation_proposals_validation_status_chk" CHECK (
    "validation_status" IN ('pending', 'passed', 'flagged', 'failed')
  ),
  CONSTRAINT "remediation_proposals_ai_mode_chk" CHECK (
    "ai_mode" IN ('mock', 'disabled', 'live')
  ),
  CONSTRAINT "remediation_proposals_version_chk" CHECK ("version" >= 1),
  CONSTRAINT "remediation_proposals_target_ver_chk" CHECK ("target_document_version" >= 1),
  CONSTRAINT "remediation_proposals_ctx_hash_chk" CHECK ("context_snapshot_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "remediation_proposals_content_hash_chk" CHECK (
    "content_hash" IS NULL OR "content_hash" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "remediation_proposals_orig_hash_chk" CHECK (
    "original_text_hash" IS NULL OR "original_text_hash" ~ '^[0-9a-f]{64}$'
  )
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "remediation_proposals_org_finding_skill_ver_uq"
  ON "remediation_proposals" ("organization_id", "finding_id", "skill_id", "version");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "remediation_proposals_org_status_idx"
  ON "remediation_proposals" ("organization_id", "status", "created_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "remediation_proposals_finding_idx"
  ON "remediation_proposals" ("finding_id", "created_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "remediation_proposals_target_doc_idx"
  ON "remediation_proposals" ("target_document_id", "created_at" DESC);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "remediation_proposal_approvals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" text NOT NULL,
  "proposal_id" uuid NOT NULL REFERENCES "remediation_proposals"("id") ON DELETE RESTRICT,
  "approved_content_hash" text NOT NULL,
  "decision" text NOT NULL,
  "decision_note" text,
  "reviewer_identity" text NOT NULL,
  "reviewer_user_id" text NOT NULL,
  "self_approval_exception" boolean NOT NULL DEFAULT false,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "remediation_proposal_approvals_decision_chk" CHECK ("decision" IN ('approved', 'rejected')),
  CONSTRAINT "remediation_proposal_approvals_hash_chk" CHECK ("approved_content_hash" ~ '^[0-9a-f]{64}$')
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "remediation_proposal_approvals_uq"
  ON "remediation_proposal_approvals" ("organization_id", "proposal_id", "reviewer_user_id", "approved_content_hash", "decision");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "remediation_proposal_approvals_proposal_idx"
  ON "remediation_proposal_approvals" ("proposal_id", "created_at" DESC);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "remediation_proposal_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" text NOT NULL,
  "proposal_id" uuid NOT NULL REFERENCES "remediation_proposals"("id") ON DELETE RESTRICT,
  "event_type" text NOT NULL,
  "actor_identity" text NOT NULL,
  "actor_user_id" text,
  "previous_status" text,
  "new_status" text NOT NULL,
  "content_hash" text,
  "note" text,
  "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "remediation_proposal_events_type_chk" CHECK (
    "event_type" IN (
      'created', 'generation_started', 'generation_completed', 'generation_failed',
      'validated', 'validation_failed', 'approved', 'rejected',
      'superseded', 'marked_stale', 'manually_applied'
    )
  )
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "remediation_proposal_events_proposal_idx"
  ON "remediation_proposal_events" ("proposal_id", "created_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "remediation_proposal_events_org_idx"
  ON "remediation_proposal_events" ("organization_id", "created_at" DESC);--> statement-breakpoint

ALTER TABLE "ai_usage_records"
  ADD COLUMN IF NOT EXISTS "remediation_proposal_id" uuid REFERENCES "remediation_proposals"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "ai_usage_records" DROP CONSTRAINT IF EXISTS "ai_usage_records_parent_chk";--> statement-breakpoint
ALTER TABLE "ai_usage_records"
  ADD CONSTRAINT "ai_usage_records_parent_chk" CHECK (
    "extraction_run_id" IS NOT NULL OR "change_analysis_id" IS NOT NULL OR "remediation_proposal_id" IS NOT NULL
  );--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_usage_records_proposal_id_idx"
  ON "ai_usage_records" ("remediation_proposal_id", "created_at" DESC);--> statement-breakpoint

ALTER TABLE "remediation_proposals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "remediation_proposals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "remediation_proposals_tenant_isolation" ON "remediation_proposals";--> statement-breakpoint
CREATE POLICY "remediation_proposals_tenant_isolation" ON "remediation_proposals"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint

ALTER TABLE "remediation_proposal_approvals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "remediation_proposal_approvals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "remediation_proposal_approvals_tenant_isolation" ON "remediation_proposal_approvals";--> statement-breakpoint
CREATE POLICY "remediation_proposal_approvals_tenant_isolation" ON "remediation_proposal_approvals"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint

ALTER TABLE "remediation_proposal_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "remediation_proposal_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "remediation_proposal_events_tenant_isolation" ON "remediation_proposal_events";--> statement-breakpoint
CREATE POLICY "remediation_proposal_events_tenant_isolation" ON "remediation_proposal_events"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));
