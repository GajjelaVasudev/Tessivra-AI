ALTER TABLE "change_analyses" ADD COLUMN "organization_id" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD COLUMN "organization_id" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD COLUMN "changed_claim_id" uuid;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD COLUMN "impact_category" text DEFAULT 'obligation_change' NOT NULL;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD COLUMN "relationship_type" text DEFAULT 'direct' NOT NULL;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD COLUMN "relationship_explanation" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD COLUMN "previous_rule_summary" text;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD COLUMN "revised_rule_summary" text;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD COLUMN "matched_entity_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD COLUMN "confidence_rationale" text;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD COLUMN "confidence_factors" jsonb;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD COLUMN "severity" text DEFAULT 'medium' NOT NULL;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD COLUMN "severity_rationale" text;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD COLUMN "finding_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD COLUMN "previous_finding_id" uuid;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "impact_review_decisions" ADD COLUMN "organization_id" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
ALTER TABLE "impact_review_decisions" ADD COLUMN "action" text DEFAULT 'approve' NOT NULL;--> statement-breakpoint
ALTER TABLE "impact_review_decisions" ADD COLUMN "finding_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "impact_review_decisions" ADD COLUMN "evidence_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "impact_review_decisions" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
UPDATE "impact_review_decisions" SET "action" = CASE WHEN "new_status" = 'rejected' THEN 'reject' ELSE 'approve' END;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD CONSTRAINT "impact_findings_changed_claim_id_claims_id_fk" FOREIGN KEY ("changed_claim_id") REFERENCES "public"."claims"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "change_analyses_org_idx" ON "change_analyses" USING btree ("organization_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "impact_findings_org_status_idx" ON "impact_findings" USING btree ("organization_id","review_status","severity");--> statement-breakpoint
CREATE INDEX "impact_findings_doc_idx" ON "impact_findings" USING btree ("affected_document_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "impact_review_decisions_finding_idemp_uq" ON "impact_review_decisions" USING btree ("finding_id","idempotency_key") WHERE "impact_review_decisions"."idempotency_key" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "impact_findings" ADD CONSTRAINT "impact_findings_category_chk" CHECK ("impact_findings"."impact_category" IN ('deadline_shift', 'obligation_change', 'prohibition_change', 'scope_change', 'definition_change', 'procedure_change', 'rule_removal', 'rule_addition', 'contradiction_risk'));--> statement-breakpoint
ALTER TABLE "impact_findings" ADD CONSTRAINT "impact_findings_rel_type_chk" CHECK ("impact_findings"."relationship_type" IN ('direct', 'indirect', 'uncertain'));--> statement-breakpoint
ALTER TABLE "impact_findings" ADD CONSTRAINT "impact_findings_severity_chk" CHECK ("impact_findings"."severity" IN ('critical', 'high', 'medium', 'low'));--> statement-breakpoint
ALTER TABLE "impact_findings" ADD CONSTRAINT "impact_findings_version_chk" CHECK ("impact_findings"."version" >= 1);--> statement-breakpoint
ALTER TABLE "impact_findings" ADD CONSTRAINT "impact_findings_finding_ver_chk" CHECK ("impact_findings"."finding_version" >= 1);--> statement-breakpoint
ALTER TABLE "impact_review_decisions" ADD CONSTRAINT "impact_review_action_chk" CHECK ("impact_review_decisions"."action" IN ('approve', 'reject'));--> statement-breakpoint
ALTER TABLE "impact_review_decisions" ADD CONSTRAINT "impact_review_finding_ver_chk" CHECK ("impact_review_decisions"."finding_version" >= 1);