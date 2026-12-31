# Phase 11 — Governed Execution Engine Implementation Report

## 1. Objective & Principle

Phase 11 transforms Tessivra AI / CompanyBrain AI's proposal-first remediation engine (Phase 10 / 10.1) into a governed execution engine supporting **one** external write capability:

> **AI proposes → Evidence validates → Human approves → Authorized user executes → GitHub draft PR is created → Human reviews and merges.**

No direct pushes to protected/target branches, no auto-merge, no `.github/workflows/` or `.git/` modifications, no binary files, no multi-file writes, no Google Drive writes, **zero live Gemini calls**, and **no Phase 12 deployment work**.

## 2. Database Migration (`0017_phase11_governed_execution.sql`)

Registered in `apps/api/drizzle/meta/_journal.json` (`idx: 17`) with Drizzle schema in `apps/api/src/db/execution-schema.ts`:

- `remediation_executions`: immutable `snapshot_json` + SHA-256 `snapshot_hash`, `approved_content_hash`, org-scoped unique `idempotency_key`, `ON DELETE RESTRICT` FKs to `remediation_proposals` and `remediation_proposal_approvals`, status check constraint, GitHub artifact columns (branch, commit SHA, PR number, PR URL). Never stores GitHub tokens.
- `remediation_execution_events`: append-only audit log reusing `prevent_remediation_audit_mutation()` from migration `0016` (no `SECURITY DEFINER`).
- `remediation_execution_artifacts`: idempotent artifact records (`branch`, `commit`, `pull_request`) with unique composite index.
- All three tables enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` using `app.org_id`.

## 3. RBAC & Required GitHub App Permissions

- Added `execution: ["read", "run"]` in `apps/api/src/auth/permissions.ts`:
  - `owner`, `admin`, `reviewer`: `execution.read`, `execution.run`
  - `member`, `viewer`: `execution.read` only
- Required GitHub App permissions (minimum privilege):
  - `Metadata`: Read-only
  - `Contents`: Read & write (create branch + commit on dedicated branch)
  - `Pull requests`: Read & write (create **draft** pull requests only)

## 4. Architecture & Modules

- `apps/api/src/execution/execution-types.ts` — policy version, strict state machine (`ALLOWED_EXECUTION_TRANSITIONS`), terminal state helpers.
- `apps/api/src/execution/execution-schemas.ts` — Zod schemas requiring explicit `confirmDraftPullRequest: true`.
- `apps/api/src/execution/execution-policy.ts` — path allowlist (`.md`, `.markdown`, `.txt`), deterministic branch naming (`companybrain/remediation/<execution-id>`), idempotency key, snapshot canonicalization/hash, single unambiguous verbatim replacement.
- `apps/api/src/execution/execution-validator.ts` — snapshot integrity verification and remote base SHA + original content hash precondition checks.
- `apps/api/src/execution/execution-audit.ts` — append-only event writer with secret-key redaction.
- `apps/api/src/execution/github-execution-client.ts` — narrowly scoped REST client reusing `GitHubAppAuthService.getInstallationAccessToken`; classifies write timeouts as `GITHUB_OUTCOME_UNCERTAIN` and rate limits as `GITHUB_RATE_LIMITED`.
- `apps/api/src/execution/execution-repository.ts` — tenant-scoped persistence, transition validation, artifact upsert.
- `apps/api/src/execution/execution-service.ts` — 4-step lifecycle: short tenant DB precheck → remote GitHub read outside DB tx → short tenant DB commit of immutable snapshot → **enqueue `execution.github-pr` pg-boss job strictly after commit**.
- `apps/api/src/execution/github-execution-worker.ts` — idempotent reconciliation across branch, commit, and draft PR creation; never overwrites diverged branch content; transitions uncertain write timeouts to `needs_review`.
- `apps/api/src/routes/executions.ts` — mounted at `/api/executions` (`GET /`, `POST /`, `GET /:id`, `GET /:id/events`, `POST /:id/retry`, `POST /:id/cancel`).
- Frontend: `apps/web/src/lib/execution-api.ts`, integrated into `RemediationProposalsPanel.tsx` and `PolicyChangesPage.tsx` with `execution.run` gating, explicit confirmation form, status polling, draft PR link, retry/cancel, and error display.

## 5. Verification Status

See the final session report for exact command outputs and Docker/PostgreSQL status (mocked vs live GitHub clearly separated).
