# GitHub Integration Research

## 1. Metadata & Verification Scope

| Attribute | Reference / Finding |
| --- | --- |
| Primary Official Specification | GitHub Apps & Webhooks Docs (`docs.github.com/en/apps`, `docs.github.com/en/webhooks`) — **Documented Provider Behavior** |
| Primary TS Prototype Reference | `https://github.com/lockstep-team-agent/lockstep` (`372d6c84c`, Apache-2.0, `github-webhook.ts`, `github-webhook-service.ts`, `auth/github.ts`) — **Verified in Source** |
| OSS Repo Sync Reference | `https://github.com/onyx-dot-app/onyx` (`133e9590d`, MIT Expat outside `ee/`, `connectors/github/connector.py`, `models.py`, `rate_limit_utils.py`) — **Verified in Source** |
| OSS Webhook Signature Reference | `https://github.com/n8n-io/n8n` (`317af5e30`, Sustainable Use License — **study/reimplement design ONLY**, `GithubTriggerHelpers.ts`) — **Verified in Source** |
| OSS Declarative Stream Reference | `https://github.com/airbytehq/airbyte` (`a90a2cf82`, Elastic License 2.0 — **study/reimplement design ONLY**, `source-github/manifest.yaml`) — **Verified in Source** |

---

## 2. Authentication: Why GitHub App Beats Personal Access Tokens & Plain OAuth Apps

| Auth Method | Token Lifecycle & Identity | Granularity & Rate Limits | Fit for Tessivra Organizational Intelligence |
| --- | --- | --- | --- |
| **GitHub App (Recommended)** | App Private Key signs **10-min RS256 App JWT** (`auth/github.ts` verified in Lockstep) -> `POST /app/installations/{installation_id}/access_tokens` yields **1-hour scoped `ghs_` installation token** (`Permissions` subset + selected repos) | Fine-grained permissions (`contents:read`, `pull_requests:read`, `issues:read`, `metadata:read`), repo-level install scope, survives employee offboarding, scales cleanly per organization | **Optimal Choice.** Attaches cleanly to `orgId` via `installation_id`; built-in webhooks (`installation`, `push`, `pull_request`, etc.) match multi-tenant SaaS. |
| **OAuth App** | Long-lived user-bound `gho_` token | Coarse scopes (`repo` grants full read/write to ALL user private repos!), breaks if installer leaves company | Poor security & breaks on employee turnover. |
| **Personal Access Token (PAT)** | Static manual user secret | Manual rotation, user-bound, zero webhook lifecycle events | Acceptable only for local CLI dev tests; unacceptable for SaaS connectors. |

---

## 3. Webhook Ingestion, Signature Verification & Asynchronous Queuing

### 3.1 Raw-Body Signature Verification (Lockstep & n8n Verified Pattern)

Express in Tessivra mounts global `app.use(express.json({ limit: "1mb" }))` (`apps/api/src/app.ts` line 55). Verified in both Lockstep (`packages/core/src/api/routes/github-webhook.ts`) and n8n (`GithubTriggerHelpers.ts`): **HMAC-SHA256 MUST be computed over the exact raw request bytes (`Buffer`), NEVER re-serialized `JSON.stringify(req.body)`**, because whitespace/key-ordering differences break signatures.

Required verification sequence on `POST /api/integrations/github/webhook`:
1. Mount route **before** or bypass global `express.json()` via route-scoped `express.raw({ type: "application/json", limit: "2mb" })`.
2. Require headers:
   - `X-Hub-Signature-256` (`sha256=<64-hex>`),
   - `X-GitHub-Delivery` (UUIDv4 replay/idempotency key),
   - `X-GitHub-Event` (`installation`, `installation_repositories`, `push`, `pull_request`, `pull_request_review`, `pull_request_review_comment`, `issue_comment`, `ping`).
3. Verify HMAC-SHA256 using `crypto.timingSafeEqual` against equal-length Buffers (reimplementing pattern cleanly from Node `node:crypto` + verified Lockstep/n8n checks). Return `401` immediately on missing/invalid signature or malformed payload.
4. Resolve `installation.id` -> `integration_connections` row -> `organizationId` (fail `403`/`404` or ignore gracefully on stale uninstalled `installation.id`).

### 3.2 Inbox Persistence + Queue Decoupling (Onyx Pattern Fixes Lockstep Weakness)

- **Lockstep Limitation Verified:** `github-webhook-service.ts` processes PR files (`MAX_FILES_FETCHED = 20`) and executes LLM rule-candidate generation **synchronously inside the HTTP webhook handler**. Under real repository bursts or slow downstream fetches, GitHub's **10-second webhook delivery timeout** trips and triggers duplicate retries.
- **Tessivra Hybrid Pattern:**
  1. Insert `(provider='github', connectionId, externalEventKey='delivery:' + deliveryId, eventType, payloadJson)` into Postgres `integration_events` (`ON CONFLICT (connection_id, external_event_key) DO NOTHING`) inside `< 50ms`.
  2. If inserted, enqueue lightweight `pg-boss` job (`ingest.integration-event`) and return **`202 Accepted`** immediately.
  3. Downstream worker mints short-lived `ghs_` token on demand (`installation_id`), fetches changed files/diffs/comments asynchronously, and advances event status (`processed` / `superseded` / `failed`).

---

## 4. Mapping GitHub Surfaces to Knowledge Authority & Signal vs. Noise

Not everything on GitHub represents authoritative organizational policy. Some signals represent authoritative merged documentation, some represent pre-merge proposed rules, and some are operational engineering discussions or pure bot noise.

| GitHub Event / Surface | Signal Nature | Authoritative vs. Operational | Noise Risks | Recommended Tessivra Handling |
| --- | --- | --- | --- | --- |
| **`push` to default branch (`main`) affecting allow-listed policy paths (`docs/`, `policies/`, `*.md`, `.tessivra.yml`)** | Authoritative policy/runbook Markdown or doc changes committed to production | **High Authority** (`authoritative_policy` or `sop_procedure`) | Build artifacts, lockfiles (`package-lock.json`), test fixtures, `node_modules` | Apply path globs + extension allow-list (inspired by Onyx `GITHUB_INDEXABLE_FILE_EXTENSIONS` & `is_safe_repo_path`); fetch changed blob via Git Contents/Trees API; link new `documents` version under `logical_documents`; run extraction + `analyze.policy-change`. |
| **`pull_request` (`opened`, `synchronize`, `closed` + `merged: true`) on allow-listed doc paths** | Pre-merge proposed rule change vs. newly merged canonical change | If `merged: true`: **Authoritative Update**. If open: **Proposed Draft / Impact Preview** | Draft WIP commits generating noisy repeated extractions | On `synchronize` while open, coalesce rapid bursts via `superseded_by_newer_events` or preview impact without mutating canonical `current` claims! On `merged: true` targeting default branch, promote version cleanly. |
| **`pull_request_review` & `pull_request_review_comment` & `issue_comment` (PR thread)** | Engineering conventions, recurring review feedback, undocumented tribal norms | **Emergent / Non-Authoritative Operational Norm** (Lockstep pattern!) | Short approval replies (`"LGTM"`, `"nit"`), CI bots (`dependabot[bot]`, `codecov`, `github-actions[bot]`), one-off preferences | **Adopt Lockstep's Pattern (`github-webhook-service.ts` lines 48–49 & 220–245):** Filter out bots + trivial replies (`< 20` chars); group recurring normative patterns across **`>= 3` occurrences across `>= 2` distinct PRs**; surface as **`proposed` review candidate requiring explicit human approval**, never auto-promoted as canonical policy! Also honor prior rejections (`prior.status === "rejected"`). |
| **`issues` / `issue_comment` (non-PR issues)** | Support escalations, bug triage, roadmap discussions | **Informational / Affected-Process Context** (never overrides legal/policy docs) | High spam, "me too" comments | Optional opt-in ingestion; tag authority tier low (`discussion_signal`), extract only problem/process signals when explicitly enabled by repo config. |
| **`installation` (`deleted`, `suspend`, `unsuspend`) & `installation_repositories` (`removed`)** | Auth & repo boundary lifecycle | Control-plane lifecycle | Orphaned tokens or stale syncs | Immediately mark `integration_connections.status` = `suspended` / `disconnected`, revoke cached tokens, purge removed repo cursors while preserving historical `documents` & `audit` lineage. |

---

## 5. GitHub API Rate Limits, Secondary Limits & Path Safety

Verified in Onyx (`backend/onyx/connectors/github/rate_limit_utils.py`, `models.py`, `connector.py`) and GitHub API Docs:
1. **Primary Rate Limits (`X-RateLimit-Remaining`, `X-RateLimit-Reset`):** GitHub App installation tokens start at ~5,000 req/hr scaling with org repos/users on Enterprise Cloud. When remaining drops below a safety floor or returns HTTP `403`/`429` with `X-RateLimit-Remaining: 0`, reschedule the `pg-boss` job with `startAfter = resetTimestamp + jitter` instead of burning retry attempts.
2. **Secondary Rate Limits (`Retry-After`):** Triggered by concurrent burst requests (especially fetching many file blobs or GraphQL comment threads simultaneously). Enforce bounded per-installation concurrency (e.g., max 2–3 concurrent API requests per `installationId`) and honor `Retry-After` strictly.
3. **Markdown Ingestion Alignment with Tessivra `documents` Schema:** Verified in `apps/api/src/db/schema.ts` (lines 28–32 & 345–347), `documents_mime_type_chk` currently allows ONLY `application/pdf`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, and `text/plain`! To ingest `.md` policy/SOP files cleanly from GitHub while retaining Markdown section headings for `document_sections`, Tessivra should either:
   - extend `ALLOWED_DOCUMENT_MIME_TYPES` & `documents_mime_type_chk` to include `"text/markdown"` alongside Docling Markdown support (recommended cleanly in `connector-architecture-blueprint.md`), **or**
   - convert/normalize clean structured Markdown into `text/plain` during MVP before `text/markdown` migration lands.
4. **Path Traversal & File Cap Guardrails (Verified in Onyx `is_safe_repo_path`):** Reject symlinks escaping repo root, binary blobs, files exceeding 20 MiB (`documents_size_bytes_chk`), and `vendor/` / `node_modules/` / `dist/` directories by default.
