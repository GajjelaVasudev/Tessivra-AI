ALTER TABLE "claims" DROP CONSTRAINT "claims_category_chk";--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "applicability_scope" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "effective_date" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "deadline_or_duration" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "source_section" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "source_page" integer;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "amendment_details" jsonb;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "validation_status" text DEFAULT 'accepted' NOT NULL;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "validation_issues" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD COLUMN "document_category" text;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD COLUMN "classification_confidence" real;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD COLUMN "classification_reasoning" text;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD COLUMN "classification_evidence" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD COLUMN "claims_flagged_count" integer;--> statement-breakpoint
CREATE INDEX "claims_validation_status_idx" ON "claims" USING btree ("validation_status","is_active");--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_validation_status_chk" CHECK ("claims"."validation_status" IN ('accepted', 'flagged', 'rejected'));--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_source_page_chk" CHECK ("claims"."source_page" IS NULL OR "claims"."source_page" >= 1);--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_category_chk" CHECK ("claims"."category" IN ('requirement', 'prohibition', 'permission', 'definition', 'deadline', 'condition_exception', 'procedure', 'penalty_consequence', 'policy', 'amendment_change', 'informational_statement', 'business_rule', 'responsibility'));--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "extraction_runs_doc_category_chk" CHECK ("extraction_runs"."document_category" IS NULL OR "extraction_runs"."document_category" IN ('act_legislation', 'rules_regulations', 'amendment', 'guidelines', 'internal_policy', 'sop_procedure', 'faq', 'contract_agreement', 'training_material', 'report', 'other_unknown'));--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "extraction_runs_class_conf_chk" CHECK ("extraction_runs"."classification_confidence" IS NULL OR ("extraction_runs"."classification_confidence" >= 0 AND "extraction_runs"."classification_confidence" <= 1));