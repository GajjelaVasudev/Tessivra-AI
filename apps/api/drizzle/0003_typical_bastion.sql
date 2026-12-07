CREATE TABLE "ai_usage_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"ai_mode" text NOT NULL,
	"model_name" text NOT NULL,
	"document_id" uuid NOT NULL,
	"extraction_run_id" uuid NOT NULL,
	"section_batch_index" integer DEFAULT 0 NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"total_tokens" integer,
	"estimated_input_tokens" integer,
	"estimated_output_tokens" integer,
	"usage_source" text NOT NULL,
	"estimated_cost_usd" numeric(12, 6),
	"cost_basis" text NOT NULL,
	"request_status" text NOT NULL,
	"error_category" text,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_usage_records_ai_mode_chk" CHECK ("ai_usage_records"."ai_mode" IN ('mock', 'disabled', 'live')),
	CONSTRAINT "ai_usage_records_usage_source_chk" CHECK ("ai_usage_records"."usage_source" IN ('provider_reported', 'estimated', 'unavailable')),
	CONSTRAINT "ai_usage_records_cost_basis_chk" CHECK ("ai_usage_records"."cost_basis" IN ('actual_tokens', 'estimated_tokens', 'not_available')),
	CONSTRAINT "ai_usage_records_request_status_chk" CHECK ("ai_usage_records"."request_status" IN ('succeeded', 'failed', 'blocked'))
);
--> statement-breakpoint
CREATE TABLE "claim_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"section_id" uuid NOT NULL,
	"verbatim_quote" text NOT NULL,
	"quote_hash" text NOT NULL,
	"match_type" text NOT NULL,
	"char_start" integer NOT NULL,
	"char_end" integer NOT NULL,
	"page_no" integer,
	"anchor" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "claim_evidence_match_type_chk" CHECK ("claim_evidence"."match_type" IN ('exact', 'whitespace_normalized')),
	CONSTRAINT "claim_evidence_char_range_chk" CHECK ("claim_evidence"."char_start" >= 0 AND "claim_evidence"."char_end" > "claim_evidence"."char_start"),
	CONSTRAINT "claim_evidence_page_no_chk" CHECK ("claim_evidence"."page_no" IS NULL OR "claim_evidence"."page_no" >= 1),
	CONSTRAINT "claim_evidence_quote_hash_chk" CHECK ("claim_evidence"."quote_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "claim_review_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"previous_status" text NOT NULL,
	"new_status" text NOT NULL,
	"decision_note" text,
	"reviewer_identity" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "claim_review_prev_status_chk" CHECK ("claim_review_decisions"."previous_status" IN ('proposed', 'approved', 'rejected')),
	CONSTRAINT "claim_review_new_status_chk" CHECK ("claim_review_decisions"."new_status" IN ('approved', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"parse_attempt_id" uuid NOT NULL,
	"extraction_run_id" uuid NOT NULL,
	"category" text NOT NULL,
	"claim_statement" text NOT NULL,
	"subject" text NOT NULL,
	"predicate" text NOT NULL,
	"object_value" text NOT NULL,
	"conditions" jsonb NOT NULL,
	"confidence" real,
	"claim_fingerprint" text NOT NULL,
	"review_status" text DEFAULT 'proposed' NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "claims_category_chk" CHECK ("claims"."category" IN ('policy', 'business_rule', 'procedure', 'responsibility', 'requirement', 'deadline', 'condition_exception')),
	CONSTRAINT "claims_review_status_chk" CHECK ("claims"."review_status" IN ('proposed', 'approved', 'rejected')),
	CONSTRAINT "claims_confidence_chk" CHECK ("claims"."confidence" IS NULL OR ("claims"."confidence" >= 0 AND "claims"."confidence" <= 1)),
	CONSTRAINT "claims_fingerprint_chk" CHECK ("claims"."claim_fingerprint" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "extraction_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"parse_attempt_id" uuid NOT NULL,
	"job_generation" integer NOT NULL,
	"attempt_number" integer DEFAULT 1 NOT NULL,
	"pg_boss_job_id" text,
	"execution_status" text DEFAULT 'queued' NOT NULL,
	"ai_mode" text NOT NULL,
	"model_name" text NOT NULL,
	"sections_signature" text NOT NULL,
	"claims_extracted_count" integer,
	"claims_rejected_count" integer,
	"error_code" text,
	"error_category" text,
	"error_message" text,
	"is_published" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "extraction_runs_execution_status_chk" CHECK ("extraction_runs"."execution_status" IN ('queued', 'processing', 'succeeded', 'failed', 'superseded')),
	CONSTRAINT "extraction_runs_ai_mode_chk" CHECK ("extraction_runs"."ai_mode" IN ('mock', 'disabled', 'live')),
	CONSTRAINT "extraction_runs_job_generation_chk" CHECK ("extraction_runs"."job_generation" >= 1),
	CONSTRAINT "extraction_runs_attempt_number_chk" CHECK ("extraction_runs"."attempt_number" >= 1),
	CONSTRAINT "extraction_runs_sections_sig_chk" CHECK ("extraction_runs"."sections_signature" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "extraction_generation" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "active_extraction_run_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "document_sections_doc_id_id_uq" ON "document_sections" USING btree ("document_id","id");--> statement-breakpoint
CREATE INDEX "ai_usage_records_doc_id_idx" ON "ai_usage_records" USING btree ("document_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ai_usage_records_run_id_idx" ON "ai_usage_records" USING btree ("extraction_run_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "claim_evidence_claim_section_quote_uq" ON "claim_evidence" USING btree ("claim_id","section_id","quote_hash");--> statement-breakpoint
CREATE INDEX "claim_evidence_claim_id_idx" ON "claim_evidence" USING btree ("claim_id");--> statement-breakpoint
CREATE INDEX "claim_evidence_section_id_idx" ON "claim_evidence" USING btree ("section_id");--> statement-breakpoint
CREATE INDEX "claim_review_decisions_claim_id_idx" ON "claim_review_decisions" USING btree ("claim_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "claims_doc_id_id_uq" ON "claims" USING btree ("document_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "claims_run_fingerprint_uq" ON "claims" USING btree ("extraction_run_id","claim_fingerprint");--> statement-breakpoint
CREATE INDEX "claims_document_id_idx" ON "claims" USING btree ("document_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "claims_review_status_idx" ON "claims" USING btree ("review_status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "claims_active_idx" ON "claims" USING btree ("is_active","review_status");--> statement-breakpoint
CREATE UNIQUE INDEX "extraction_runs_doc_id_id_uq" ON "extraction_runs" USING btree ("document_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "extraction_runs_doc_gen_attempt_uq" ON "extraction_runs" USING btree ("document_id","job_generation","attempt_number");--> statement-breakpoint
CREATE UNIQUE INDEX "extraction_runs_active_doc_uq" ON "extraction_runs" USING btree ("document_id") WHERE "extraction_runs"."execution_status" IN ('queued', 'processing');--> statement-breakpoint
CREATE UNIQUE INDEX "extraction_runs_published_doc_uq" ON "extraction_runs" USING btree ("document_id") WHERE "extraction_runs"."is_published" = true;--> statement-breakpoint
CREATE INDEX "extraction_runs_document_id_idx" ON "extraction_runs" USING btree ("document_id","created_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "extraction_runs_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "extraction_runs_doc_parse_attempt_fk" FOREIGN KEY ("document_id","parse_attempt_id") REFERENCES "public"."parse_attempts"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_doc_extraction_run_fk" FOREIGN KEY ("document_id","extraction_run_id") REFERENCES "public"."extraction_runs"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_evidence" ADD CONSTRAINT "claim_evidence_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_evidence" ADD CONSTRAINT "claim_evidence_doc_claim_fk" FOREIGN KEY ("document_id","claim_id") REFERENCES "public"."claims"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_evidence" ADD CONSTRAINT "claim_evidence_doc_section_fk" FOREIGN KEY ("document_id","section_id") REFERENCES "public"."document_sections"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_review_decisions" ADD CONSTRAINT "claim_review_decisions_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_review_decisions" ADD CONSTRAINT "claim_review_decisions_doc_claim_fk" FOREIGN KEY ("document_id","claim_id") REFERENCES "public"."claims"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage_records" ADD CONSTRAINT "ai_usage_records_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage_records" ADD CONSTRAINT "ai_usage_records_doc_run_fk" FOREIGN KEY ("document_id","extraction_run_id") REFERENCES "public"."extraction_runs"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_active_extraction_run_id_extraction_runs_id_fk" FOREIGN KEY ("active_extraction_run_id") REFERENCES "public"."extraction_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_extraction_generation_chk" CHECK ("documents"."extraction_generation" >= 0);