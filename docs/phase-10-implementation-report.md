# Phase 10 — Proposal-First Executable Skills Engine Implementation Report

**Branch:** `feature/foundation`  
**Base HEAD:** `b913fc8920ae3eb3625a1dd7e51873bbfcf0ecb9` (no commits or pushes performed)  
**Design Reference:** `docs/phase-10-architecture-readiness.md`

## 1. Summary

Phase 10 implements a **proposal-first Skills Engine** with **zero external write execution**. Tessivra converts evidence-backed impact findings into immutable, versioned, SHA-256 hash-bound remediation proposals reviewed and approved by authorized humans.

## 2. Database Migration (`0015_phase10_remediation_proposals.sql`)

Three minimal RLS-enforced tables (`ENABLE` + `FORCE ROW LEVEL SECURITY` scoped to `NULLIF(current_setting('app.org_id', true), '')`), with `ON DELETE RESTRICT` on approval/event proposal FKs so audit history cannot be silently wiped:
- `remediation_proposals` (versioned immutable proposal content, SHA-256 `context_snapshot_hash`, `content_hash`, `original_text_hash`, validation results/issues, prompt/model metadata, manual-application fields).
- `remediation_proposal_approvals` (hash-bound human decisions, `self_approval_exception` audit flag).
- `remediation_proposal_events` (append-only lifecycle audit log).
- Additive nullable `remediation_proposal_id` FK on `ai_usage_records` (reusing existing cost/token telemetry).

## 3. Declarative Skill Registry (`apps/api/src/remediation/skill-registry.ts`)

Strictly **two built-in code-defined skills** with Zod input/output schemas and eligibility guards:
1. `update_document_section_value` (v1.0.0) — `confirmed_outdated` findings only; outputs verbatim `originalText`, `proposedText`, `rationale`, `evidenceClaimIds`, `unresolvedIssues`.
2. `flag_document_for_review` (v1.0.0) — `potentially_affected` findings only; outputs `rationale`, `recommendedReview`, `evidenceClaimIds`, `unresolvedIssues`; **never** emits authoritative replacement text.

## 4. Hashing, Validation, Generation & Worker

- **Canonical SHA-256 hashing** (`apps/api/src/remediation/hash.ts`): `canonicalJsonStringify`, `hashOriginalText`, `hashContextSnapshot`, `hashProposalContent`.
- **6-Validator pipeline** (`apps/api/src/remediation/proposal-validator.ts`): `scope`, `evidence`, `staleness`, `target_anchor`, `value_consistency`, `minimality`.
- **Generator** (`apps/api/src/remediation/proposal-generator.ts`): Deterministic mock + live Gemini structured output reusing `sanitizeUntrustedPromptContent()`, `computeRetryBackoffMs()`, `computeEstimatedCostUsd()`, and `REMEDIATION_PROMPT_VERSION`.
- **pg-boss Queue & Worker** (`apps/api/src/jobs/remediation-queue.ts`, `remediation-worker.ts`): `remediation.generate-proposal` with deterministic `singletonKey`, bounded retries, tenant-scoped execution, idempotent claim, and post-generation staleness re-check.

## 5. RBAC, API & Frontend

- **RBAC** (`apps/api/src/auth/permissions.ts`): Added `skill: ["run"]` and `proposal: ["read", "approve", "reject"]` (`owner`/`admin`/`reviewer` all; `member` run+read; `viewer` read). Self-approval (`reviewerUserId === requestedByUserId`) is **forbidden by default** (`403 SELF_APPROVAL_FORBIDDEN`).
- **API** (`apps/api/src/routes/remediation.ts`, mounted at `/api/remediation`, documented in `apps/api/src/openapi/spec.ts`):
  - `GET /skills`, `POST /proposals`, `GET /proposals`, `GET /proposals/:id`, `POST /proposals/:id/approve`, `POST /proposals/:id/reject`, `POST /proposals/:id/mark-applied`.
- **Frontend** (`apps/web/src/lib/remediation-api.ts`, `apps/web/src/components/RemediationProposalsPanel.tsx`, mounted in `apps/web/src/pages/PolicyChangesPage.tsx`):
  - `Propose Remediation` action on `confirmed_outdated` / `potentially_affected` findings.
  - Side-by-side Original vs Proposed text, rationale, validation checklist, hash-bound Approve / Reject / Mark Manually Applied buttons, and append-only audit timeline.

## 6. Phase 10.1 Reliability & Security Hardening

Resolved all findings from the independent Phase 10 review:
1. **Stale transaction commit fix (HIGH):** `decideProposal` commits `status = 'stale'` and `marked_stale` event first via tagged outcome `{ kind: "stale" }`, then throws `409 PROPOSAL_STALE` outside the transaction.
2. **Enqueue-after-commit (MEDIUM):** Split `createQueuedProposal` (inside tenant transaction) from `enqueueProposal` (called **after** commit); enqueue failures mark the proposal `failed` (`ENQUEUE_FAILED`).
3. **Gemini retry classification & failed usage telemetry (MEDIUM):** Reused `classifyGeminiFailure()` from `gemini-extractor.ts`; retries only retryable errors, wraps permanent errors in `RemediationGenerationError`, and persists `requestStatus: "failed"` rows to `ai_usage_records` without fabricating tokens or costs.
4. **Strict state transitions & rejection hash check (MEDIUM/LOW):** Blocked rejecting `approved`, `manually_applied`, or already-`rejected` proposals; added optional `expectedContentHash` validation on reject; guarded `failProposalGeneration` with `status IN ('queued', 'generating')`.
5. **Frontend RBAC gating (MEDIUM):** Passed actual `sessionData.permissions` into `PolicyChangesPage` → `RemediationProposalsPanel` (gating `skill.run`, `proposal.approve`, `proposal.reject`, `proposal.apply` with safe `false` defaults).
6. **Append-only DB triggers (`0016_phase10_append_only_triggers.sql`, LOW):** Added invoker-rights `BEFORE UPDATE OR DELETE` trigger (`prevent_remediation_audit_mutation()`, no `SECURITY DEFINER`) blocking direct mutation of `remediation_proposal_events` and `remediation_proposal_approvals`.

## 7. Out of Scope (Unchanged)

- Google Drive and GitHub connectors remain strictly read-only. No external PRs, document edits, tool execution, or agent frameworks were introduced.
