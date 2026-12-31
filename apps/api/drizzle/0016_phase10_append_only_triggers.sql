-- Phase 10.1: Enforce append-only immutability on remediation audit & approval tables.
-- Uses ordinary invoker-rights trigger function (no SECURITY DEFINER).
-- Privileged maintenance/test cleanup must explicitly DROP TRIGGER or disable in a maintenance window.

CREATE OR REPLACE FUNCTION prevent_remediation_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only; % operations are forbidden', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS "remediation_proposal_events_append_only" ON "remediation_proposal_events";--> statement-breakpoint
CREATE TRIGGER "remediation_proposal_events_append_only"
  BEFORE UPDATE OR DELETE ON "remediation_proposal_events"
  FOR EACH ROW EXECUTE FUNCTION prevent_remediation_audit_mutation();--> statement-breakpoint

DROP TRIGGER IF EXISTS "remediation_proposal_approvals_append_only" ON "remediation_proposal_approvals";--> statement-breakpoint
CREATE TRIGGER "remediation_proposal_approvals_append_only"
  BEFORE UPDATE OR DELETE ON "remediation_proposal_approvals"
  FOR EACH ROW EXECUTE FUNCTION prevent_remediation_audit_mutation();
