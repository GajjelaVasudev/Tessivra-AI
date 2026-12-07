CREATE TABLE "knowledge_entities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text DEFAULT 'default' NOT NULL,
	"entity_type" text NOT NULL,
	"canonical_name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"description" text,
	"source_document_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_entities_type_chk" CHECK ("knowledge_entities"."entity_type" IN ('organization', 'team', 'role', 'process', 'policy', 'document', 'regulatory_authority', 'product_service', 'domain_entity'))
);
--> statement-breakpoint
CREATE TABLE "knowledge_entity_aliases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text DEFAULT 'default' NOT NULL,
	"entity_id" uuid NOT NULL,
	"alias" text NOT NULL,
	"normalized_alias" text NOT NULL,
	"source" text DEFAULT 'extracted' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_entity_aliases_source_chk" CHECK ("knowledge_entity_aliases"."source" IN ('extracted', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "knowledge_relationships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text DEFAULT 'default' NOT NULL,
	"relation_type" text NOT NULL,
	"source_entity_id" uuid,
	"target_entity_id" uuid,
	"source_claim_id" uuid,
	"target_claim_id" uuid,
	"source_document_id" uuid,
	"target_document_id" uuid,
	"evidence_id" uuid,
	"status" text DEFAULT 'proposed' NOT NULL,
	"confidence" real,
	"rationale" text,
	"document_id" uuid,
	"document_version_number" integer,
	"extraction_run_id" uuid,
	"change_analysis_id" uuid,
	"section_id" uuid,
	"page_no" integer,
	"verbatim_quote" text,
	"char_start" integer,
	"char_end" integer,
	"anchor" jsonb,
	"relationship_fingerprint" text NOT NULL,
	"valid_from" timestamp with time zone,
	"valid_until" timestamp with time zone,
	"observed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"superseded_at" timestamp with time zone,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_relationships_type_chk" CHECK ("knowledge_relationships"."relation_type" IN ('governs', 'applies_to', 'owned_by', 'enforced_by', 'affects_process', 'affects_team', 'belongs_to_document', 'supersedes_document', 'supersedes_claim', 'contradicts_claim', 'supported_by_evidence')),
	CONSTRAINT "knowledge_relationships_status_chk" CHECK ("knowledge_relationships"."status" IN ('proposed', 'confirmed', 'rejected', 'superseded')),
	CONSTRAINT "knowledge_relationships_endpoints_chk" CHECK (("knowledge_relationships"."source_entity_id" IS NOT NULL OR "knowledge_relationships"."source_claim_id" IS NOT NULL OR "knowledge_relationships"."source_document_id" IS NOT NULL) AND ("knowledge_relationships"."target_entity_id" IS NOT NULL OR "knowledge_relationships"."target_claim_id" IS NOT NULL OR "knowledge_relationships"."target_document_id" IS NOT NULL OR "knowledge_relationships"."evidence_id" IS NOT NULL)),
	CONSTRAINT "knowledge_relationships_confidence_chk" CHECK ("knowledge_relationships"."confidence" IS NULL OR ("knowledge_relationships"."confidence" >= 0 AND "knowledge_relationships"."confidence" <= 1)),
	CONSTRAINT "knowledge_relationships_fp_chk" CHECK ("knowledge_relationships"."relationship_fingerprint" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "change_analyses" ADD COLUMN "unchanged_count" integer;--> statement-breakpoint
ALTER TABLE "change_analyses" ADD COLUMN "contradictions_count" integer;--> statement-breakpoint
ALTER TABLE "change_analyses" ADD COLUMN "supersessions_count" integer;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "organization_id" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "valid_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "valid_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "observed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "superseded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "superseded_by_claim_id" uuid;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "temporal_status" text DEFAULT 'current' NOT NULL;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "embedding_content_hash" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "embedding_model" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "embedding" halfvec(1536);--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "search_tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce("claims"."subject", '') || ' ' || coalesce("claims"."predicate", '') || ' ' || coalesce("claims"."object_value", '') || ' ' || coalesce("claims"."claim_statement", '') || ' ' || coalesce("claims"."source_section", ''))) STORED;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "organization_id" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge_entities" ADD CONSTRAINT "knowledge_entities_source_document_id_documents_id_fk" FOREIGN KEY ("source_document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_entity_aliases" ADD CONSTRAINT "knowledge_entity_aliases_entity_id_knowledge_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."knowledge_entities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_relationships" ADD CONSTRAINT "knowledge_relationships_source_entity_id_knowledge_entities_id_fk" FOREIGN KEY ("source_entity_id") REFERENCES "public"."knowledge_entities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_relationships" ADD CONSTRAINT "knowledge_relationships_target_entity_id_knowledge_entities_id_fk" FOREIGN KEY ("target_entity_id") REFERENCES "public"."knowledge_entities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_relationships" ADD CONSTRAINT "knowledge_relationships_source_claim_id_claims_id_fk" FOREIGN KEY ("source_claim_id") REFERENCES "public"."claims"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_relationships" ADD CONSTRAINT "knowledge_relationships_target_claim_id_claims_id_fk" FOREIGN KEY ("target_claim_id") REFERENCES "public"."claims"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_relationships" ADD CONSTRAINT "knowledge_relationships_source_document_id_documents_id_fk" FOREIGN KEY ("source_document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_relationships" ADD CONSTRAINT "knowledge_relationships_target_document_id_documents_id_fk" FOREIGN KEY ("target_document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_relationships" ADD CONSTRAINT "knowledge_relationships_evidence_id_claim_evidence_id_fk" FOREIGN KEY ("evidence_id") REFERENCES "public"."claim_evidence"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_relationships" ADD CONSTRAINT "knowledge_relationships_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_relationships" ADD CONSTRAINT "knowledge_relationships_extraction_run_id_extraction_runs_id_fk" FOREIGN KEY ("extraction_run_id") REFERENCES "public"."extraction_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_relationships" ADD CONSTRAINT "knowledge_relationships_change_analysis_id_change_analyses_id_fk" FOREIGN KEY ("change_analysis_id") REFERENCES "public"."change_analyses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_relationships" ADD CONSTRAINT "knowledge_relationships_section_id_document_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."document_sections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_entities_org_type_norm_uq" ON "knowledge_entities" USING btree ("organization_id","entity_type","normalized_name");--> statement-breakpoint
CREATE INDEX "knowledge_entities_org_type_idx" ON "knowledge_entities" USING btree ("organization_id","entity_type");--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_entity_aliases_org_norm_entity_uq" ON "knowledge_entity_aliases" USING btree ("organization_id","normalized_alias","entity_id");--> statement-breakpoint
CREATE INDEX "knowledge_entity_aliases_org_norm_idx" ON "knowledge_entity_aliases" USING btree ("organization_id","normalized_alias");--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_relationships_org_fp_uq" ON "knowledge_relationships" USING btree ("organization_id","relationship_fingerprint");--> statement-breakpoint
CREATE INDEX "knowledge_relationships_org_type_status_idx" ON "knowledge_relationships" USING btree ("organization_id","relation_type","status");--> statement-breakpoint
CREATE INDEX "knowledge_relationships_src_claim_idx" ON "knowledge_relationships" USING btree ("source_claim_id");--> statement-breakpoint
CREATE INDEX "knowledge_relationships_tgt_claim_idx" ON "knowledge_relationships" USING btree ("target_claim_id");--> statement-breakpoint
CREATE INDEX "knowledge_relationships_src_entity_idx" ON "knowledge_relationships" USING btree ("source_entity_id");--> statement-breakpoint
CREATE INDEX "knowledge_relationships_tgt_entity_idx" ON "knowledge_relationships" USING btree ("target_entity_id");--> statement-breakpoint
CREATE INDEX "knowledge_relationships_doc_idx" ON "knowledge_relationships" USING btree ("document_id");--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_superseded_by_claim_id_claims_id_fk" FOREIGN KEY ("superseded_by_claim_id") REFERENCES "public"."claims"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "claims_org_temporal_idx" ON "claims" USING btree ("organization_id","temporal_status","is_active");--> statement-breakpoint
CREATE INDEX "claims_superseded_by_idx" ON "claims" USING btree ("superseded_by_claim_id");--> statement-breakpoint
CREATE INDEX "claims_search_tsv_gin_idx" ON "claims" USING gin ("search_tsv");--> statement-breakpoint
CREATE INDEX "claims_embedding_hnsw_idx" ON "claims" USING hnsw ("embedding" halfvec_cosine_ops);--> statement-breakpoint
CREATE INDEX "documents_org_id_idx" ON "documents" USING btree ("organization_id","created_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_temporal_status_chk" CHECK ("claims"."temporal_status" IN ('current', 'historical', 'superseded', 'future', 'unverified'));