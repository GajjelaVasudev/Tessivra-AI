# Tessivra AI — Phase 10 Architecture Readiness Inspection

**Date:** 2026-12-19  
**Mode:** Read-only architecture inspection (no source edits, no migrations, no external calls)  
**Product Direction:** Option C — Proposal-First Skills Engine with Future Governed Execution (Phase 11)  
**Branch:** `feature/foundation` | **HEAD:** `b913fc8920ae3eb3625a1dd7e51873bbfcf0ecb9`

---

## A. Executive Summary

- **Overall Phase 10 Readiness: HIGH (Ready to plan & implement cleanly inside the existing modular monolith).**
- **No external infrastructure required.** PostgreSQL + Drizzle + RLS, Better Auth RBAC, pg-boss, Gemini structured output + Zod + untrusted-content sanitization, `ai_usage_records` telemetry, append-only review decision tables, and Phase 9 evaluation modules are all already in place and directly reusable.
- **Recommended architecture:** Proposal-First Skills Engine scoped strictly to **two declarative skills**:
  1. `update_document_section_value` (input: `confirmed_outdated` finding → output: evidence-backed proposed text replacement).
  2. `flag_document_for_review` (input: `potentially_affected` finding → output: explanation, evidence, and human review recommendation; never generates an authoritative replacement).
- **Three architectural boundaries preserved:**
  1. Proposals are immutable, versioned, evidence-bound artifacts.
  2. Approval is cryptographically bound to a specific SHA-256 `content_hash`.
  3. Future Phase 11 execution may consume **only** an approved proposal whose `content_hash` still matches.
- **Critical blockers identified (all manageable, none architectural dead-ends):**
  1. RBAC permissions `skill.run`, `proposal.read`, `proposal.approve`, `proposal.reject` do **not** exist yet in `apps/api/src/auth/permissions.ts`.
  2. Self-approval prevention (`approverUserId !== requesterUserId`) is **not** currently enforced in existing review workflows — must be added explicitly for proposal approvals (or documented as configurable for single-user orgs).
  3. Cross-version section anchor matching: `document_sections` are version-scoped (`parseAttemptId` + `contentHash` + `ordinal`). Proposals must pin `(targetDocumentId, targetParseAttemptId, targetSectionId, originalTextHash)` so edits/reparses detect staleness deterministically.

---

## B. Repository Findings (Verified Facts)

- **Workspace:** Monorepo (`apps/api`, `apps/web`), npm workspaces, Node `>=22.0.0`, Vitest `3.2.7`, Playwright `1.65.2`.
- **Database migrations:** 15 SQL files (`0000_enable_pgvector.sql` through `0014_phase8_org_intelligence.sql`).
- **Existing key modules inspected:**
  - RBAC: `apps/api/src/auth/permissions.ts` (`tessivraStatements`: `document`, `claim`, `change`, `knowledge`, `integration`; roles: `owner`, `admin`, `reviewer`, `member`, `viewer`).
  - Jobs: `apps/api/src/jobs/change-queue.ts` (`ANALYZE_QUEUE_NAME = "analyze.policy-change"`, `PgBossChangeAnalysisQueue`, deterministic `singletonKey`, `retryLimit: 2`, `retryBackoff: true`, `expireInSeconds: 300`), plus `change-worker.ts`, `extract-queue.ts`, `extract-worker.ts`, `parse-queue.ts`, `parse-worker.ts`, `integration-queue.ts`, `integration-worker.ts`.
  - Schema & audit: `apps/api/src/db/schema.ts` (`documents`, `documentSections`, `claims`, `claimEvidence`, `changeAnalyses`, `claimChanges`, `impactFindings`, `impactReviewDecisions`, `aiUsageRecords`, `knowledgeEntities`, `knowledgeRelationships`, `knowledgeRelationshipReviewEvents`).
  - AI & Prompt safety: `apps/api/src/ai/gemini-extractor.ts` (`EXTRACTION_PROMPT_VERSION = "2026-12-19.v2"`, `sanitizeUntrustedPromptContent()`, `computeRetryBackoffMs()`, Zod schemas, typed `AiExtractionError`) and `apps/api/src/ai/gemini-pricing.ts` (`computeEstimatedCostUsd()`).
  - Evaluation: `apps/api/src/eval/metrics.ts`, `datasets.ts` (`EVAL_DATASET_VERSION = "2026-12-19.v1"`), `runner.ts` (`EVALUATOR_VERSION = "2026-12-19.v1"`), `apps/api/src/__tests__/phase9-ai-quality.test.ts`.
  - Connectors: `apps/api/src/integrations/registry.ts` (`ConnectorRegistry`), `apps/api/src/integrations/types.ts` (`CONNECTOR_CAPABILITIES` — strictly read/sync/export/watch; **zero** write capabilities).
  - Frontend: `apps/web/src/pages/` (`ClaimsReviewPage.tsx`, `DocumentsPage.tsx`, `IntegrationsPage.tsx`, `OrgIntelligencePage.tsx`, `PolicyChangesPage.tsx`), `apps/web/src/components/GitHubIntegrationPanel.tsx`, and `apps/web/src/components/ui/` (`badge.tsx`, `button.tsx`, `card.tsx`).

---

## C. Reuse Matrix

| Component | Existing Implementation | Phase 10 Action |
|---|---|---|
| Knowledge context | `impactFindings`, `claimChanges`, `claims`, `claimEvidence`, `knowledgeEntities`, `knowledgeRelationships`, `dependency-engine.ts` | **Reuse** directly to assemble deterministic proposal context |
| Evidence validation | `apps/api/src/extraction/evidence-validator.ts`, `claim-quality-validator.ts` | **Reuse** & extend with exact target-section `originalText` / SHA-256 verification |
| Gemini generation | `apps/api/src/ai/gemini-extractor.ts` (`sanitizeUntrustedPromptContent`, `computeRetryBackoffMs`, `AiExtractionError`), `gemini-pricing.ts` | **Reuse** for structured proposal generation + `ai_usage_records` telemetry |
| Background jobs | `apps/api/src/jobs/change-queue.ts` (`PgBossChangeAnalysisQueue` pattern) | **Extend** with new `remediation.generate-proposal` queue & worker |
| Approval and audit | `impactReviewDecisions` & `knowledgeRelationshipReviewEvents` append-only pattern | **Reuse pattern** in new `remediation_proposal_events` table |
| Authorization and RLS | `apps/api/src/auth/permissions.ts`, `requirePermission()`, `runWithTenantTransaction()`, `FORCE ROW LEVEL SECURITY` (`app.org_id`) | **Extend** `tessivraStatements` with `skill` and `proposal` resources |
| Evaluation | `apps/api/src/eval/metrics.ts`, `datasets.ts`, `runner.ts` | **Extend** with proposal accuracy, anchor match, staleness & hash-integrity suites |
| Connectors | `ConnectorRegistry`, `CONNECTOR_CAPABILITIES` (read-only) | **Leave unchanged** in Phase 10; defer write capability (GitHub PR) to Phase 11 |
| Frontend review | `PolicyChangesPage.tsx`, `Card`, `Badge`, `Button` | **Extend** `PolicyChangesPage.tsx` with "Propose Remediation" action + dedicated Proposal panel/drawer |

---

## D. Proposed Data Model (Minimal, 3 New Tables — Migration `0015`)

Rather than 5 separate tables, keep Phase 10 to **3 tenant-scoped, RLS-forced tables** + a **code-defined declarative skill registry** (versioned in TypeScript/Zod since Phase 10 has only 2 built-in skills and forbids customer-authored code):

1. **`remediation_proposals`** (immutable versioned proposal record; new edits create a new row with incremented `version` and `previous_proposal_id`):
   - `id` (uuid PK), `organization_id` (text NOT NULL)
   - `finding_id` (uuid FK → `impact_findings.id` ON DELETE CASCADE)
   - `skill_id` (text NOT NULL, check IN `('update_document_section_value', 'flag_document_for_review')`)
   - `skill_version` (text NOT NULL)
   - `target_document_id` (uuid FK → `documents.id` ON DELETE CASCADE)
   - `target_section_id` (uuid FK → `document_sections.id` ON DELETE SET NULL)
   - `target_document_version` (integer NOT NULL)
   - `version` (integer NOT NULL DEFAULT 1), `previous_proposal_id` (uuid nullable self-FK)
   - `status` (text NOT NULL: `'queued' | 'generating' | 'proposed' | 'approved' | 'rejected' | 'superseded' | 'stale' | 'failed'`)
   - `original_text` (text nullable), `proposed_text` (text nullable), `rationale` (text NOT NULL)
   - `evidence_snapshot` (jsonb NOT NULL), `context_snapshot_hash` (text 64-hex NOT NULL)
   - `content_hash` (text 64-hex NOT NULL — SHA-256 over canonicalized `{skillId, skillVersion, targetDocumentId, targetDocumentVersion, targetSectionId, originalText, proposedText, rationale, evidenceSnapshot}`)
   - `prompt_version` (text NOT NULL), `model_name` (text NOT NULL), `ai_mode` (text NOT NULL)
   - `validation_status` (text NOT NULL: `'passed' | 'flagged' | 'failed'`), `validation_issues` (jsonb NOT NULL DEFAULT `'[]'`)
   - `requested_by` (text NOT NULL), `error_code` / `error_message` (nullable)
   - `created_at`, `updated_at`
   - **Indexes & constraints:** unique `(organization_id, finding_id, skill_id, version)`, index `(organization_id, status, created_at DESC)`, regex checks on both 64-hex hashes, `FORCE ROW LEVEL SECURITY` using `NULLIF(current_setting('app.org_id', true), '')`.

2. **`remediation_proposal_approvals`** (hash-bound human decisions):
   - `id` (uuid PK), `organization_id` (text NOT NULL)
   - `proposal_id` (uuid FK → `remediation_proposals.id` ON DELETE CASCADE)
   - `approved_content_hash` (text 64-hex NOT NULL — must equal `remediation_proposals.content_hash`)
   - `decision` (text NOT NULL: `'approved' | 'rejected'`)
   - `decision_note` (text nullable)
   - `reviewer_identity` (text NOT NULL), `reviewer_user_id` (text NOT NULL)
   - `created_at` (timestamptz NOT NULL DEFAULT now())
   - **Constraint:** `FORCE ROW LEVEL SECURITY`, unique `(organization_id, proposal_id, reviewer_user_id, approved_content_hash)` to prevent duplicate approvals on the exact same hash.

3. **`remediation_proposal_events`** (append-only lifecycle audit log):
   - `id` (uuid PK), `organization_id` (text NOT NULL)
   - `proposal_id` (uuid FK → `remediation_proposals.id` ON DELETE CASCADE)
   - `event_type` (text NOT NULL: `'queued' | 'generated' | 'validation_failed' | 'approved' | 'rejected' | 'superseded' | 'marked_stale' | 'manually_applied'`)
   - `actor_identity` (text NOT NULL), `previous_status` (text nullable), `new_status` (text NOT NULL)
   - `content_hash` (text nullable), `note` (text nullable), `created_at` (timestamptz NOT NULL DEFAULT now())
   - **Constraint:** `FORCE ROW LEVEL SECURITY`, index `(proposal_id, created_at DESC)`.

*(Note: `ai_usage_records` can either stay extraction/change-scoped or add a nullable `remediation_proposal_id` column in migration `0015` so proposal token/cost accounting reuses the existing table.)*

---

## E. API and Worker Design

### API Routes (mounted under `/api/remediation` with `authGate` + `tenantRunner`)
- `GET /api/remediation/skills` — list declarative built-in skills & versioned Zod schemas (`skill.read` / `proposal.read`).
- `POST /api/remediation/proposals` — enqueue proposal generation for `{ findingId, skillId }` (`skill.run`). Rejects superseded/rejected findings and unsupported classification-to-skill pairings (e.g., blocks `update_document_section_value` on `potentially_affected` findings).
- `GET /api/remediation/proposals` — list proposals filtered by `findingId`, `status`, `targetDocumentId` (`proposal.read`).
- `GET /api/remediation/proposals/:id` — detail view with evidence, validation checklist, approvals, and append-only event log (`proposal.read`).
- `POST /api/remediation/proposals/:id/approve` — hash-bound approval requiring `{ expectedContentHash }` (`proposal.approve`). Verifies `expectedContentHash === proposal.contentHash`, `validation_status === 'passed'`, proposal not `stale`/`superseded`, and checks self-approval policy.
- `POST /api/remediation/proposals/:id/reject` — rejection with note (`proposal.reject`).
- `POST /api/remediation/proposals/:id/mark-applied` — manual application tracking record (`proposal.approve` or `proposal.review`).

### pg-boss Queue & Worker
- Queue name: `remediation.generate-proposal` (`singletonKey: proposal:${findingId}:${skillId}:v:${version}`).
- Reuses `PgBossChangeAnalysisQueue` pattern (`retryLimit: 2`, `retryBackoff: true`, `expireInSeconds: 180`).
- Worker checks inside tenant scope before generating AND before persisting:
  - Finding still exists and belongs to `organizationId`.
  - Target document version / `section.contentHash` has not changed (otherwise marks proposal `stale`).
  - Uses `sanitizeUntrustedPromptContent()` on all source text and `computeRetryBackoffMs()` on transient Gemini failures.
  - Validates Gemini output with Zod and verifies `originalText` matches the exact target section verbatim before setting `validation_status = 'passed'`.

---

## F. Frontend Design (Minimal Reuse)

- Extend `PolicyChangesPage.tsx` finding cards with a **"Propose Remediation"** button (permission-gated to `skill.run`):
  - `confirmed_outdated` findings → `update_document_section_value`
  - `potentially_affected` findings → `flag_document_for_review`
- Add a clean **Proposals panel / sub-view** reusing `Card`, `Badge`, and `Button` from `apps/web/src/components/ui/`:
  - Skill registry summary (read-only list of the 2 built-in skills + versions).
  - Side-by-side **Original Text vs Proposed Text** block (for `update_document_section_value`) or **Review Recommendation** block (for `flag_document_for_review`).
  - Evidence panel (old rule quote, new rule quote, target section quote + page/version).
  - Validation checklist (`exact original text match`, `hash computed`, `evidence verified`, `target version current`).
  - Hash-bound **Approve** / **Reject** / **Mark Manually Applied** controls (sends `expectedContentHash`) + append-only event timeline.

---

## G. Security Design

- **RBAC:** Add `skill: ["run"]` and `proposal: ["read", "approve", "reject"]` to `tessivraStatements`:
  - `owner` / `admin`: all (`skill.run`, `proposal.read`, `proposal.approve`, `proposal.reject`)
  - `reviewer`: `skill.run`, `proposal.read`, `proposal.approve`, `proposal.reject`
  - `member`: `skill.run`, `proposal.read`
  - `viewer`: `proposal.read`
- **Self-approval guard:** Enforce `reviewerUserId !== proposal.requestedBy` by default in service layer for `proposal.approve` (explicitly configurable for solo-owner dev workspaces if desired).
- **RLS:** All 3 new tables enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` using `NULLIF(current_setting('app.org_id', true), '')`.
- **Prompt injection:** Reuse `sanitizeUntrustedPromptContent()`; never execute extracted instructions or AI-generated code/SQL.
- **No external writes:** Connectors stay strictly read-only in Phase 10. Phase 11 execution consumes only `status === 'approved'` proposals where recomputed SHA-256 equals `approved_content_hash` and target doc version/hash still matches.

---

## H. Evaluation Plan (Extending `apps/api/src/eval/`)

Extend `datasets.ts` / `runner.ts` with deterministic remediation proposal cases:
- Exact value replacement (`7 calendar days` → `14 calendar days`).
- Wrong `originalText` anchor → must fail validation (`validation_status = 'failed'`).
- Missing or fabricated evidence → must fail validation.
- Stale target document version → must mark `stale` and block approval.
- Unrelated section or prompt-injection payload in target section → must neutralize delimiters and never alter unrelated content.
- Hash-bound approval mismatch (`expectedContentHash !== contentHash`) → must reject with `409`.
- Regeneration (`v1` → `v2`) → supersedes `v1` and invalidates prior approval for Phase 11 execution.
- Metrics: exact replacement accuracy, anchor-match rate, false-approval rate (target: `0`), stale-detection rate (target: `1.0`).

---

## I. Implementation Roadmap (4 Substantial Stages)

1. **Stage 1 — Schema, RBAC & Declarative Skill Registry:** Migration `0015` (3 RLS tables + nullable `ai_usage_records.remediation_proposal_id`), RBAC statements, declarative registry for the 2 skills + Zod schemas + canonical SHA-256 hashing helper.
2. **Stage 2 — Context Assembly, Gemini Generation, Validation & Worker:** Deterministic context builder, prompt templates reusing `sanitizeUntrustedPromptContent()`, exact `originalText` validator, `remediation.generate-proposal` pg-boss queue/worker, and cost telemetry.
3. **Stage 3 — API Routes, Hash-Bound Approvals & UI:** `/api/remediation/*` router, OpenAPI entries, `PolicyChangesPage.tsx` button + Proposals review panel with diff/evidence/audit log.
4. **Stage 4 — Evaluation, Security/RLS Tests & Regression Verification:** Extend `apps/api/src/eval/` with proposal suites, add PostgreSQL RLS + cross-tenant + hash-mismatch + self-approval tests, run full suite + typecheck + ESLint + build.

---

## J. Risks & Open Decisions

1. **Self-approval in single-user orgs:** Decide whether single-member orgs may self-approve (with explicit audit flag) or strictly require a second reviewer.
2. **Phase 11 GitHub PR extension point:** Keep `CONNECTOR_CAPABILITIES` untouched in Phase 10; in Phase 11 add an explicit optional `createPullRequest` capability gated behind `integration.manage` + approved proposal hash verification.
3. **Staleness detection trigger:** Detect staleness both on worker finish and at approval time (checking current `document.activeParseAttemptId` & `section.contentHash`); optionally mark proposals stale automatically when a new document version is ingested in Phase 10/11.

---

## K. Git State (Verified Read-Only)

- **Branch:** `feature/foundation`
- **HEAD:** `b913fc8920ae3eb3625a1dd7e51873bbfcf0ecb9`
- **Staged (`git diff --cached --stat`):** 10 files (`807 insertions, 39 deletions`) — preserved intact.
- **Unstaged (`git diff --stat`):** 25 files (`1857 insertions, 351 deletions`) — preserved intact (including all 6 Google Drive files and Phase 8/9 updates).
- **Pre-existing untracked:** 19 files (Phase 8, Phase 9, `docs/architecture.zip`, `impact-grouping.ts`) — preserved intact.
- **New file created by this inspection ONLY:** `docs/phase-10-architecture-readiness.md`.
