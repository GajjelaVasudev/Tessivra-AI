# Tessivra AI — Security & Reliability Architecture

> **Status:** Architecture Blueprint (Pre-Implementation)  
> **Scope:** Authentication, RBAC, PostgreSQL Row-Level Security, upload hardening, prompt-injection & Gemini validation defenses, secret management, audit history, rate limiting, job security, and data minimization.

---

## 1. Authentication & Authorization (Better Auth + RBAC)

- **Authentication & UUID Standardization:** `[Finalized]` **Better Auth** (`better-auth` + `@better-auth/drizzle-adapter` + `organization()` plugin) manages user registration/login, hashed passwords/OAuth, HTTP-only signed session cookies, and `session.activeOrganizationId`. Configure `advanced.database.generateId = "uuid"` (and `uuid` Drizzle PK/FK columns across `user`, `session`, `account`, `verification`, `organization`, `member`, `invitation`) so `organization.id` shares the exact native `uuid` type of every tenant table's `org_id`.
- **Role-Based Access Control (RBAC):** `[Finalized]` Organization memberships (`member.role`) map to five hierarchical roles enforced by Express middleware (`requireRole()`):
  - **`owner`:** Billing/org deletion, member/role management, all admin/reviewer/editor capabilities.
  - **`admin`:** Invite/remove members, configure org retention/settings, manage MCP tokens.
  - **`reviewer`:** Approve/ratify claims, resolve/dismiss contradictions, confirm/reject `kg_edges`, acknowledge impacts.
  - **`editor`:** Upload documents and new versions, edit metadata, propose manual claims/edges.
  - **`viewer`:** Read-only access to documents, claims, evidence, graph, impacts, and audit trail.

---

## 2. Authentication Bootstrap & Multi-Tenant RLS Isolation `[Finalized]`

Application-layer `WHERE org_id = $1` filters are treated as **secondary**; primary isolation is enforced by PostgreSQL Row-Level Security (adapted from Lockstep's `withOrg` pattern).

### 2.1 Database Role Permissions Required for `SET LOCAL ROLE tessivra_app`
PostgreSQL only permits `SET LOCAL ROLE tessivra_app` when the connection-pool login role is an explicit member of `tessivra_app`:
1. **`tessivra_migrator`** *(offline DDL only)*: Owns all tables, triggers, indexes, and RLS policies. Never used by API or Worker processes.
2. **`tessivra_app`** *(`NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`)*: Not the table owner. Holds `USAGE` on `public` and scoped `SELECT`/`INSERT` (plus `UPDATE` only on mutable projection tables) on tenant domain tables, forcing PostgreSQL to evaluate `FORCE ROW LEVEL SECURITY` on every query.
3. **`tessivra_connector`** *(`LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`, `GRANT tessivra_app TO tessivra_connector`)*: Used by the Node.js connection pool. Holds minimal grants on Better Auth auth/membership bootstrap tables (and `pgboss.*` for Worker) and **zero direct privileges on tenant domain tables**. Because `NOINHERIT` is active, tenant domain tables are inaccessible until `SET LOCAL ROLE tessivra_app` runs inside `withOrgContext()`.

### 2.2 Exact 6-Step Auth Bootstrap & Tenant Context Sequence
1. **Validate Better Auth session:** API middleware verifies the HTTP-only signed session cookie via `auth.api.getSession({ headers })` (running as `tessivra_connector` against `sessions`/`users`). Returns `401` if absent/expired.
2. **Resolve active organization:** Read `session.activeOrganizationId` (or validated route org identifier); return `403`/`400` if no active organization is selected.
3. **Verify current membership and role inside transaction-local bootstrap context (`withAuthUserContext`):**
   ```typescript
   // Sets app.current_user_id transaction-locally (is_local = true) so pooled connections never retain user state
   const membership = await db.transaction(async (tx) => {
     await tx.execute(sql`SELECT set_config('app.current_user_id', ${verifiedSession.user.id}, true)`);
     return tx.query.memberships.findFirst({
       where: and(
         eq(memberships.userId, verifiedSession.user.id),
         eq(memberships.organizationId, activeOrganizationId),
       ),
     });
   }); // Commit/rollback automatically clears app.current_user_id
   ```
   - Executed as **`tessivra_connector`** under `ENABLE` + `FORCE ROW LEVEL SECURITY` using the read-only `membership_self_bootstrap` policy (`FOR SELECT TO tessivra_connector USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid)`).
   - If the user is no longer a member (returns `null`), reject with `403` **before** ever entering `withOrgContext()`. Assert RBAC via `requireRole(membership.role)` (`owner | admin | reviewer | editor | viewer`).
4. **Establish tenant context inside a transaction:** Open `await db.transaction(async (tx) => { ... })` (`withOrgContext(activeOrganizationId, fn)`).
5. **Switch role and run tenant-scoped operations:**
   ```typescript
   await db.transaction(async (tx) => {
     await tx.execute(sql`SET LOCAL ROLE tessivra_app`);
     await tx.execute(sql`SELECT set_config('app.current_org_id', ${orgId}, true)`);
     return fn(tx);
   });
   ```
   - Every tenant domain table enables `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` scoped `TO tessivra_app`:
     `org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid`.
   - If `app.current_org_id` is unset or empty, `NULLIF` returns `NULL`, evaluating to `UNKNOWN` (fail-closed zero rows).
6. **End the transaction so pooled connections never leak context:** On commit or rollback (including uncaught errors), PostgreSQL automatically resets `LOCAL ROLE` (returning the pooled connection to `tessivra_connector`) and clears both `app.current_org_id` and `app.current_user_id`.

### 2.3 Separate Bootstrap vs. Tenant-Scoped RLS Policies
- **Auth & Membership Bootstrap Policies (`tessivra_connector`):** Global identity tables (`users`, `sessions`, `accounts`, `verifications`, `organizations`) handle Better Auth login/session validation prior to setting `app.current_org_id`. `memberships` (`member`) isolates self-lookup strictly behind `membership_self_bootstrap` (`FOR SELECT TO tessivra_connector`, gated by transaction-local `app.current_user_id`). *(Verify Better Auth adapter write-paths for sign-up / invitation acceptance during implementation `[Verify at Implementation]`.)*
- **Tenant-Scoped Domain RLS Policies (`tessivra_app`):** All tenant domain tables (`documents` through `audit_events`, plus org-admin member management on `memberships`) enforce `org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid` with `FORCE ROW LEVEL SECURITY`.
- **Composite Tenant FKs & Typed Integrity:** Every child FK includes `org_id` alongside structural scope keys (`(org_id, document_id, id)`, `(org_id, claim_id, id)`, `(org_id, document_version_id, stage, id)`, `(org_id, document_version_id, parse_attempt_id, id)`, `(org_id, document_version_id, section_id)`). `approvals` and `provenance_refs` use typed nullable columns + `CHECK (num_nonnulls(...) = 1)`.
- **Vector Search Safety Under RLS (`pgvector >= 0.8.0`):** Queries run `SECURITY INVOKER` inside `withOrgContext` using `SET LOCAL hnsw.iterative_scan = 'relaxed_order'` (plus exact-scan fallback below threshold `[Verify at Implementation]`).
- **Trusted Worker Path (`pg-boss`):** Worker claims `pgboss.*` jobs as `tessivra_connector`, validates stage-specific payload `{ orgId, documentId, documentVersionId, jobGeneration, initialAttemptId, parseAttemptId?, extractAttemptId?, allowPartialInput? }`, enters `withOrgContext(job.data.orgId, ...)`, enforces stage-generic `jobGeneration` + upstream pointer fencing under `document_version_state FOR UPDATE`, allocates/reuses an `ingestion_attempts` row (`upstream_attempt_id`), and stages sections/claims/impacts under that execution's `attemptId`.
- **Cross-Tenant Blob Isolation:** Blob storage keys are prefixed `{orgId}/{sha256}`; download handlers verify the DB row under `withOrgContext()` before streaming bytes.

---

## 3. File Upload Security & Sidecar Isolation

- **Express Upload Gate:**
  - Enforce `MAX_UPLOAD_BYTES` (default `50 MiB`) at the streaming parser before buffering.
  - Sniff magic bytes (`file-type`) rather than trusting `Content-Type` or filename extension; restrict MVP formats to `pdf`, `docx`, `md`, `html`, `txt`, `png`, `jpg`, `tiff`.
  - Never pass raw user filenames to shell commands or filesystem paths; store blobs strictly by `{orgId}/{sha256}`.
- **Docling Sidecar Hardening:**
  - Bound on internal Docker network only; requires `DOCLING_INTERNAL_TOKEN`.
  - Runs as non-root user with `enable_remote_services = False`, `allow_external_plugins = False`, `DocumentLimits(max_file_size=52_428_800, max_num_pages=500)`, `document_timeout = 120.0`.
  - Inherits Docling's built-in ZIP-bomb caps (`ArchiveLimits`), XXE-disabled `lxml` (`_SAFE_XML_PARSER`), and SSRF IP validation (`docling-technical-analysis.md#L136-L142`).
  - Omit LibreOffice (`soffice`) from MVP container to eliminate macro/DDE/OLE binary surface.

---

## 4. Prompt Injection & Gemini Output Validation

Documents uploaded to an organization (including external vendor policies or customer attachments) are **untrusted data**:
1. **Structural Prompt Isolation:** Gemini requests pass system instructions in `systemInstruction` and wrap document/claim content in strict JSON/XML delimiters explicitly labeled as untrusted data, instructing the model to ignore embedded directives.
2. **Zod Schema Validation:** Every Gemini structured JSON response is parsed through strict **Zod** schemas (`max` string lengths, enum constraints, bounded arrays). Malformed outputs trigger bounded retries then mark `execution = 'error'` rather than silent partial corruption.
3. **Deterministic Grounding Gates:**
   - **Extraction:** `verbatimQuote` must match normalized text in the cited `document_section` (`Evidence` gate).
   - **Contradiction Review:** Candidates are mapped to prompt-local labels (`c1`, `c2`, `d1`) — adapted from Cognee's `build_review_prompt.py` / `accept_review.py` — and any Gemini verdict referencing an unshown label is rejected before DB write.
4. **No Auto-Binding Side Effects:** `[Finalized]` AI outputs land as `proposed` (`kg_edges` / `kg_edge_lifecycle_events`), `open` (`conflicts` / `conflict_lifecycle_events`, `impact_assessments` / `impact_lifecycle_events`), or `proposed` (`claim_lifecycle_events`) and never overwrite human-confirmed or human-rejected decisions.

---

## 5. Secrets, Audit Trail, Rate Limiting & Reliability

| Control Area | Design Decision |
| :--- | :--- |
| **Secret Management** | 12-factor environment variables validated at boot with Zod (`env.ts` fail-fast). Separate keys for `BETTER_AUTH_SECRET`, `DATABASE_URL` (`tessivra_connector`), `MIGRATION_DATABASE_URL` (`tessivra_migrator`), `GEMINI_API_KEY`, and `DOCLING_INTERNAL_TOKEN`. Never log secrets or pass `GEMINI_API_KEY` to Docling or frontend. |
| **Immutable Audit & Lifecycle History** | `audit_events`, `document_versions`, `document_sections`, `document_chunks`, `claim_versions`, `claim_lifecycle_events`, `claim_evidence`, `evidence_anchor_events`, `kg_edge_lifecycle_events`, `conflict_lifecycle_events`, `impact_lifecycle_events`, and `approvals` are protected by PostgreSQL `BEFORE UPDATE OR DELETE` triggers (`tessivra_block_mutations()`). Current state is projected via CAS under explicit transactions without mutating history. |
| **Rate Limiting** | Express middleware (per-IP + per-`orgId` sliding window) guarding auth endpoints, file uploads (e.g., 20 uploads/min/org), and search/check endpoints (e.g., 60 req/min/org). |
| **Background Job Security** | `pg-boss` runs in PostgreSQL (`pgboss` schema). Job payloads carry IDs, generation, and upstream lineage (`orgId`, `documentId`, `documentVersionId`, `jobGeneration`, `initialAttemptId`, `parseAttemptId`/`extractAttemptId`), never raw file bytes or user secrets. Canonical `singletonKey` (`"<stage>:" + documentVersionId + ":gen:" + jobGeneration`) collapses same-generation duplicates while generation + upstream fencing rejects superseded jobs and preserves `ingestion_attempts` (`pg_boss_job_id`, `error_details`) diagnostics; dead-letter queues preserve exhausted jobs. |
| **Logging & Data Minimization** | Structured JSON logs (`pino`) redact `Authorization`, cookies, signed URLs, and raw document bodies/prompts in production. Error responses return typed error codes without stack traces or internal SQL details. |
