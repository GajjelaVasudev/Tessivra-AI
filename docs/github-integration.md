# GitHub Integration (M1) — Architecture & Setup Guide

Read-only GitHub App connector extending Tessivra AI's Organizational Change Impact Intelligence engine with repository documentation, pull requests, issues, and recent commits.

## 1. Architecture Overview

Reuses Tessivra's existing M0/M1 integration framework with **zero new database migrations** and **zero new dependencies**:

- **Control plane:** `integration_connections` (`connector_type = 'github'`, `external_account_id = '<installation_id>'`), `integration_sync_runs`, `integration_checkpoints`, `integration_events`, and `external_resource_mappings` (all organization-scoped with PostgreSQL RLS).
- **Authentication:** [app-auth.ts](file:///g:/Tessivra%20AI/apps/api/src/integrations/github/app-auth.ts) — RS256 App JWT → short-lived installation access tokens cached **strictly in memory** (never persisted to PostgreSQL).
- **API client:** [client.ts](file:///g:/Tessivra%20AI/apps/api/src/integrations/github/client.ts) — typed read-only REST client with bounded exponential backoff + jitter for `429`/secondary rate limits/`5xx`, safe path validation, binary/secret denylisting, and file-size limits.
- **Connector:** [connector.ts](file:///g:/Tessivra%20AI/apps/api/src/integrations/github/connector.ts) — implements `IntegrationConnector`, `InitialSyncCapable`, `IncrementalSyncCapable`, `ResourceRetrievalCapable`, and `EventProcessingCapable`.
- **Service & Routes:** [github-integration-service.ts](file:///g:/Tessivra%20AI/apps/api/src/services/github-integration-service.ts) and [github-integrations.ts](file:///g:/Tessivra%20AI/apps/api/src/routes/github-integrations.ts).
- **Ingestion bridge:** Existing `createIntegrationResourceIngestor` → `DocumentService` → `Docling` → `Gemini` extraction → `Knowledge` graph → change/impact engine.
- **Frontend:** [github-api.ts](file:///g:/Tessivra%20AI/apps/web/src/lib/github-api.ts) and [GitHubIntegrationPanel.tsx](file:///g:/Tessivra%20AI/apps/web/src/components/GitHubIntegrationPanel.tsx).

## 2. Competitor Patterns Adapted (Independently Implemented)

- **Lockstep (Apache-2.0):** Installation ID → organization tenant resolution, HMAC-SHA256 webhook signature verification against raw bytes, idempotent delivery deduplication, exact commit/PR provenance, and human-approved organizational conclusions.
- **Onyx:** Separate API client and normalized models, checkpointed cursor-based incremental sync, independent source toggles, stable resource IDs, bounded retries, and file-size/path denylisting.
- **Guru:** Administrator-selected repositories, visibility/default-branch display, source-type toggles, and bounded historical windows.
- **Glean:** Clean separation between read-only indexing and write/MCP actions (no write permissions or MCP write tools in M1).

No third-party code was copied.

## 3. GitHub App Creation & Permissions

Create a **GitHub App** with **read-only repository permissions only**:

| Permission | Access | Purpose |
|---|---|---|
| Metadata | Read-only | Repository identity, visibility, default branch |
| Contents | Read-only | Documentation files and commit summaries |
| Pull requests | Read-only | PR metadata, descriptions, changed files |
| Issues | Read-only | Issue titles, descriptions, labels |

Do **not** grant write permissions for Contents, Pull requests, Issues, Workflows, or Administration.

### URLs
- **Callback URL (Setup URL):** `https://<api-host>/api/integrations/github/install/callback` (local default: `http://localhost:4000/api/integrations/github/install/callback`)
- **Webhook URL:** `https://<api-host>/api/integrations/github/webhook`
- **Webhook Events:** `installation`, `installation_repositories`, `push`, `pull_request`, `issues`, `issue_comment`

## 4. Environment Variables

| Variable | Required | Description |
|---|---|---|
| `GITHUB_APP_ID` | Yes (live) | Numeric GitHub App ID |
| `GITHUB_APP_SLUG` | Yes (live) | App URL slug used for `/apps/<slug>/installations/new` |
| `GITHUB_APP_PRIVATE_KEY` | Yes (live) | RSA PEM private key (`\n` escapes supported) |
| `GITHUB_WEBHOOK_SECRET` | Yes (live) | Secret for `X-Hub-Signature-256` HMAC verification |
| `GITHUB_APP_CALLBACK_URL` | No | Defaults to `http://localhost:4000/api/integrations/github/install/callback` |
| `GITHUB_STATE_SECRET` | No | >=32-char HMAC secret for install callback state (falls back to derived key in dev) |
| `GITHUB_API_BASE_URL` | No | Defaults to `https://api.github.com` |
| `GITHUB_MAX_SYNC_ITEMS` | No | Bounded items per sync run (default `200`) |
| `GITHUB_MAX_FILE_BYTES` | No | Max ingested doc size in bytes (default `1048576` = 1 MiB) |

## 5. Stable Resource Identity & Change Semantics

- Documentation file: `github://owner/repo/path/to/file`
- Pull request: `github://owner/repo/pull/<number>`
  - Unmerged/draft PRs are tagged `statusClassification: "proposed_change"` (not implemented truth).
  - Merged PRs are tagged `statusClassification: "merged_change"`.
- Issue: `github://owner/repo/issues/<number>` (`reported_requirement`)
- Commit: `github://owner/repo/commit/<sha>` (`committed_change`)

Every ingested item preserves its canonical GitHub `html_url`, commit SHA, branch, repository ID, and untrusted-content frontmatter boundary.

## 6. Security, RLS & MVP Limitations

- **Webhook security:** Mounted *before* `express.json()` using `express.raw({ type: "application/json", limit: "2mb" })`. Signature verified with `crypto.timingSafeEqual`. Tenant is resolved strictly from persisted `integration_connections.external_account_id` (never from untrusted repo/org names).
- **Installation CSRF protection:** Signed HMAC state token bound to `{ organizationId, userId, nonce, exp }` (10-minute TTL).
- **Repository authorization:** Only repositories explicitly selected by an org admin (and verified against the installation's actual GitHub permissions) are ingested.
- **Revocation & deletion:** `installation` `deleted`/`suspend` events immediately stop sync and preserve historical knowledge.
- **Known MVP limitation:** Access control is currently **organization-scoped** (admin-selected repositories). Per-user GitHub identity/team ACL parity is deferred to a later milestone. GitHub Discussions are also deferred.
- **Pending live prerequisite:** Live end-to-end installation testing requires registering a real GitHub App and configuring `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, and `GITHUB_WEBHOOK_SECRET`.
