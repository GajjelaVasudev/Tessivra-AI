CREATE TABLE "extraction_section_outcomes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"extraction_run_id" uuid NOT NULL,
	"section_id" uuid NOT NULL,
	"chunk_index" integer DEFAULT 0 NOT NULL,
	"chunk_count" integer DEFAULT 1 NOT NULL,
	"section_heading" text NOT NULL,
	"page_start" integer,
	"page_end" integer,
	"outcome" text NOT NULL,
	"ai_mode" text NOT NULL,
	"model_name" text NOT NULL,
	"claim_count" integer DEFAULT 0 NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"total_tokens" integer,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "extraction_section_outcomes_outcome_chk" CHECK ("extraction_section_outcomes"."outcome" IN ('extracted_claims', 'no_relevant_claims', 'failed', 'skipped_unsupported_language', 'incomplete_input')),
	CONSTRAINT "extraction_section_outcomes_ai_mode_chk" CHECK ("extraction_section_outcomes"."ai_mode" IN ('mock', 'disabled', 'live')),
	CONSTRAINT "extraction_section_outcomes_chunk_idx_chk" CHECK ("extraction_section_outcomes"."chunk_index" >= 0),
	CONSTRAINT "extraction_section_outcomes_chunk_cnt_chk" CHECK ("extraction_section_outcomes"."chunk_count" >= 1),
	CONSTRAINT "extraction_section_outcomes_claim_cnt_chk" CHECK ("extraction_section_outcomes"."claim_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "document_sections" ADD COLUMN "page_end" integer;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD COLUMN "total_sections_count" integer;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD COLUMN "evaluated_sections_count" integer;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD COLUMN "failed_sections_count" integer;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD COLUMN "skipped_sections_count" integer;--> statement-breakpoint
ALTER TABLE "parse_attempts" ADD COLUMN "parsed_pages_count" integer;--> statement-breakpoint
ALTER TABLE "parse_attempts" ADD COLUMN "failed_pages_count" integer;--> statement-breakpoint
ALTER TABLE "parse_attempts" ADD COLUMN "page_coverage" jsonb;--> statement-breakpoint
ALTER TABLE "extraction_section_outcomes" ADD CONSTRAINT "extraction_section_outcomes_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extraction_section_outcomes" ADD CONSTRAINT "extraction_section_outcomes_run_fk" FOREIGN KEY ("document_id","extraction_run_id") REFERENCES "public"."extraction_runs"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extraction_section_outcomes" ADD CONSTRAINT "extraction_section_outcomes_section_fk" FOREIGN KEY ("document_id","section_id") REFERENCES "public"."document_sections"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "extraction_section_outcomes_run_sec_chunk_uq" ON "extraction_section_outcomes" USING btree ("extraction_run_id","section_id","chunk_index");--> statement-breakpoint
CREATE INDEX "extraction_section_outcomes_run_idx" ON "extraction_section_outcomes" USING btree ("extraction_run_id","created_at");--> statement-breakpoint
CREATE INDEX "extraction_section_outcomes_doc_idx" ON "extraction_section_outcomes" USING btree ("document_id","extraction_run_id");--> statement-breakpoint
ALTER TABLE "document_sections" ADD CONSTRAINT "document_sections_page_end_chk" CHECK ("document_sections"."page_end" IS NULL OR "document_sections"."page_end" >= 1);--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "extraction_runs_total_sections_chk" CHECK ("extraction_runs"."total_sections_count" IS NULL OR "extraction_runs"."total_sections_count" >= 0);--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "extraction_runs_eval_sections_chk" CHECK ("extraction_runs"."evaluated_sections_count" IS NULL OR "extraction_runs"."evaluated_sections_count" >= 0);--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "extraction_runs_failed_sections_chk" CHECK ("extraction_runs"."failed_sections_count" IS NULL OR "extraction_runs"."failed_sections_count" >= 0);--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "extraction_runs_skipped_sections_chk" CHECK ("extraction_runs"."skipped_sections_count" IS NULL OR "extraction_runs"."skipped_sections_count" >= 0);--> statement-breakpoint
ALTER TABLE "parse_attempts" ADD CONSTRAINT "parse_attempts_parsed_pages_chk" CHECK ("parse_attempts"."parsed_pages_count" IS NULL OR "parse_attempts"."parsed_pages_count" >= 0);--> statement-breakpoint
ALTER TABLE "parse_attempts" ADD CONSTRAINT "parse_attempts_failed_pages_chk" CHECK ("parse_attempts"."failed_pages_count" IS NULL OR "parse_attempts"."failed_pages_count" >= 0);