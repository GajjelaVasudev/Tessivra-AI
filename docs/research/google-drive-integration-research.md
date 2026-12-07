# Google Drive Integration Research

## 1. Metadata & Verification Scope

| Attribute | Reference / Finding |
| --- | --- |
| Primary Official Specification | Google Drive API v3 (`developers.google.com/workspace/drive/api`) — **Documented Provider Behavior** |
| OSS Polling & Rate-Limit Reference | `https://github.com/onyx-dot-app/onyx` (`133e9590d`, MIT Expat outside `ee/`) — **Verified in Source** |
| OSS Export & Permissions Reference | `https://github.com/airbytehq/airbyte` (`a90a2cf82`, Elastic License 2.0 — **study/reimplement design ONLY**) — **Verified in Source** |
| OSS Webhook Trigger Reference | `https://github.com/n8n-io/n8n` (`317af5e30`, Sustainable Use License — **study/reimplement design ONLY**) — **Verified in Source** |
| Local Prototype Reference | `https://github.com/lockstep-team-agent/lockstep` (`372d6c84c`, Apache-2.0, `GDocsConnector.ts`) — **Verified in Source** |
| Tessivra Ingest Constraints | `ALLOWED_DOCUMENT_MIME_TYPES` (`pdf`, `docx`, `text/plain`), `sizeBytes <= 20971520` (20 MiB) (`apps/api/src/db/schema.ts`) |

---

## 2. Authentication, OAuth Scopes & Verification Trade-Offs

| Option | Scopes | Capabilities & Access Model | Trade-Offs & Google Verification Burden |
| --- | --- | --- | --- |
| **User OAuth + Restricted Org Read** | `https://www.googleapis.com/auth/drive.readonly` + `drive.metadata.readonly` | Full read access to user's My Drive + Shared Drives they belong to; supports org-wide incremental `changes.list` & `changes.watch` | **Restricted Scope:** Requires Google OAuth app verification and likely an annual **CASA Tier 2/3 security assessment** for third-party multi-tenant SaaS before removing test-user caps. |
| **User OAuth + Picker Non-Restricted** | `https://www.googleapis.com/auth/drive.file` (+ optional `drive.metadata.readonly`) | User explicitly selects specific policy/SOP folders or files via Google Picker UI; access granted only to chosen files/folders | **Non-Restricted (`drive.file`):** Fastest path to production SaaS launch with minimal CASA scope; tradeoff is users must select/share folders explicitly in UI and new files outside selected folders are invisible. |
| **Google Workspace Service Account (DWD)** | Domain-Wide Delegation impersonating Workspace admin (`useDomainAdminAccess=true`) | Org-wide Shared Drive + user Drive indexing + Admin SDK Directory API group expansion (`onyx` & `airbyte` pattern) | Enterprise-only (requires Google Workspace Super Admin pasting JSON private key + delegating client ID). High blast radius if key leaks; unnecessary for SMB/mid-market MVP. |

**Tessivra Recommendation (Proposed Phased Auth):**
- **MVP / Commercial SaaS Default:** Support **OAuth 2.0 + PKCE (`offline` access for refresh tokens)** starting with **`drive.file` (Google Picker folder/file grant) for fast friction-free onboarding**, with an optional **`drive.readonly` upgrade track** once Google OAuth + CASA verification completes.
- **Enterprise Add-On (Future):** Support Domain-Wide Delegation / Shared Drive organizer service accounts ONLY with per-org KMS/envelope-encrypted credentials and explicit Drive allow-lists.

---

## 3. Change Detection Internals: Push Notifications (`changes.watch`) + Delta Cursors (`changes.list`)

A major finding from auditing Onyx (`133e9590d`) is that **Onyx does NOT use Drive push notifications (`changes.watch`) or incremental `changes.list` cursors**:
- Verified in `backend/onyx/connectors/google_drive/connector.py` & `parallel_listing.py`: Onyx implements `ParallelDriveLister` with `DriveListingState` (`file_list_start`..`file_list_end` timestamp shards) polling `files.list` by `modifiedTime`. It even notes in source comments that time-based `poll_source` misses deletions (`file deletion, file moving out of shared drive`).
- Verified in n8n (`GoogleDriveTrigger.node.ts` @ `317af5e30`): n8n polls `files.list` with `createdTime` / `modifiedTime` inside trigger intervals.

**Official Google Drive API v3 Push + Delta Design (Documented & Proposed for Tessivra):**

```
1. Initial Backfill & Baseline Cursor
   GET /drive/v3/changes/getStartPageToken?supportsAllDrives=true [&driveId=...]
   └── Store startPageToken in integration_cursors (never expires when unused)
   └── Run bounded files.list (trashed=false, scoped folders/Shared Drives) -> ingest initial baseline

2. Register Webhook Watch Channel
   POST /drive/v3/changes/watch?pageToken=<cursor>&supportsAllDrives=true
   Body: { id: uuid, type: "web_hook", address: "https://.../api/integrations/google-drive/webhook",
           token: HMAC(secret, connectionId), expiration: now + 6 days }
   └── Store channel_id, resource_id, expiration_at in integration_channels

3. Runtime Change Notification (Empty Notification Ping)
   Google POSTs webhook with headers:
     X-Goog-Channel-ID, X-Goog-Resource-ID, X-Goog-Channel-Token, X-Goog-Resource-State
   ├── CRITICAL: Payload body is EMPTY! Drive pings say "something changed", never WHICH file.
   ├── Webhook verifies token/channel_id -> returns 200 OK immediately -> writes integration_events + enqueues pg-boss sync job (coalesced per connectionId).
   └── Worker runs GET /drive/v3/changes?pageToken=<cursor>&includeItemsFromAllDrives=true&supportsAllDrives=true&fields=...
       ├── Pages through nextPageToken -> arrives at newStartPageToken -> commits atomically AFTER enqueuing changed items.

4. Mandatory Scheduled Safeguards (pg-boss cron)
   ├── Watch Renewal Job (every 12–24h): Drive watch channels expire (~7 days max, no auto-renew). Re-call changes.watch before expiration_at & call channels.stop on old resourceId.
   ├── 410 Gone Recovery: If changes.list returns HTTP 410 (expired/invalid pageToken), mark connection for targeted folder resync via files.list + fetch fresh getStartPageToken.
   └── Periodic Reconciliation Poll (daily): Lightweight safety net catching missed channel deliveries or permission drops.
```

> [!IMPORTANT]
> **Always inspect `X-Goog-Resource-State`:** The initial `changes.watch` call immediately triggers a `"sync"` verification POST from Google. Acknowledge `200 OK` without treating `"sync"` as a delta burst, then process `"change"` / `"update"` / `"trash"` pings.

---

## 4. Export Formats, Revisions, Shared Drives, Deletions & ACLs

### 4.1 Native Workspace Files vs. Binary Files & The 10 MB Export Cap

| Drive MIME Type | Content Characteristics | Recommended Tessivra Retrieval Strategy | Schema Alignment (`apps/api/src/db/schema.ts`) |
| --- | --- | --- | --- |
| `application/vnd.google-apps.document` (Google Docs) | Native Workspace doc (`size` metadata is absent/0) | `files.export` -> `application/vnd.openxmlformats-officedocument.wordprocessingml.document` (**`.docx`** preserves headings, tables, lists for **Docling**!) or fallback `text/plain` | **Directly matches `ALLOWED_DOCUMENT_MIME_TYPES`** (`...wordprocessingml.document`)! |
| `application/vnd.google-apps.spreadsheet` (Sheets) | Native spreadsheet | `files.export` -> `application/pdf` or `.xlsx` / CSV->`text/plain` summary (structured row extraction) | PDF / `text/plain` matches `ALLOWED_DOCUMENT_MIME_TYPES` |
| `application/vnd.google-apps.presentation` (Slides) | Native slide deck | `files.export` -> `application/pdf` (page-anchored slide PDF preserves exact `pageNo` & `pdf_bbox`!) | `application/pdf` matches `ALLOWED_DOCUMENT_MIME_TYPES` |
| Binary PDF / DOCX / TXT | Uploaded blobs (`files.get?alt=media`) | Download binary stream directly, verify SHA-256 `contentHash` (`documents_content_hash_chk`) and `sizeBytes <= 20971520` | Matches existing pipeline cleanly |
| `application/vnd.google-apps.shortcut` | Shortcut pointer | Resolve `shortcutDetails.targetId` once (prevent cycles) or skip if target outside allow-listed scope | Deduplicate via target `fileId` |

**10 MB `files.export` Limit (Verified in Google Drive API docs & Airbyte `stream_reader.py`):**
- Google Drive's `files.export` enforces a hard **10 MB exported output limit**, returning HTTP `403` (`exportSizeLimitExceeded`) on oversized native Docs/Slides.
- **Mitigation:** Catch `exportSizeLimitExceeded`, attempt `text/plain` export fallback (much smaller than rendered PDF/DOCX) OR `exportLinks` if available, else record an explicit `integration_sync_items` warning (`export_size_limit_exceeded`) rather than silently dropping or retrying endlessly.

### 4.2 Content Hash & Version Linking (`logical_documents`)

- Binary Drive files provide `md5Checksum` / `sha256Checksum` + `version` / `headRevisionId` (`revisions.list` where permitted). Native Google Docs lack a static `md5Checksum` until exported; therefore, Tessivra should compute SHA-256 on the **exported normalized bytes** and compare against the previous `documents.contentHash` linked to that external `driveFileId`.
- If unchanged (e.g., Drive permission tweak or metadata-only touch), update `integration_documents` metadata **without** creating a duplicate `documents` version or triggering Gemini extraction!
- If hash changed, create `documents` `versionNumber = N + 1` with `previousVersionId` pointing to `N`, update `logical_documents.currentDocumentId`, and enqueue `ingest.parse` -> extraction -> `analyze.policy-change` (`N` vs. `N + 1`).

### 4.3 Shared Drives, Deletions & ACL Handling

- **Shared Drives:** Every `files.list`, `files.get`, `changes.list`, and `changes.watch` call MUST pass `supportsAllDrives=true` and `includeItemsFromAllDrives=true` (and `useDomainAdminAccess=true` only when impersonating domain admin).
- **Trashed & Removed Files (`change.removed === true` or `file.trashed === true`):**
  - `changes.list` returns `removed: true` when access is revoked or a file is permanently deleted, and `file.trashed: true` when moved to Trash.
  - **Tessivra Governance Rule:** Do NOT physically delete historical `documents`, `claims`, or `impact_findings`! Instead mark `integration_documents.syncStatus = "removed"` / `"trashed"`, archive or annotate the linked document lifecycle state cleanly, and optionally surface a governance notice if an authoritative policy was trashed without a superseding version.
- **ACLs & Fail-Closed Retrieval Security (Verified in Onyx `ExternalAccess.empty()` & Airbyte `stream_permissions_reader.py`):**
  - Fetch `permissions` metadata (`id`, `type`, `role`, `emailAddress`, `domain`) alongside file metadata so future multi-user search respects external Drive visibility (`domainWithLink`, group emails, explicit users).
  - Following Onyx's `backend/onyx/access/models.py` invariant: **if permissions lookup fails or returns >5,000 ACL entries without expansion, default fail-closed (`[]` / admin-only review)** rather than making a restricted HR/compensation file org-public.

---

## 5. Rate Limiting, Quotas & Fault Tolerance Patterns

Verified in Onyx `backend/onyx/connectors/google_drive/quota.py` & `test_drive_docs_rate_limit.py`:
- Drive enforces per-user and per-project QPS quotas, returning HTTP `429` (`rateLimitExceeded`) or `403` (`userRateLimitExceeded`).
- **Key Onyx Pattern to Adopt:** Track global token-bucket / adaptive concurrency limiter **separate from per-item permanent failures**, respect `Retry-After` headers with exponential backoff + jitter (`quota.py`), and **never degrade a connection's stored cursor (`pageToken`) or silently mark a failed `429` fetch as synced**.
- **Workspace Folder Allow-List & Cost Guardrail:** Before downloading/exporting in `pg-boss`, enforce explicit user/admin-configured Drive/folder allow-lists + MIME allow-lists + max size cap (`<= 20 MiB`) so random shared folders, massive videos, or ZIP archives never trigger Docling timeouts or runaway Gemini extraction spend.
