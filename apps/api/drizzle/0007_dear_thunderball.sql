CREATE TABLE "rejected_claim_candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"extraction_run_id" uuid NOT NULL,
	"section_id" uuid,
	"chunk_index" integer DEFAULT 0 NOT NULL,
	"category" text,
	"claim_statement" text NOT NULL,
	"subject" text,
	"predicate" text,
	"object_value" text,
	"candidate_payload" jsonb NOT NULL,
	"rejection_stage" text NOT NULL,
	"rejection_reason" text NOT NULL,
	"validation_issues" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence_verification_result" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ai_mode" text NOT NULL,
	"model_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rejected_claim_candidates_stage_chk" CHECK ("rejected_claim_candidates"."rejection_stage" IN ('evidence_verification', 'quality_validation')),
	CONSTRAINT "rejected_claim_candidates_ai_mode_chk" CHECK ("rejected_claim_candidates"."ai_mode" IN ('mock', 'disabled', 'live')),
	CONSTRAINT "rejected_claim_candidates_chunk_idx_chk" CHECK ("rejected_claim_candidates"."chunk_index" >= 0)
);
--> statement-breakpoint
ALTER TABLE "rejected_claim_candidates" ADD CONSTRAINT "rejected_claim_candidates_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejected_claim_candidates" ADD CONSTRAINT "rejected_claim_candidates_run_fk" FOREIGN KEY ("document_id","extraction_run_id") REFERENCES "public"."extraction_runs"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejected_claim_candidates" ADD CONSTRAINT "rejected_claim_candidates_section_fk" FOREIGN KEY ("document_id","section_id") REFERENCES "public"."document_sections"("document_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rejected_claim_candidates_run_idx" ON "rejected_claim_candidates" USING btree ("extraction_run_id","created_at");--> statement-breakpoint
CREATE INDEX "rejected_claim_candidates_doc_idx" ON "rejected_claim_candidates" USING btree ("document_id","created_at" DESC NULLS LAST);