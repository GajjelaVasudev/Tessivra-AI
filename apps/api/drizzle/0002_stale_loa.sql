CREATE TABLE "document_sections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"parse_attempt_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"heading" text NOT NULL,
	"heading_level" integer DEFAULT 1 NOT NULL,
	"section_path" jsonb NOT NULL,
	"content" text NOT NULL,
	"content_hash" text NOT NULL,
	"page_no" integer,
	"anchor" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_sections_ordinal_chk" CHECK ("document_sections"."ordinal" >= 0),
	CONSTRAINT "document_sections_heading_level_chk" CHECK ("document_sections"."heading_level" BETWEEN 1 AND 6),
	CONSTRAINT "document_sections_page_no_chk" CHECK ("document_sections"."page_no" IS NULL OR "document_sections"."page_no" >= 1),
	CONSTRAINT "document_sections_content_hash_chk" CHECK ("document_sections"."content_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "parse_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"job_generation" integer NOT NULL,
	"attempt_number" integer DEFAULT 1 NOT NULL,
	"pg_boss_job_id" text,
	"execution_status" text DEFAULT 'queued' NOT NULL,
	"parser_version" text,
	"docling_status" text,
	"page_count" integer,
	"section_count" integer,
	"error_code" text,
	"error_message" text,
	"is_published" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "parse_attempts_execution_status_chk" CHECK ("parse_attempts"."execution_status" IN ('queued', 'processing', 'succeeded', 'failed', 'superseded')),
	CONSTRAINT "parse_attempts_job_generation_chk" CHECK ("parse_attempts"."job_generation" >= 1),
	CONSTRAINT "parse_attempts_attempt_number_chk" CHECK ("parse_attempts"."attempt_number" >= 1),
	CONSTRAINT "parse_attempts_page_count_chk" CHECK ("parse_attempts"."page_count" IS NULL OR "parse_attempts"."page_count" >= 0),
	CONSTRAINT "parse_attempts_section_count_chk" CHECK ("parse_attempts"."section_count" IS NULL OR "parse_attempts"."section_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "documents_status_chk";--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "parse_generation" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "active_parse_attempt_id" uuid;--> statement-breakpoint
ALTER TABLE "parse_attempts" ADD CONSTRAINT "parse_attempts_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "parse_attempts_doc_id_id_uq" ON "parse_attempts" USING btree ("document_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "parse_attempts_doc_gen_attempt_uq" ON "parse_attempts" USING btree ("document_id","job_generation","attempt_number");--> statement-breakpoint
CREATE UNIQUE INDEX "parse_attempts_active_doc_uq" ON "parse_attempts" USING btree ("document_id") WHERE "parse_attempts"."execution_status" IN ('queued', 'processing');--> statement-breakpoint
CREATE UNIQUE INDEX "parse_attempts_published_doc_uq" ON "parse_attempts" USING btree ("document_id") WHERE "parse_attempts"."is_published" = true;--> statement-breakpoint
CREATE INDEX "parse_attempts_document_id_idx" ON "parse_attempts" USING btree ("document_id","created_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "document_sections" ADD CONSTRAINT "document_sections_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_sections" ADD CONSTRAINT "document_sections_doc_attempt_fk" FOREIGN KEY ("document_id","parse_attempt_id") REFERENCES "public"."parse_attempts"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "document_sections_attempt_ordinal_uq" ON "document_sections" USING btree ("parse_attempt_id","ordinal");--> statement-breakpoint
CREATE INDEX "document_sections_document_id_idx" ON "document_sections" USING btree ("document_id","ordinal");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_active_parse_attempt_id_parse_attempts_id_fk" FOREIGN KEY ("active_parse_attempt_id") REFERENCES "public"."parse_attempts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_parse_generation_chk" CHECK ("documents"."parse_generation" >= 0);--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_status_chk" CHECK ("documents"."status" IN ('uploaded', 'queued', 'processing', 'parsed', 'failed', 'archived'));