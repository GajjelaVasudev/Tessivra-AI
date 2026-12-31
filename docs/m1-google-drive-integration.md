# Tessivra AI — M1 Google Drive Integration Guide

> **Status:** Implemented (Milestone M1)  
> **Scope:** Google OAuth + PKCE (`integration_oauth_states`), folder selection, initial folder sync & Google Workspace exports, `Changes.list` incremental cursoring & HTTP `410` recovery, `changes.watch` webhooks & channel renewal, fail-closed ACLs, and `Docling` -> `Extraction` -> `Knowledge` -> `Change Detection` pipeline integration.

---

## 1. Google Cloud Console Setup & Redirect URI Configuration

1. Open [Google Cloud Console](https://console.cloud.google.com/) and select or create a Google Cloud project.
2. Enable **Google Drive API** (`drive.googleapis.com`) under **APIs & Services -> Library**.
3. Configure the **OAuth consent screen**:
   - **External** (for multi-tenant SaaS) or **Internal** (Workspace-only org deployment).
   - Start with the recommended **MVP scope**:
     - `https://www.googleapis.com/auth/drive.file`
     - Identity scopes: `openid`, `email`, `profile`
   - While in Testing mode, add developer Google accounts under **Test Users**.
4. Create an **OAuth Client ID** (`Web application`) under **APIs & Services -> Credentials**:
   - **Authorized JavaScript origins:**
     - Local dev: `http://localhost:5173`
   - **Authorized redirect URIs:**
     - Local dev: `http://localhost:4000/api/integrations/google-drive/oauth/callback`
     - Production: `https://<your-api-domain>/api/integrations/google-drive/oauth/callback`
5. Populate local `.env` (never commit `.env` or client secrets to Git):

```bash
GOOGLE_CLIENT_ID=<your-google-oauth-client-id>
GOOGLE_CLIENT_SECRET=<your-google-oauth-client-secret>
GOOGLE_OAUTH_REDIRECT_URI=http://localhost:4000/api/integrations/google-drive/oauth/callback
GOOGLE_OAUTH_STATE_SECRET=<32+-char-random-secret>
GOOGLE_WEBHOOK_BASE_URL=https://<public-https-domain-or-tunnel>
GOOGLE_DRIVE_MAX_SYNC_FILES=250
```

> [!NOTE]
> When `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are unset, Tessivra AI starts cleanly without breaking non-Drive workflows and explicitly returns `503 GOOGLE_OAUTH_NOT_CONFIGURED` if an admin triggers Google OAuth.

---

## 2. OAuth Scope Limitations (`drive.file` vs `drive.readonly`)

- **MVP Default — `https://www.googleapis.com/auth/drive.file`:**
  - Non-restricted Google OAuth scope.
  - Only grants access to files and folders the user explicitly selects/creates or opens with the app; it does **not** grant unrestricted read access across an entire organization's existing Drive.
  - Avoids restricted-scope Google security assessment delays for initial rollout.
- **Enterprise / Full-Org Discovery — `https://www.googleapis.com/auth/drive.readonly`:**
  - **Restricted OAuth scope.** External multi-tenant distribution requires Google's restricted-scope OAuth verification and an independent **CASA (Cloud Application Security Assessment)** before removing test-user caps.
  - Because `drive.readonly` allows reading any file visible to the authorizing user, folder allowlists (`folderAllowList`) remain enforced server-side inside `GoogleDriveConnector`.

---

## 3. OAuth Security, Token Handling & Connection Lifecycle

- **CSRF & Mix-Up Prevention (`apps/api/drizzle/0012_m1_google_drive.sql`, `apps/api/src/integrations/google-drive/oauth.ts`):**
  - `POST /api/integrations/google-drive/oauth/start` requires an authenticated Better Auth organization session with `integration:manage` permission.
  - Generates an HMAC-SHA256 signed `state` token plus PKCE `code_verifier` (`S256`). Both `sha256(state)` and encrypted `code_verifier` are persisted in RLS-protected `integration_oauth_states` (`FORCE ROW LEVEL SECURITY`) bound to `(organization_id, user_id, connection_id, expires_at)`.
  - Callback atomically marks `consumed_at = NOW()` (`WHERE consumed_at IS NULL AND expires_at > NOW() AND organization_id = $org AND user_id = $user`), blocking state replay, CSRF, and cross-user/cross-org account mix-ups.
- **Encrypted Token Storage & Refresh:**
  - Access and refresh tokens are encrypted via `CredentialVault` (`AES-256-GCM`, AAD bound to `organizationId:connectionId:oauth2`) inside `integration_credentials`. Tokens and encrypted envelopes are **never** returned to the frontend or written to logs.
  - Near-expiry (`<=120s`) or HTTP `401` responses trigger automatic OAuth refresh and persist rotated ciphertexts. `invalid_grant` errors transition the connection to `status = "revoked"` and wipe credentials cleanly until safe reconnection.

---

## 4. Supported Formats, Export Rules & Existing Docling Pipeline

Synced Drive files feed directly into `DocumentService` -> `DocumentParseWorker` -> Docling sidecar -> `DocumentExtractionWorker` -> `KnowledgeService` (with `previousDocumentId` linking Drive revisions to trigger automatic `ChangeAnalysisService` `v1 -> v2` comparison):

| Drive Source Type | Retrieval Mechanism | Export Format & Fallback | Local Pipeline Validation |
| :--- | :--- | :--- | :--- |
| PDF (`application/pdf`) | `files.get?alt=media` | Native PDF (<= 20 MiB) | `%PDF-` signature + Docling PDF parser |
| Word (`DOCX`) | `files.get?alt=media` | Native DOCX (<= 20 MiB) | ZIP header + Docling OOXML parser |
| Legacy Word (`DOC`) | `files.get?alt=media` | Native DOC (<= 20 MiB) | OLE2 header (`D0 CF 11 E0`); sandboxed text extraction without LibreOffice/macros |
| Plain Text (`TXT`) | `files.get?alt=media` | Native TXT | Clean UTF-8 check (zero NUL/control bytes) |
| CSV (`text/csv`) | `files.get?alt=media` | Native CSV | Clean UTF-8 check + Markdown table sectioner |
| Google Docs | `files.export` | `.docx` default (`pdf`/`txt` configurable); falls back to `.txt` if Google `10 MiB` export cap exceeded | Same DOCX/PDF/TXT validation |
| Google Sheets | `files.export` | `.csv` default (`pdf` configurable); falls back to `.csv` on `10 MiB` cap | Same CSV/PDF validation |
| Google Slides | `files.export` | `.pdf` default (`txt` configurable); falls back to `.txt` on `10 MiB` cap | Same PDF/TXT validation |

Unsupported MIME types (e.g., videos, archives, Google Forms) and oversized files are explicitly logged as skipped/failed items on `integration_sync_runs` without crashing the connection or advancing cursors past failed items.

---

## 5. Synchronization, Incremental Cursors, Webhooks & Permissions

- **Initial Sync:** Captures `changes.getStartPageToken` *before* folder traversal (`supportsAllDrives=true`, `includeItemsFromAllDrives=true`), crawls selected `folderAllowList` roots (+ optional BFS subfolder traversal up to cap), and persists cursor checkpoint only when `itemsFailed === 0`. Unchanged bytes matching `contentHash` skip re-parsing and duplicate imports.
- **Incremental Sync (`Changes.list`):** Pages via `nextPageToken`, updating checkpoint cursors **only after** processing every item on the page without failure. Handles:
  - Deleted & trashed files (`syncState = "deleted"` while preserving historical `documents` & `claims` audit history).
  - Files moved out of `folderAllowList` (`syncState = "excluded"` — out-of-scope content is never imported).
  - Expired page tokens (`HTTP 410 Gone`): triggers full folder resynchronization and stores a refreshed `startPageToken`.
- **Webhooks (`changes.watch`) & Renewal:**
  - `POST /api/integrations/connections/:id/watch` registers HTTPS webhook channels (`watchCallbackUrl` or `GOOGLE_WEBHOOK_BASE_URL`, SSRF-checked), storing `channelId`, `resourceId`, `channelExpiresAt`, and `sha256(channelToken)` in `integration_checkpoints`.
  - `POST /api/integrations/google-drive/webhook` validates constant-time channel token hashes, acknowledges `"sync"` handshakes cleanly, deduplicates pings in `integration_events`, and coalesces `pg-boss` `incremental` sync jobs (never trusting empty webhook payloads as full document state).
  - A periodic server renewal task refreshes channels within 24 hours of expiry and stops channels (`channels.stop`) cleanly during disconnect.
- **Fail-Closed Permissions:** Missing or unreadable `permissions.list` metadata stores `aclSnapshot = []` (never treated as public access); revocation revokes local credentials cleanly.

---

## 6. Production Deployment & Verified vs. Unverified Boundaries

- **Verified Automated Functionality:** Tested via PostgreSQL (`tessivra_app` RLS) + Express Supertest + mocked Google OAuth/Drive v3 clients (`apps/api/src/__tests__/google-drive-connector.test.ts`), Docling sidecar tests (`services/docling/tests/test_parse_api.py`), Vitest React UI tests (`apps/web/src/__tests__/App.test.tsx`), and Playwright Chromium E2E tests (`e2e/google-drive.spec.ts`).
- **Live Google Cloud Execution Status:** Because no real Google Cloud OAuth `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` credentials are present in local `.env`, live round-trips against `accounts.google.com` and `www.googleapis.com` were **not** executed in this environment; verify against a live Google Cloud OAuth client once credentials and HTTPS callback URLs are provisioned.
