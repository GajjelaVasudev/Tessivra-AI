CREATE TABLE "external_resource_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"external_resource_id" text NOT NULL,
	"external_resource_type" text NOT NULL,
	"logical_document_id" uuid,
	"document_id" uuid,
	"external_revision" text,
	"source_modified_at" timestamp with time zone,
	"last_ingested_at" timestamp with time zone,
	"sync_state" text DEFAULT 'active' NOT NULL,
	"acl_snapshot" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"metadata_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "external_resource_mappings_state_chk" CHECK ("external_resource_mappings"."sync_state" IN ('active', 'deleted', 'access_lost', 'excluded'))
);
--> statement-breakpoint
CREATE TABLE "integration_checkpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"scope_key" text NOT NULL,
	"checkpoint_type" text NOT NULL,
	"cursor_state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"channel_id" text,
	"resource_id" text,
	"webhook_token_hash" text,
	"channel_expires_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_checkpoints_type_chk" CHECK ("integration_checkpoints"."checkpoint_type" IN ('drive_changes_page_token', 'cursor', 'channel_watch', 'sync_watermark'))
);
--> statement-breakpoint
CREATE TABLE "integration_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"connector_type" text NOT NULL,
	"connection_name" text NOT NULL,
	"external_account_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"granted_scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"config_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_sync_at" timestamp with time zone,
	"last_sync_attempt_at" timestamp with time zone,
	"last_error_code" text,
	"last_error_message" text,
	"created_by_user_id" text,
	"disconnected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_connections_name_len_chk" CHECK (char_length("integration_connections"."connection_name") BETWEEN 1 AND 120),
	CONSTRAINT "integration_connections_status_chk" CHECK ("integration_connections"."status" IN ('pending', 'active', 'paused', 'error', 'suspended', 'revoked', 'disconnected'))
);
--> statement-breakpoint
CREATE TABLE "integration_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"auth_type" text NOT NULL,
	"encrypted_payload" text NOT NULL,
	"encryption_key_id" text NOT NULL,
	"encryption_version" integer DEFAULT 1 NOT NULL,
	"token_expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"rotated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_credentials_auth_type_chk" CHECK ("integration_credentials"."auth_type" IN ('oauth2', 'app_installation', 'service_account', 'api_token')),
	CONSTRAINT "integration_credentials_enc_ver_chk" CHECK ("integration_credentials"."encryption_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "integration_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"connector_type" text NOT NULL,
	"external_event_id" text NOT NULL,
	"external_resource_id" text,
	"event_type" text NOT NULL,
	"source_revision" text,
	"source_occurred_at" timestamp with time zone,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"verified_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"coalesce_key" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"next_retry_at" timestamp with time zone,
	"error_code" text,
	"error_message" text,
	"processed_at" timestamp with time zone,
	"retain_until" timestamp with time zone DEFAULT NOW() + INTERVAL '90 days' NOT NULL,
	CONSTRAINT "integration_events_type_chk" CHECK ("integration_events"."event_type" IN ('resource.created', 'resource.updated', 'resource.deleted', 'resource.moved', 'resource.permission_changed', 'source.connection_suspended', 'source.connection_revoked')),
	CONSTRAINT "integration_events_status_chk" CHECK ("integration_events"."status" IN ('queued', 'processing', 'succeeded', 'superseded', 'failed', 'dead_lettered')),
	CONSTRAINT "integration_events_retry_chk" CHECK ("integration_events"."retry_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "integration_sync_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"sync_mode" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"pg_boss_job_id" text,
	"trigger_event_id" uuid,
	"items_seen" integer DEFAULT 0 NOT NULL,
	"items_ingested" integer DEFAULT 0 NOT NULL,
	"items_skipped" integer DEFAULT 0 NOT NULL,
	"items_failed" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"error_message" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_sync_runs_mode_chk" CHECK ("integration_sync_runs"."sync_mode" IN ('validation', 'initial', 'incremental', 'event', 'resource', 'permissions', 'recovery')),
	CONSTRAINT "integration_sync_runs_status_chk" CHECK ("integration_sync_runs"."status" IN ('queued', 'running', 'succeeded', 'partial_failure', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "integration_connections_org_id_id_uq" ON "integration_connections" USING btree ("organization_id","id");--> statement-breakpoint
ALTER TABLE "external_resource_mappings" ADD CONSTRAINT "external_resource_mappings_logical_document_id_logical_documents_id_fk" FOREIGN KEY ("logical_document_id") REFERENCES "public"."logical_documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_resource_mappings" ADD CONSTRAINT "external_resource_mappings_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_resource_mappings" ADD CONSTRAINT "external_resource_mappings_org_conn_fk" FOREIGN KEY ("organization_id","connection_id") REFERENCES "public"."integration_connections"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_checkpoints" ADD CONSTRAINT "integration_checkpoints_org_conn_fk" FOREIGN KEY ("organization_id","connection_id") REFERENCES "public"."integration_connections"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credentials_org_conn_fk" FOREIGN KEY ("organization_id","connection_id") REFERENCES "public"."integration_connections"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_events" ADD CONSTRAINT "integration_events_org_conn_fk" FOREIGN KEY ("organization_id","connection_id") REFERENCES "public"."integration_connections"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_sync_runs" ADD CONSTRAINT "integration_sync_runs_org_conn_fk" FOREIGN KEY ("organization_id","connection_id") REFERENCES "public"."integration_connections"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "external_resource_mappings_conn_res_uq" ON "external_resource_mappings" USING btree ("connection_id","external_resource_id");--> statement-breakpoint
CREATE INDEX "external_resource_mappings_org_doc_idx" ON "external_resource_mappings" USING btree ("organization_id","document_id");--> statement-breakpoint
CREATE INDEX "external_resource_mappings_org_logical_idx" ON "external_resource_mappings" USING btree ("organization_id","logical_document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "integration_checkpoints_conn_scope_uq" ON "integration_checkpoints" USING btree ("connection_id","scope_key");--> statement-breakpoint
CREATE UNIQUE INDEX "integration_checkpoints_channel_id_uq" ON "integration_checkpoints" USING btree ("channel_id") WHERE "integration_checkpoints"."channel_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "integration_checkpoints_org_expires_idx" ON "integration_checkpoints" USING btree ("organization_id","channel_expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "integration_connections_active_ext_uq" ON "integration_connections" USING btree ("organization_id","connector_type","external_account_id") WHERE "integration_connections"."external_account_id" IS NOT NULL AND "integration_connections"."status" <> 'disconnected';--> statement-breakpoint
CREATE INDEX "integration_connections_org_status_idx" ON "integration_connections" USING btree ("organization_id","status","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "integration_credentials_active_conn_uq" ON "integration_credentials" USING btree ("connection_id") WHERE "integration_credentials"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "integration_credentials_org_conn_idx" ON "integration_credentials" USING btree ("organization_id","connection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "integration_events_conn_ext_id_uq" ON "integration_events" USING btree ("connection_id","external_event_id");--> statement-breakpoint
CREATE INDEX "integration_events_org_conn_status_idx" ON "integration_events" USING btree ("organization_id","connection_id","status","received_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "integration_events_retain_idx" ON "integration_events" USING btree ("retain_until");--> statement-breakpoint
CREATE UNIQUE INDEX "integration_sync_runs_active_sync_uq" ON "integration_sync_runs" USING btree ("connection_id") WHERE "integration_sync_runs"."status" IN ('queued', 'running') AND "integration_sync_runs"."sync_mode" IN ('initial', 'incremental');--> statement-breakpoint
CREATE INDEX "integration_sync_runs_org_conn_created_idx" ON "integration_sync_runs" USING btree ("organization_id","connection_id","created_at" DESC NULLS LAST);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  "integration_connections",
  "integration_credentials",
  "integration_sync_runs",
  "integration_checkpoints",
  "integration_events",
  "external_resource_mappings"
TO "tessivra_app";--> statement-breakpoint
ALTER TABLE "integration_connections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "integration_connections" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "integration_connections_tenant_isolation" ON "integration_connections"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
ALTER TABLE "integration_credentials" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "integration_credentials" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "integration_credentials_tenant_isolation" ON "integration_credentials"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
ALTER TABLE "integration_sync_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "integration_sync_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "integration_sync_runs_tenant_isolation" ON "integration_sync_runs"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
ALTER TABLE "integration_checkpoints" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "integration_checkpoints" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "integration_checkpoints_tenant_isolation" ON "integration_checkpoints"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
ALTER TABLE "integration_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "integration_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "integration_events_tenant_isolation" ON "integration_events"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
ALTER TABLE "external_resource_mappings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "external_resource_mappings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "external_resource_mappings_tenant_isolation" ON "external_resource_mappings"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));