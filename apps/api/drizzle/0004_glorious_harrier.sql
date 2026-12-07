CREATE TABLE "change_analyses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"logical_document_id" uuid,
	"previous_document_id" uuid NOT NULL,
	"new_document_id" uuid NOT NULL,
	"previous_extraction_run_id" uuid NOT NULL,
	"new_extraction_run_id" uuid NOT NULL,
	"analysis_generation" integer DEFAULT 1 NOT NULL,
	"pg_boss_job_id" text,
	"execution_status" text DEFAULT 'queued' NOT NULL,
	"ai_mode" text NOT NULL,
	"model_name" text NOT NULL,
	"comparison_signature" text NOT NULL,
	"changes_detected_count" integer,
	"findings_count" integer,
	"error_code" text,
	"error_category" text,
	"error_message" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "change_analyses_distinct_docs_chk" CHECK ("change_analyses"."previous_document_id" <> "change_analyses"."new_document_id"),
	CONSTRAINT "change_analyses_gen_chk" CHECK ("change_analyses"."analysis_generation" >= 1),
	CONSTRAINT "change_analyses_status_chk" CHECK ("change_analyses"."execution_status" IN ('queued', 'processing', 'succeeded', 'failed', 'superseded')),
	CONSTRAINT "change_analyses_ai_mode_chk" CHECK ("change_analyses"."ai_mode" IN ('mock', 'disabled', 'live')),
	CONSTRAINT "change_analyses_sig_chk" CHECK ("change_analyses"."comparison_signature" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "claim_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"analysis_id" uuid NOT NULL,
	"previous_document_id" uuid NOT NULL,
	"new_document_id" uuid NOT NULL,
	"previous_claim_id" uuid,
	"new_claim_id" uuid,
	"change_type" text NOT NULL,
	"significance" text NOT NULL,
	"affected_concept" text NOT NULL,
	"change_field" text,
	"previous_value" text,
	"new_value" text,
	"direction" text,
	"explanation" text NOT NULL,
	"previous_evidence" jsonb NOT NULL,
	"new_evidence" jsonb NOT NULL,
	"change_fingerprint" text NOT NULL,
	"confidence" real,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "claim_changes_type_chk" CHECK ("claim_changes"."change_type" IN ('modified', 'added', 'removed', 'ambiguous')),
	CONSTRAINT "claim_changes_significance_chk" CHECK ("claim_changes"."significance" IN ('high', 'medium', 'low')),
	CONSTRAINT "claim_changes_confidence_chk" CHECK ("claim_changes"."confidence" IS NULL OR ("claim_changes"."confidence" >= 0 AND "claim_changes"."confidence" <= 1)),
	CONSTRAINT "claim_changes_fingerprint_chk" CHECK ("claim_changes"."change_fingerprint" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "impact_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"analysis_id" uuid NOT NULL,
	"claim_change_id" uuid NOT NULL,
	"affected_document_id" uuid NOT NULL,
	"affected_claim_id" uuid NOT NULL,
	"impact_classification" text NOT NULL,
	"affected_teams" jsonb NOT NULL,
	"affected_processes" jsonb NOT NULL,
	"reason" text NOT NULL,
	"recommended_action" text NOT NULL,
	"previous_policy_evidence" jsonb NOT NULL,
	"updated_policy_evidence" jsonb NOT NULL,
	"affected_document_evidence" jsonb NOT NULL,
	"confidence" real,
	"finding_fingerprint" text NOT NULL,
	"review_status" text DEFAULT 'proposed' NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "impact_findings_classification_chk" CHECK ("impact_findings"."impact_classification" IN ('confirmed_outdated', 'potentially_affected', 'related_unaffected')),
	CONSTRAINT "impact_findings_review_status_chk" CHECK ("impact_findings"."review_status" IN ('proposed', 'approved', 'rejected')),
	CONSTRAINT "impact_findings_confidence_chk" CHECK ("impact_findings"."confidence" IS NULL OR ("impact_findings"."confidence" >= 0 AND "impact_findings"."confidence" <= 1)),
	CONSTRAINT "impact_findings_fingerprint_chk" CHECK ("impact_findings"."finding_fingerprint" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "impact_review_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"analysis_id" uuid NOT NULL,
	"finding_id" uuid NOT NULL,
	"previous_status" text NOT NULL,
	"new_status" text NOT NULL,
	"decision_note" text,
	"reviewer_identity" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "impact_review_prev_status_chk" CHECK ("impact_review_decisions"."previous_status" IN ('proposed', 'approved', 'rejected')),
	CONSTRAINT "impact_review_new_status_chk" CHECK ("impact_review_decisions"."new_status" IN ('approved', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "logical_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"current_document_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "logical_documents_title_len_chk" CHECK (char_length("logical_documents"."title") BETWEEN 1 AND 255)
);
--> statement-breakpoint
ALTER TABLE "ai_usage_records" ALTER COLUMN "extraction_run_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_usage_records" ADD COLUMN "change_analysis_id" uuid;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "logical_document_id" uuid;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "version_number" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "previous_version_id" uuid;--> statement-breakpoint
ALTER TABLE "change_analyses" ADD CONSTRAINT "change_analyses_logical_document_id_logical_documents_id_fk" FOREIGN KEY ("logical_document_id") REFERENCES "public"."logical_documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_analyses" ADD CONSTRAINT "change_analyses_previous_document_id_documents_id_fk" FOREIGN KEY ("previous_document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_analyses" ADD CONSTRAINT "change_analyses_new_document_id_documents_id_fk" FOREIGN KEY ("new_document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_analyses" ADD CONSTRAINT "change_analyses_prev_run_fk" FOREIGN KEY ("previous_document_id","previous_extraction_run_id") REFERENCES "public"."extraction_runs"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_analyses" ADD CONSTRAINT "change_analyses_new_run_fk" FOREIGN KEY ("new_document_id","new_extraction_run_id") REFERENCES "public"."extraction_runs"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_changes" ADD CONSTRAINT "claim_changes_analysis_id_change_analyses_id_fk" FOREIGN KEY ("analysis_id") REFERENCES "public"."change_analyses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_changes" ADD CONSTRAINT "claim_changes_previous_document_id_documents_id_fk" FOREIGN KEY ("previous_document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_changes" ADD CONSTRAINT "claim_changes_new_document_id_documents_id_fk" FOREIGN KEY ("new_document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_changes" ADD CONSTRAINT "claim_changes_prev_claim_fk" FOREIGN KEY ("previous_document_id","previous_claim_id") REFERENCES "public"."claims"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_changes" ADD CONSTRAINT "claim_changes_new_claim_fk" FOREIGN KEY ("new_document_id","new_claim_id") REFERENCES "public"."claims"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD CONSTRAINT "impact_findings_analysis_id_change_analyses_id_fk" FOREIGN KEY ("analysis_id") REFERENCES "public"."change_analyses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD CONSTRAINT "impact_findings_claim_change_id_claim_changes_id_fk" FOREIGN KEY ("claim_change_id") REFERENCES "public"."claim_changes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD CONSTRAINT "impact_findings_affected_document_id_documents_id_fk" FOREIGN KEY ("affected_document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD CONSTRAINT "impact_findings_affected_claim_fk" FOREIGN KEY ("affected_document_id","affected_claim_id") REFERENCES "public"."claims"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "impact_review_decisions" ADD CONSTRAINT "impact_review_decisions_analysis_id_change_analyses_id_fk" FOREIGN KEY ("analysis_id") REFERENCES "public"."change_analyses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "impact_review_decisions" ADD CONSTRAINT "impact_review_decisions_finding_id_impact_findings_id_fk" FOREIGN KEY ("finding_id") REFERENCES "public"."impact_findings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "change_analyses_pair_gen_uq" ON "change_analyses" USING btree ("previous_document_id","new_document_id","analysis_generation");--> statement-breakpoint
CREATE UNIQUE INDEX "change_analyses_active_pair_uq" ON "change_analyses" USING btree ("previous_document_id","new_document_id") WHERE "change_analyses"."execution_status" IN ('queued', 'processing');--> statement-breakpoint
CREATE INDEX "change_analyses_pair_idx" ON "change_analyses" USING btree ("previous_document_id","new_document_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "claim_changes_analysis_fingerprint_uq" ON "claim_changes" USING btree ("analysis_id","change_fingerprint");--> statement-breakpoint
CREATE INDEX "claim_changes_analysis_idx" ON "claim_changes" USING btree ("analysis_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "impact_findings_analysis_fingerprint_uq" ON "impact_findings" USING btree ("analysis_id","finding_fingerprint");--> statement-breakpoint
CREATE INDEX "impact_findings_analysis_idx" ON "impact_findings" USING btree ("analysis_id","created_at");--> statement-breakpoint
CREATE INDEX "impact_findings_review_status_idx" ON "impact_findings" USING btree ("review_status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "impact_review_decisions_finding_idx" ON "impact_review_decisions" USING btree ("finding_id","created_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "ai_usage_records" ADD CONSTRAINT "ai_usage_records_change_analysis_fk" FOREIGN KEY ("change_analysis_id") REFERENCES "public"."change_analyses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_logical_document_id_logical_documents_id_fk" FOREIGN KEY ("logical_document_id") REFERENCES "public"."logical_documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_previous_version_id_documents_id_fk" FOREIGN KEY ("previous_version_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_usage_records_analysis_id_idx" ON "ai_usage_records" USING btree ("change_analysis_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "documents_logical_version_uq" ON "documents" USING btree ("logical_document_id","version_number") WHERE "documents"."logical_document_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "documents_logical_doc_idx" ON "documents" USING btree ("logical_document_id","version_number");--> statement-breakpoint
ALTER TABLE "ai_usage_records" ADD CONSTRAINT "ai_usage_records_parent_chk" CHECK ("ai_usage_records"."extraction_run_id" IS NOT NULL OR "ai_usage_records"."change_analysis_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_version_number_chk" CHECK ("documents"."version_number" >= 1);