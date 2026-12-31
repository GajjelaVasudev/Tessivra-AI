-- Phase 11: Governed Execution Engine (Approved Remediation -> GitHub Draft PR)
-- Additive, tenant-isolated, FORCE ROW LEVEL SECURITY, append-only audit events.
-- Never stores GitHub installation access tokens.

CREATE TABLE IF NOT EXISTS "remediation_executions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" text NOT NULL,
  "proposal_id" uuid NOT NULL REFERENCES "remediation_proposals"("id") ON DELETE RESTRICT,
  "approval_id" uuid NOT NULL REFERENCES "remediation_proposal_approvals"("id") ON DELETE RESTRICT,
  "initiated_by" text NOT NULL,
  "initiated_by_user_id" text NOT NULL,
  "execution_type" text NOT NULL DEFAULT 'create_github_pull_request',
  "execution_status" text NOT NULL DEFAULT 'requested',
  "idempotency_key" text NOT NULL,
  "snapshot_json" jsonb NOT NULL,
  "snapshot_hash" text NOT NULL,
  "approved_content_hash" text NOT NULL,
  "repository_owner" text NOT NULL,
  "repository_name" text NOT NULL,
  "github_installation_id" text NOT NULL,
  "target_branch" text NOT NULL,
  "target_file_path" text NOT NULL,
  "expected_base_sha" text,
  "expected_original_content_hash" text NOT NULL,
  "proposed_content_hash" text NOT NULL,
  "github_branch" text,
  "github_commit_sha" text,
  "github_pull_request_number" integer,
  "github_pull_request_url" text,
  "failure_code" text,
  "failure_message" text,
  "started_at" timestamp with time zone,
  "completed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "remediation_executions_type_chk" CHECK (
    "execution_type" IN ('create_github_pull_request')
  ),
  CONSTRAINT "remediation_executions_status_chk" CHECK (
    "execution_status" IN (
      'requested', 'validating', 'queued',
      'creating_branch', 'creating_commit', 'creating_pull_request',
      'completed', 'failed', 'needs_review', 'cancelled'
    )
  ),
  CONSTRAINT "remediation_executions_snapshot_hash_chk" CHECK ("snapshot_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "remediation_executions_approved_hash_chk" CHECK ("approved_content_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "remediation_executions_orig_hash_chk" CHECK ("expected_original_content_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "remediation_executions_prop_hash_chk" CHECK ("proposed_content_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "remediation_executions_install_id_chk" CHECK ("github_installation_id" ~ '^[0-9]+$')
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "remediation_executions_org_idemp_uq"
  ON "remediation_executions" ("organization_id", "idempotency_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "remediation_executions_org_status_idx"
  ON "remediation_executions" ("organization_id", "execution_status", "created_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "remediation_executions_proposal_idx"
  ON "remediation_executions" ("proposal_id", "created_at" DESC);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "remediation_execution_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" text NOT NULL,
  "execution_id" uuid NOT NULL REFERENCES "remediation_executions"("id") ON DELETE RESTRICT,
  "event_type" text NOT NULL,
  "actor_type" text NOT NULL,
  "actor_id" text NOT NULL,
  "event_payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "remediation_execution_events_actor_type_chk" CHECK (
    "actor_type" IN ('user', 'system', 'worker')
  )
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "remediation_execution_events_exec_idx"
  ON "remediation_execution_events" ("execution_id", "created_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "remediation_execution_events_org_idx"
  ON "remediation_execution_events" ("organization_id", "created_at" DESC);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "remediation_execution_artifacts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" text NOT NULL,
  "execution_id" uuid NOT NULL REFERENCES "remediation_executions"("id") ON DELETE RESTRICT,
  "artifact_type" text NOT NULL,
  "external_identifier" text NOT NULL,
  "artifact_url" text,
  "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "remediation_execution_artifacts_type_chk" CHECK (
    "artifact_type" IN ('branch', 'commit', 'pull_request')
  )
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "remediation_execution_artifacts_uq"
  ON "remediation_execution_artifacts" ("organization_id", "execution_id", "artifact_type", "external_identifier");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "remediation_execution_artifacts_exec_idx"
  ON "remediation_execution_artifacts" ("execution_id", "created_at" DESC);--> statement-breakpoint

ALTER TABLE "remediation_executions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "remediation_executions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "remediation_executions_tenant_isolation" ON "remediation_executions";--> statement-breakpoint
CREATE POLICY "remediation_executions_tenant_isolation" ON "remediation_executions"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint

ALTER TABLE "remediation_execution_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "remediation_execution_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "remediation_execution_events_tenant_isolation" ON "remediation_execution_events";--> statement-breakpoint
CREATE POLICY "remediation_execution_events_tenant_isolation" ON "remediation_execution_events"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint

ALTER TABLE "remediation_execution_artifacts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "remediation_execution_artifacts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "remediation_execution_artifacts_tenant_isolation" ON "remediation_execution_artifacts";--> statement-breakpoint
CREATE POLICY "remediation_execution_artifacts_tenant_isolation" ON "remediation_execution_artifacts"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint

-- Append-only enforcement reusing invoker-rights trigger function from migration 0016
DROP TRIGGER IF EXISTS "remediation_execution_events_append_only" ON "remediation_execution_events";--> statement-breakpoint
CREATE TRIGGER "remediation_execution_events_append_only"
  BEFORE UPDATE OR DELETE ON "remediation_execution_events"
  FOR EACH ROW EXECUTE FUNCTION prevent_remediation_audit_mutation();
