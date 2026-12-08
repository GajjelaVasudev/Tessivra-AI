# Tessivra AI — M0 Integration Foundation, Authentication & Multi-Tenant Security

> **Status:** Implemented (Milestone M0)  
> **Scope:** Better Auth + Organization RBAC, PostgreSQL Row-Level Security (`tessivra_app`), AES-256-GCM Credential Vault, Normalized Integration Event Inbox, `pg-boss` Integration Worker Framework, Google Drive Readiness Adapter, and `/api/integrations` API + UI.

---

## 1. Authentication, Sessions & Organization RBAC (`0010`)

Tessivra AI uses **Better Auth** (`better-auth` + `@better-auth/drizzle-adapter` + `organization()` plugin) mounted directly inside the Express API (`apps/api/src/app.ts`) before `express.json()` via `toNodeHandler(auth)`:

- **Identity & Auth Tables (`apps/api/src/db/auth-schema.ts`):** `user`, `session`, `account`, `verification`, `organization`, `member`, `invitation`.
- **Session Context (`GET /api/session/context`):** Resolves the authenticated session cookie, returns the active user, organization memberships, resolved role & granted RBAC matrix (`listGrantedPermissions`), and active `organizationId` (supporting explicit `X-Organization-Id` overrides validated strictly against `member` rows).
- **Five Hierarchical Organization Roles (`apps/api/src/auth/permissions.ts`):**
  - `owner`: Full organization & billing administration plus `document`, `claim`, `change`, `knowledge`, `integration` permissions (`read`, `manage`, `sync`, `review`, `delete`).
  - `admin`: Member management and all `document`, `claim`, `change`, `knowledge`, `integration` permissions.
  - `reviewer`: Can read integrations (`integration:read`), upload documents (`document:write`), analyze policy changes, and approve/reject claims, findings, and relationships (`claim:review`, `change:review`, `knowledge:review`).
  - `member`: Can upload documents, run change analysis, and manage knowledge (`document:write`, `change:analyze`, `knowledge:write`), with read-only access to claims and integrations.
  - `viewer`: Strictly read-only (`read` across all resources).
- **Anti-Spoofing Enforcement (`apps/api/src/middleware/auth.ts`):**
  - Route handlers derive `organizationId` strictly from the verified membership check (`req.authContext.organizationId`) and derive `reviewer` identity strictly from `req.authContext.user` (`email` / `name` / `id`), ignoring caller-supplied `reviewer` or `organizationId` payloads.

---

## 2. Multi-Tenant Isolation & PostgreSQL Row-Level Security

Application `WHERE organization_id = $1` predicates are paired with **mandatory database-level Row-Level Security** across all 18 domain tables (`0010_m0_auth_rls_tenancy.sql`) and all 6 integration control-plane tables (`0011_m0_integration_foundation.sql`):

- **Non-Superuser App Role (`tessivra_app`):**
  - Created with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS` and granted table/sequence privileges in `0010` and `0011`.
  - Every HTTP request with an authenticated organization context executes via `runWithTenantTransaction` (`apps/api/src/db/tenant-context.ts`), running:
    1. `SELECT set_config('role', 'tessivra_app', true)`
    2. `SELECT set_config('app.org_id', $organizationId, true)`
  - Every `pg-boss` worker unit uses `runWithTenantScope(db, organizationId, ...)` paired with `createTenantAwareDatabaseProxy(db)`, which binds transaction-local `tessivra_app` + `app.org_id` cleanly on every `.transaction()` without holding PostgreSQL locks open during external HTTP calls (Docling, Gemini, future connectors).
- **Fail-Closed RLS Policy:** Every tenant table enforces `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` using `organization_id = NULLIF(current_setting('app.org_id', true), '')` (`NULL` evaluates to `false`, yielding zero rows when unset).
- **Optional Dedicated App Runtime Pool (`DATABASE_APP_URL`):** Operators running migrations under a privileged role (`DATABASE_URL`) can supply a separate least-privilege `DATABASE_APP_URL` for runtime queries, while transaction-local `set_config('role', 'tessivra_app', true)` enforces non-bypassable RLS even on local single-URL Docker setups.
- **Tenant-Scoped Uniqueness & Foreign Keys:**
  - `documents_org_content_hash_uq` replaces the legacy global `documents_content_hash_uq`, allowing two tenants to upload identical files without cross-tenant collision or leakage.
  - Child integration tables (`integration_credentials`, `integration_sync_runs`, `integration_checkpoints`, `integration_events`, `external_resource_mappings`) carry composite foreign keys referencing `integration_connections(organization_id, id)`.
- **Legacy `"default"` Development Data Policy:** Pre-M0 seeded/evaluated rows (`4` documents and `34` `logical_documents` in the local development database) are intentionally preserved under `organization_id = 'default'` (matching `logical_documents.organization_id` backfilled from `documents.organization_id` in `0010`). SQL `DEFAULT 'default'` clauses are dropped for new inserts, preventing silent fallback to `'default'` on any new API/worker write.

---

## 3. Integration Control-Plane Schema & Normalized Event Flow (`0011`)

Migration `0011_m0_integration_foundation.sql` introduces six RLS-enforced control-plane tables:

1. `integration_connections`: Connector configuration (`connector_type`, `connection_name`, `external_account_id`, `status`, `granted_scopes`, `config_json`, `last_sync_at`, `last_error_code`, redacted `last_error_message`).
2. `integration_credentials`: Ciphertext envelopes (`encrypted_payload`, `encryption_key_id`, `encryption_version`, `token_expires_at`, `revoked_at`, `rotated_at`), never exposed via HTTP routes or diagnostics.
3. `integration_sync_runs`: Execution audit trail (`sync_mode`, `status`, `items_seen`, `items_ingested`, `items_unchanged`, `items_failed`, error category) guarded by partial unique index `integration_sync_runs_active_conn_uq` (`WHERE status IN ('queued', 'running')`) preventing concurrent conflicting syncs per connection.
4. `integration_checkpoints`: Cursor/watermark persistence (`scope_key`, `checkpoint_type`, `cursor_state`, webhook channel metadata + `webhook_token_hash`).
5. `integration_events`: Normalized inbox (`external_event_id`, `event_type`, `source_revision`, `source_occurred_at`, sanitized `verified_metadata`, `coalesce_key`, `status`, `retry_count`, `next_retry_at`, `last_error_message`) deduplicated via unique index `(connection_id, external_event_id)`.
6. `external_resource_mappings`: Links `external_resource_id` -> `logical_document_id` / `document_id`, storing `external_revision`, `sync_state` (`active | deleted | access_lost | excluded`), and normalized `acl_snapshot`.

---

## 4. Credential Encryption, Key Rotation & Input Security

- **Authenticated Envelope (`apps/api/src/integrations/credentials.ts`):**
  - `CredentialVault` encrypts JSON secret payloads using `AES-256-GCM` (`tessivra-enc:v1:<keyId>:<iv_b64>:<tag_b64>:<ciphertext_b64>`).
  - Additional Authenticated Data (`AAD`) binds `${organizationId}:${connectionId}:${authType}`, preventing ciphertext transplant across tenants, connections, or auth schemes.
  - Supports active key selection (`INTEGRATION_ACTIVE_KEY_ID`, `INTEGRATION_ENCRYPTION_KEY`) and zero-downtime key-ring decryption (`INTEGRATION_ENCRYPTION_KEYS_JSON`) plus `reencryptEnvelope(...)` for key rotation.
  - **Production KMS Strategy:** Single-node/dev runs source 32-byte keys from environment secrets; multi-node production deployments should wrap per-tenant Data Encryption Keys (DEKs) using GCP Cloud KMS or AWS KMS Key Encryption Keys (KEKs).
- **SSRF & Diagnostic Redaction (`apps/api/src/integrations/security.ts`, `credentials.ts`):**
  - `validateExternalResourceUrl` rejects private IPv4/IPv6 ranges, loopback, link-local metadata endpoints (`169.254.169.254`), `.internal`/`.local` hostnames, embedded credentials, and disallowed protocols.
  - `redactSecretText` and `redactSensitiveObject` scrub Bearer tokens, encrypted envelopes, and sensitive keys (`access_token`, `refresh_token`, `client_secret`, etc.) before writing errors to DB or logs.
  - `sanitizeExternalText` strips control characters before persistence.

---

## 5. `pg-boss` Integration Worker, Checkpointing & Retry/DLQ (`ingest.integration`)

Implemented in `apps/api/src/jobs/integration-queue.ts`, `apps/api/src/jobs/integration-worker.ts`, and `apps/api/src/services/integration-service.ts`:

- Enforces singleton throttling (`buildIntegrationSingletonKey`) across all 7 integration job types (`connection_validation`, `initial_sync`, `incremental_sync`, `event_processing`, `resource_retrieval`, `permission_sync`, `failed_job_recovery`).
- Transitions connections through explicit states (`pending`, `active`, `paused`, `error`, `suspended`, `revoked`, `disconnected`) and cancels queued/running execution cleanly on `disconnect`.
- Skips unchanged resources by `contentHash`, routes changed resources into the existing `documentService` -> parse -> extract -> knowledge pipeline, fails closed on unreadable ACLs, records partial failures (`partial_failure`), applies backoff retries, and moves exhausted events to `dead_lettered`.

---

## 6. Google Drive M0 -> M1 Readiness & OAuth Scope Trade-Offs

Registered in `apps/api/src/integrations/descriptors/google-drive.ts` (`ConnectorRegistry` id `google_drive`, `implementedInRuntime: false`):

- **Validated Configuration (`GoogleDriveConfigSchema`):** `oauthScopeProfile` (`drive.file` default | `drive.readonly`), `includeSharedDrives`, `sharedDriveIds`, `folderAllowList`, `exportFormats` (`googleDoc`: `docx | pdf | txt`, `googleSlides`: `pdf`), and SSRF-validated `watchCallbackUrl`.
- **OAuth Verification Trade-Off:**
  - **`drive.file` (Recommended MVP Default):** Non-restricted Google OAuth scope; users explicitly select policy folders/documents via picker without granting unrestricted domain-wide read access. Avoids restricted-scope verification delays.
  - **`drive.readonly` (Enterprise / Full-Org Discovery):** Restricted Google OAuth scope; requires formal Google OAuth app verification and independent CASA security assessment prior to production rollout.
- **No Live External Google Requests in M0:** Attempting a sync against `google_drive` without M1 Google OAuth credentials/adapter reports an explicit unimplemented state rather than returning synthetic Drive data.

---

## 7. M0 Architecture Decision Records (ADRs)

### ADR-M0-01: Transaction-Local `tessivra_app` Role + RLS Proxy Over Superuser Pools
- **Decision:** Enforce `SELECT set_config('role', 'tessivra_app', true)` and `SELECT set_config('app.org_id', $orgId, true)` inside `runWithTenantTransaction` and `createTenantAwareDatabaseProxy().transaction()`, enforcing `FORCE ROW LEVEL SECURITY` on all 24 tenant/integration tables while allowing optional separation of `DATABASE_URL` and `DATABASE_APP_URL`.
- **Rationale:** Docker/local superuser connections (`tessivra`) bypass RLS by default; switching role inside every transaction prevents pooled connection contamination and eliminates superuser RLS bypasses even under connection sharing.

### ADR-M0-02: Composite `(organization_id, connection_id)` FKs and Partial Active-Sync Unique Index
- **Decision:** Model all child integration tables with composite FKs to `integration_connections(organization_id, id)` and protect concurrent sync execution with partial unique index `integration_sync_runs_active_conn_uq` (`WHERE status IN ('queued', 'running')`).
- **Rationale:** Enforces tenant boundary consistency directly in PostgreSQL constraints and guarantees at most one active sync run per connection without distributed locking infrastructure.

### ADR-M0-03: Envelope-Bound `AES-256-GCM` Credential Vault with AAD Context
- **Decision:** Store encrypted credentials in `integration_credentials` using versioned envelopes (`tessivra-enc:v1:...`) with `AAD = organizationId:connectionId:authType` and multi-key lookup via `INTEGRATION_ENCRYPTION_KEYS_JSON`.
- **Rationale:** Prevents cross-tenant or cross-connection ciphertext replay at rest, supports zero-downtime key rotation, and prepares cleanly for future KMS-backed DEK wrapping.
