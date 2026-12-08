CREATE TABLE "integration_oauth_states" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"connector_type" text NOT NULL,
	"connection_id" uuid,
	"state_hash" text NOT NULL,
	"encrypted_pkce_verifier" text NOT NULL,
	"oauth_scope_profile" text DEFAULT 'drive.file' NOT NULL,
	"requested_scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"connection_name" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_oauth_states_scope_chk" CHECK ("integration_oauth_states"."oauth_scope_profile" IN ('drive.file', 'drive.readonly'))
);
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "documents_mime_type_chk";--> statement-breakpoint
ALTER TABLE "integration_oauth_states" ADD CONSTRAINT "integration_oauth_states_org_conn_fk" FOREIGN KEY ("organization_id","connection_id") REFERENCES "public"."integration_connections"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "integration_oauth_states_hash_uq" ON "integration_oauth_states" USING btree ("state_hash");--> statement-breakpoint
CREATE INDEX "integration_oauth_states_org_expires_idx" ON "integration_oauth_states" USING btree ("organization_id","expires_at");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_mime_type_chk" CHECK ("documents"."mime_type" IN ('application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/msword', 'text/plain', 'text/csv'));--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "integration_oauth_states" TO "tessivra_app";--> statement-breakpoint
ALTER TABLE "integration_oauth_states" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "integration_oauth_states" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "integration_oauth_states_tenant_isolation" ON "integration_oauth_states"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));