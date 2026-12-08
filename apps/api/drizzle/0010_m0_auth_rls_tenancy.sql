CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invitation" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"email" text NOT NULL,
	"role" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"inviter_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"metadata" text,
	CONSTRAINT "organization_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	"active_organization_id" text,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "documents_content_hash_uq";--> statement-breakpoint
ALTER TABLE "change_analyses" ALTER COLUMN "organization_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "claims" ALTER COLUMN "organization_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "documents" ALTER COLUMN "organization_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "impact_findings" ALTER COLUMN "organization_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "impact_review_decisions" ALTER COLUMN "organization_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "knowledge_entities" ALTER COLUMN "organization_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "knowledge_entity_aliases" ALTER COLUMN "organization_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "knowledge_relationships" ALTER COLUMN "organization_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "logical_documents" ADD COLUMN "organization_id" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
UPDATE "logical_documents" ld
SET "organization_id" = d."organization_id"
FROM "documents" d
WHERE d."logical_document_id" = ld."id";--> statement-breakpoint
ALTER TABLE "logical_documents" ALTER COLUMN "organization_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_inviter_id_user_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_user_id_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "invitation_org_email_idx" ON "invitation" USING btree ("organization_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "member_org_user_uq" ON "member" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX "member_user_id_idx" ON "member" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "session_user_id_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");--> statement-breakpoint
CREATE UNIQUE INDEX "documents_org_content_hash_uq" ON "documents" USING btree ("organization_id","content_hash");--> statement-breakpoint
CREATE INDEX "logical_documents_org_updated_idx" ON "logical_documents" USING btree ("organization_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tessivra_app') THEN
    CREATE ROLE "tessivra_app" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  ELSE
    ALTER ROLE "tessivra_app" NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT tessivra_app TO %I', current_user);
END
$$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO "tessivra_app";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "tessivra_app";--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "tessivra_app";--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "tessivra_app";--> statement-breakpoint
ALTER TABLE "logical_documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "logical_documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "logical_documents_tenant_isolation" ON "logical_documents"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "documents_tenant_isolation" ON "documents"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
ALTER TABLE "claims" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "claims" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "claims_tenant_isolation" ON "claims"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
ALTER TABLE "change_analyses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "change_analyses" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "change_analyses_tenant_isolation" ON "change_analyses"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
ALTER TABLE "impact_findings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "impact_findings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "impact_findings_tenant_isolation" ON "impact_findings"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
ALTER TABLE "impact_review_decisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "impact_review_decisions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "impact_review_decisions_tenant_isolation" ON "impact_review_decisions"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
ALTER TABLE "knowledge_entities" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "knowledge_entities" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "knowledge_entities_tenant_isolation" ON "knowledge_entities"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
ALTER TABLE "knowledge_entity_aliases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "knowledge_entity_aliases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "knowledge_entity_aliases_tenant_isolation" ON "knowledge_entity_aliases"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
ALTER TABLE "knowledge_relationships" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "knowledge_relationships" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "knowledge_relationships_tenant_isolation" ON "knowledge_relationships"
  USING ("organization_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
ALTER TABLE "parse_attempts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "parse_attempts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "parse_attempts_tenant_isolation" ON "parse_attempts"
  USING (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "parse_attempts"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "parse_attempts"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')));--> statement-breakpoint
ALTER TABLE "document_sections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_sections" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "document_sections_tenant_isolation" ON "document_sections"
  USING (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "document_sections"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "document_sections"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')));--> statement-breakpoint
ALTER TABLE "extraction_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "extraction_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "extraction_runs_tenant_isolation" ON "extraction_runs"
  USING (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "extraction_runs"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "extraction_runs"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')));--> statement-breakpoint
ALTER TABLE "claim_evidence" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "claim_evidence" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "claim_evidence_tenant_isolation" ON "claim_evidence"
  USING (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "claim_evidence"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "claim_evidence"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')));--> statement-breakpoint
ALTER TABLE "claim_review_decisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "claim_review_decisions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "claim_review_decisions_tenant_isolation" ON "claim_review_decisions"
  USING (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "claim_review_decisions"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "claim_review_decisions"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')));--> statement-breakpoint
ALTER TABLE "ai_usage_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_usage_records" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "ai_usage_records_tenant_isolation" ON "ai_usage_records"
  USING (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "ai_usage_records"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "ai_usage_records"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')));--> statement-breakpoint
ALTER TABLE "extraction_section_outcomes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "extraction_section_outcomes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "extraction_section_outcomes_tenant_isolation" ON "extraction_section_outcomes"
  USING (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "extraction_section_outcomes"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "extraction_section_outcomes"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')));--> statement-breakpoint
ALTER TABLE "rejected_claim_candidates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rejected_claim_candidates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "rejected_claim_candidates_tenant_isolation" ON "rejected_claim_candidates"
  USING (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "rejected_claim_candidates"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM "documents" d WHERE d."id" = "rejected_claim_candidates"."document_id" AND d."organization_id" = NULLIF(current_setting('app.org_id', true), '')));--> statement-breakpoint
ALTER TABLE "claim_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "claim_changes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "claim_changes_tenant_isolation" ON "claim_changes"
  USING (EXISTS (SELECT 1 FROM "change_analyses" ca WHERE ca."id" = "claim_changes"."analysis_id" AND ca."organization_id" = NULLIF(current_setting('app.org_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM "change_analyses" ca WHERE ca."id" = "claim_changes"."analysis_id" AND ca."organization_id" = NULLIF(current_setting('app.org_id', true), '')));