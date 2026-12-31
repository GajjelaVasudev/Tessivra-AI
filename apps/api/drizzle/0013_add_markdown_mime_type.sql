ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_mime_type_chk";--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_mime_type_chk" CHECK ("documents"."mime_type" IN ('application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/msword', 'text/plain', 'text/csv', 'text/markdown'));
