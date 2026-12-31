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
- **Setup URL (post-installation redirect):** `https://<api-host>/api/integrations/github/install/callback` (local default: `http://localhost:4000/api/integrations/github/install/callback`)
  - Receives `?installation_id=<id>&setup_action=<action>` and optionally `&state=<signed_state>`.
  - **Distinct from OAuth Callback URL:** GitHub's **Callback URL** (under *Identifying and authorizing users*) is for OAuth user authorization (`?code=...&state=...`). Do **not** point GitHub's OAuth Callback URL at the Setup URL route.
- **Webhook URL:** `https://<api-host>/api/integrations/github/webhook`
- **Webhook Events:** `installation`, `installation_repositories`, `push`, `pull_request`, `issues`, `issue_comment`

### Supported Installation Paths
1. **Signed-state installation (recommended):** Started from Tessivra's **Connect GitHub** button (`POST /api/integrations/github/install/start`). Redirects to `https://github.com/apps/<slug>/installations/new?state=<signed_state>`. When GitHub returns `installation_id` + valid HMAC-signed `state` (10-minute TTL), the backend verifies the installation via the GitHub App API, verifies `app_id`, enforces cross-tenant conflict checks, persists `integration_connections`, and redirects to `/integrations?github=connected&connectionId=<id>`.
2. **Direct GitHub installation (authenticated manual linking):** When an installation is completed directly on GitHub (or before the Setup URL was configured), GitHub redirects to the Setup URL **without** `state`. Tessivra never binds an unsigned `installation_id` automatically. Instead, the callback redirects to `/integrations?github=pending_link&installation_id=<id>`, where an authenticated organization owner/admin must explicitly confirm linking (`POST /api/integrations/github/install/link`). The backend derives `organizationId` exclusively from the server session, verifies the installation and `app_id` through the GitHub App API, checks `resolveInstallationOwner` for cross-tenant conflicts, and persists idempotently inside the organization-scoped RLS transaction.

## 4. Environment Variables

| Variable | Required | Description |
|---|---|---|
| `GITHUB_APP_ID` | Yes (live) | Numeric GitHub App ID |
| `GITHUB_APP_SLUG` | Yes (live) | App URL slug used for `/apps/<slug>/installations/new` |
| `GITHUB_APP_PRIVATE_KEY_PATH` | Recommended (live) | Absolute path to the downloaded RSA `.pem` file stored **outside** the repository (mutually exclusive with `GITHUB_APP_PRIVATE_KEY`) |
| `GITHUB_APP_PRIVATE_KEY` | Alternative (live) | Inline RSA PEM private key string (`\n` escapes supported; mutually exclusive with `GITHUB_APP_PRIVATE_KEY_PATH`) |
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
- **Known MVP limitation:** Access control is currently **organization-scoped** (admin-selected repositories). Per-user GitHub identity/team ACL parity is deferred to a later milestone. GitHub Discussions are also deferred. Additionally, the authenticated manual link flow (`POST /api/integrations/github/install/link`) verifies that the installation exists and belongs to the configured GitHub App (`app_id`), but does **not** prove which GitHub user account performed the installation. Full multi-tenant proof of GitHub account ownership would require GitHub OAuth user authorization.
- **Pending live prerequisite:** Live end-to-end installation testing requires registering a real GitHub App and configuring `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, and `GITHUB_WEBHOOK_SECRET`.

## 7. Local Development Configuration

1. **Create a GitHub App** in your GitHub Organization or Personal Developer Settings (`Settings -> Developer settings -> GitHub Apps -> New GitHub App`):
   - **GitHub App name:** e.g. `Tessivra Local Dev`
   - **Homepage URL:** `http://localhost:5173`
   - **Setup URL (post-installation):** `http://localhost:4000/api/integrations/github/install/callback`
   - **Callback URL (OAuth user authorization):** Leave unconfigured for the M1 App-only installation flow (do **not** reuse the Setup URL route for OAuth `?code=` redirects).
   - **Redirect on update:** Checked (recommended so `setup_action=update` returns cleanly)
   - **Webhook Active:** Checked
   - **Webhook URL:** HTTPS tunnel forwarding to `http://localhost:4000/api/integrations/github/webhook` (e.g. `https://<your-tunnel>.trycloudflare.com/api/integrations/github/webhook` or `ngrok`)
   - **Webhook secret:** Generate a random 32+ character string (`openssl rand -hex 32`)
   - **Permissions (Repository permissions):**
     - **Metadata:** Read-only
     - **Contents:** Read-only
     - **Pull requests:** Read-only
     - **Issues:** Read-only
     - Leave all other permissions as **No access**.
   - **Subscribe to events:** `Installation target` / `Meta`, `Installation repositories`, `Push`, `Pull request`, `Issues`, `Issue comment`.
   - Generate and download a private key (`.pem`), then format newlines as `\n` for `.env` or set multi-line quoting.

2. **Set `.env` (backend-only — never commit secrets):**
   ```env
   GITHUB_APP_ID=123456
   GITHUB_APP_SLUG=tessivra-local-dev
   # Recommended: absolute path to external .pem file outside the repository
   GITHUB_APP_PRIVATE_KEY_PATH=/path/outside/repo/tessivra-local-dev.private-key.pem
   # Alternative (inline PEM; do not set both variables)
   # GITHUB_APP_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----"
   GITHUB_WEBHOOK_SECRET="<32+ char webhook secret>"
   GITHUB_APP_CALLBACK_URL=http://localhost:4000/api/integrations/github/install/callback
   GITHUB_STATE_SECRET="<32+ char state signing secret>"
   ```

   On Linux/macOS, restrict key file permissions with `chmod 600 <path-to-pem>`. On Windows, keep the `.pem` file in a user-private directory outside the repository (e.g. `%USERPROFILE%\.tessivra\`). Never copy the `.pem` file into the repository or commit it.

3. **Start services:**
   ```bash
   docker compose up -d postgres docling
   npm run dev
   ```

## 8. Live Verification Procedure

1. Open `http://localhost:5173`, sign in as an organization **owner** or **admin**, and open **Integrations**.
2. In the **GitHub App (Read-Only)** panel, confirm the badge reads **Configured** and click **Connect GitHub**.
3. Authorize installation on a sandbox GitHub repository and confirm redirect back to `/integrations?github=connected`.
4. Click **Configure repos**, select your sandbox repository, keep **Documentation**, **Pull Requests**, and **Issues** checked, and click **Save selection**.
5. Click **Run initial sync**, confirm the queued job runs via `pg-boss` (`ingest.integration`), transitions `queued` -> `running` -> `succeeded`, and imports Markdown/TXT/PR/Issue resources into **Documents** -> **Claims Review**.
6. Merge or update a PR/Markdown file in the sandbox repo; confirm webhook delivery (`POST /api/integrations/github/webhook`) returns HTTP `200`, deduplicates repeated deliveries, triggers incremental ingestion, and creates a new document version available in **Policy Changes**.
7. Click **Disconnect GitHub** (or uninstall the App on GitHub) and confirm sync stops while previously extracted claims, evidence, and human decisions remain preserved.

## 9. Unified Cross-Source Intelligence & Operational Visibility

- **First-class Markdown support:** `.md` (`text/markdown`) uploads and GitHub Markdown resources are validated in [file-validation.ts](file:///g:/Tessivra%20AI/apps/api/src/validation/file-validation.ts), parsed into ATX heading sections in [parser.py](file:///g:/Tessivra%20AI/services/docling/app/parser.py), and permitted by additive Drizzle migration `0013_add_markdown_mime_type.sql`.
- **Cross-source provenance & PR gating:** [change-repository.ts](file:///g:/Tessivra%20AI/apps/api/src/db/change-repository.ts) resolves source origin (`github` | `google_drive` | `upload`), canonical external URL, commit SHA, `syncState`, and `statusClassification` across all candidate documents. Unmerged GitHub PRs (`proposed_change`) never trigger `confirmed_outdated` or active contradictions as implemented truth, and `deleted` / `access_lost` external resources are excluded from active analysis while retaining historical versions and decisions.
- **Operational telemetry & recovery:** `GET /api/integrations/github/status` includes recent sync runs, webhook deliveries (`integration_events`), resource counts/links (`external_resource_mappings`), and checkpoint cursor summaries (`integration_checkpoints`). `POST /api/integrations/github/connections/:connectionId/recover` enqueues `failed_job_recovery` via `pg-boss`.
