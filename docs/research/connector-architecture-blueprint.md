# Tessivra Integration Connector Architecture Blueprint

> [!NOTE]
> **Classification:** This document defines **Proposed Tessivra Target Architecture** synthesized from verified source inspection of `onyx-dot-app/onyx` (`133e9590d`), `lockstep-team-agent/lockstep` (`372d6c84c`), `modelcontextprotocol/typescript-sdk` (`5ee54ee30`), and Tessivra's existing PostgreSQL/Drizzle/pg-boss codebase (`apps/api/src/db/schema.ts`, `apps/api/src/jobs/`). TypeScript interfaces and SQL/Drizzle schemas below are **architecture design specifications only**—no application code has been modified.

---

## 1. Core Design Principles & Boundary with Existing Tessivra Pipeline

Tessivra AI is an Organizational Change Impact Intelligence platform, not a generic file sync mirror. External connectors feed **normalized, content-hashed, authority-tagged document versions and change signals** directly into Tessivra's existing ingestion, extraction, knowledge graph, and impact-review pipeline:

```
External App (Google Drive / GitHub / Future Slack, Jira, Confluence, Notion)
   │  1. Webhook Ping (fast verify -> PG inbox -> 202) OR Scheduled Cursor Poll
   ▼
[pg-boss: ingest.integration-event / sync.integration-cursor]
   │  2. Token decrypt/refresh -> Fetch delta -> Filter allow-list -> Compute SHA-256
   │  3. Resolve authorityTier & stable externalKey -> Link/Create logical_documents + documents
   ├──(content unchanged)──► Update integration_documents metadata only (zero Docling/Gemini spend)
   └──(new or changed content / PR norm candidate)──►
        ▼
Existing Tessivra Pipeline (Reused Unchanged at Core):
  ingest.parse (Docling) -> ingest.extract.live / mock (Gemini)
  -> claims / claim_evidence -> knowledge_entities / knowledge_relationships
  -> analyze.policy-change (change_analyses, claim_changes, impact_findings)
  -> Human Review (claim_review_decisions, impact_review_decisions)
```

**Reused Existing Tables (Do NOT Duplicate):** `logical_documents`, `documents`, `parse_attempts`, `document_sections`, `extraction_runs`, `claims`, `claim_evidence`, `claim_review_decisions`, `ai_usage_records`, `change_analyses`, `claim_changes`, `impact_findings`, `impact_review_decisions`, `extraction_section_outcomes`, `rejected_claim_candidates`, `knowledge_entities`, `knowledge_entity_aliases`, `knowledge_relationships`.

---

## 2. Unified TypeScript Connector Contract (Adapting Onyx's Capability Split for Node/TS)

Inspired by Onyx's modular interface hierarchy (`LoadConnector`, `PollConnector`, `CheckpointedConnector`, `OAuthConnector`, `SlimConnectorWithPermSync` in `backend/onyx/connectors/interfaces.py`) and Lockstep's clean TS `SourceConnector` (`packages/ingest/src/connectors/SourceConnector.ts`), Tessivra adopts **interface segregation without deep class inheritance**:

```typescript
export type IntegrationProvider = "google_drive" | "github";

export type SourceAuthorityTier =
  | "regulatory_external"     // Acts, regulations, official guidelines
  | "authoritative_policy"    // Canonical internal policies / merged docs on main
  | "sop_procedure"           // Approved runbooks, SOPs, playbooks
  | "proposed_change"         // Open PR diffs, draft review requests
  | "operational_norm"        // Recurring PR review feedback (needs >= 3 occurrences, >= 2 PRs)
  | "discussion_signal";      // Issues, tickets, chat discussions

export interface ConnectorContext {
  organizationId: string;
  connectionId: string;
  correlationId: string;
  decryptedCredentials: DecryptedProviderCredentials; // Never logged or serialized to Gemini
  scopeConfig: IntegrationScopeConfig;
}

export interface NormalizedIntegrationItem {
  provider: IntegrationProvider;
  externalObjectId: string;        // Drive fileId or GitHub repoId:path
  externalVersionId: string | null;// Drive headRevisionId/version or Git commit SHA / PR #
  canonicalUri: string;
  title: string;
  filename: string;
  mimeType: "application/pdf" | "application/vnd.openxmlformats-officedocument.wordprocessingml.document" | "text/plain" | "text/markdown";
  contentBytes?: Buffer;           // Omitted on tombstone ("trashed" | "deleted")
  contentHash?: string;            // SHA-256 of normalized bytes
  syncAction: "upsert" | "trashed" | "deleted" | "candidate_signal";
  authorityTier: SourceAuthorityTier;
  suggestedCategory: string;       // Maps to Tessivra DOCUMENT_CATEGORIES
  aclPrincipalIds: string[];       // Fail-closed: empty => admin/owner-only until expanded
  occurredAt: Date;
  provenanceMetadata: Record<string, unknown>; // Author, branch, PR number, folder path
}

export interface NormalizedIntegrationEvent {
  provider: IntegrationProvider;
  connectionId: string;
  externalEventKey: string;        // e.g. "delivery:<uuid>" or "channel:<id>:<resourceVersion>"
  coalesceKey?: string;            // e.g. "pr:owner/repo#42" or "drive-delta:<connectionId>"
  eventType: string;
  receivedAt: Date;
  rawHeadersMetadata: Record<string, string>;
  payload: Record<string, unknown>;
}

export interface IntegrationConnector {
  readonly provider: IntegrationProvider;
  validateConnection(ctx: ConnectorContext): Promise<{ ok: boolean; displayName: string; warnings: string[] }>;
  normalizeWebhook?(headers: Headers, rawBody: Buffer, connectionSecret: string): Promise<NormalizedIntegrationEvent | null>;
  syncIncremental(ctx: ConnectorContext, cursor: Record<string, unknown> | null): Promise<{
    items: NormalizedIntegrationItem[];
    nextCursor: Record<string, unknown>;
    hasMore: boolean;
  }>;
  refreshAccess?(credentials: DecryptedProviderCredentials): Promise<DecryptedProviderCredentials | null>;
  renewWatchChannel?(ctx: ConnectorContext, existingChannel: WatchChannelRecord): Promise<WatchChannelRecord | null>;
}
```

### 12-Step Integration Lifecycle

1. **Discover & Configure:** Admin picks provider (GitHub App / Google Drive OAuth) in Tessivra Settings.
2. **Authorize (OAuth / App Install):** PKCE OAuth (`state` nonce + CSRF check) or GitHub App install callback binds `externalAccountId` (`installation_id` / Drive `sub`) -> authenticated Tessivra `organizationId`.
3. **Encrypt & Persist Credential:** Seal refresh token / private config with envelope encryption (`AES-256-GCM` + versioned KMS key ID) into `integration_secrets` before committing `integration_connections`.
4. **Scope Selection:** Admin selects allow-listed repositories/paths (`docs/**`, `policies/*.md`) or Drive folders/Shared Drives (`drive.file` Picker IDs).
5. **Validate & Capture Baseline Cursor:** Verify live API connectivity; fetch initial `startPageToken` (Drive) or default branch HEAD SHA (GitHub).
6. **Initial Seed Backfill (`pg-boss`):** Paginated, rate-limited ingestion of existing allow-listed docs into `logical_documents` / `documents` (`contentHash` deduped).
7. **Watch Channel / Webhook Activation:** Register webhook verification or Drive `changes.watch` (`expiration_at <= 6 days`).
8. **Inbound Event Capture (`< 50ms`):** Verify signature/token on raw body -> `INSERT ... ON CONFLICT DO NOTHING` into `integration_events` -> enqueue `ingest.integration-event` -> return `202` / `200`.
9. **Burst Coalescing & Delta Fetch:** Before/while claiming inbox events, supersede stale queued drafts on the same `coalesceKey` (Onyx `superseded_by_newer_events` pattern); fetch only deltas/blobs under adaptive concurrency limiters.
10. **Knowledge & Change Promotion:** Map `externalObjectId` -> `logicalDocumentId`. Compare `contentHash`; if changed, insert new `documents` version + trigger `ingest.parse` -> extraction -> `analyze.policy-change`. Non-authoritative signals (`operational_norm`) aggregate silently until hitting recurrence gate (`>= 3` occurrences, `>= 2` PRs), creating a **proposed candidate** instead of an auto-approved rule.
11. **Scheduled Renewal & Reconciliation:** `pg-boss` schedules watch renewal (`12–24h` before Drive expiry), stale `410` cursor recovery, and daily lightweight diff audit.
12. **Suspension, Deletion & Token Revocation:** Handle `installation.deleted/suspend`, Drive revoked refresh tokens (`invalid_grant`), or admin disconnect by disabling connection, stopping watch channels, zeroing active secrets, and preserving full audit history.

---

## 3. Minimal Postgres / Drizzle Control-Plane Schema

Add 6 tightly bounded control-plane tables alongside Tessivra's existing schema (`apps/api/src/db/schema.ts`), plus **two small prerequisite schema extensions** on existing tables noted below:

| New Table | Purpose | Primary Keys / Foreign Keys / Unique Constraints | Indexes, Org Scoping & Retention |
| --- | --- | --- | --- |
| **`integration_connections`** | Connection record per provider install/grant | `id` UUID PK; `organization_id` TEXT NOT NULL; `secret_id` UUID FK -> `integration_secrets.id`; **UQ** `(organization_id, provider, external_account_id)` | Index `(organization_id, status)`. Keeps historical connections (`status = 'disconnected'`) for audit provenance. |
| **`integration_secrets`** | KMS envelope-encrypted OAuth tokens / webhook secrets | `id` UUID PK; `organization_id` TEXT NOT NULL; `ciphertext` BYTEA NOT NULL; `iv` BYTEA; `auth_tag` BYTEA; `key_version` TEXT; `token_expires_at` TIMESTAMPTZ | Never joined into general read queries or returned by API/MCP DTOs. Zeroized (`revoked_at`, blank ciphertext) on disconnect. |
| **`integration_cursors`** | Checkpoint cursor & lease state per connection/scope | `id` UUID PK; `connection_id` UUID FK -> `integration_connections.id` ON DELETE CASCADE; `scope_key` TEXT (`drive:<id>` or `repo:<owner/name>`); `cursor_json` JSONB; **UQ** `(connection_id, scope_key)` | Includes `last_synced_at`, `active_lease_owner`, `lease_expires_at` (`410` reset audit counter). |
| **`integration_channels`** | Active provider webhook/watch registrations (Drive `changes.watch`) | `id` UUID PK; `connection_id` UUID FK; `channel_id` TEXT UQ; `resource_id` TEXT; `token_hash` TEXT; `expiration_at` TIMESTAMPTZ; `status` TEXT | Index `(status, expiration_at)` for `pg-boss` cron renewal queries. |
| **`integration_events`** | Durable transactional webhook/event inbox (Onyx `ConnectorEventInbox` pattern) | `id` UUID PK; `organization_id` TEXT NOT NULL; `connection_id` UUID FK; `external_event_key` TEXT; `coalesce_key` TEXT; `status` (`queued`, `processing`, `succeeded`, `superseded`, `dead_lettered`); `attempts` INT; `available_at` TIMESTAMPTZ; **UQ** `(connection_id, external_event_key)` | Index `(connection_id, status, available_at)`, partial index on `coalesce_key WHERE status = 'queued'`. Payload TTL cleanup (30–90 days) after terminal state while retaining metadata log. |
| **`integration_documents`** | External source identity <-> Tessivra `logical_documents` / `documents` mapping | `id` UUID PK; `organization_id` TEXT NOT NULL; `connection_id` UUID FK; `external_object_id` TEXT; `external_version_id` TEXT; `logical_document_id` UUID FK -> `logical_documents.id`; `latest_document_id` UUID FK -> `documents.id`; `authority_tier` TEXT; `sync_status` (`active`, `trashed`, `removed`); `acl_principals` JSONB; **UQ** `(connection_id, external_object_id)` | Index `(organization_id, logical_document_id)`. Enables O(1) resolution from Drive `fileId` or GitHub `repo:path` to version chain (`previous_version_id`). |

### Mandatory Adjustments to Existing Tessivra Schema (Observed from `apps/api/src/db/schema.ts`)

1. **Tenant-Scope `content_hash` & `logical_documents`:** Currently `documents_content_hash_uq` (`schema.ts` line 334) is globally unique across all tenants, and `logical_documents` (line 282) lacks `organization_id`. Multi-tenant connectors require `logical_documents.organization_id` + composite `uniqueIndex(organizationId, contentHash)` + RLS policies before onboarding >1 customer org.
2. **Support Markdown (`text/markdown`):** Currently `documents_mime_type_chk` (`schema.ts` lines 344–347) strictly restricts `mime_type` to `application/pdf`, `...wordprocessingml.document`, and `text/plain`. GitHub integration requires adding `text/markdown` (or explicit Markdown normalization prior to storage).

---

## 4. Security Architecture (Defense in Depth)

- **Tenant Isolation & RLS:** Every API, webhook, MCP, and `pg-boss` worker transaction sets Postgres session context (`SET LOCAL app.org_id = ...`) enforced by RLS once Better Auth lands. Webhook handlers NEVER trust client-supplied `organizationId` headers; they derive `organizationId` solely from verified HMAC/token + `integration_connections`.
- **Credential Hygiene:** Tokens stored exclusively in `integration_secrets` encrypted with per-record DEK wrapped by environment/KMS KEK (`AES-256-GCM`). Logs redact `Authorization`, `code`, `access_token`, `refresh_token`, `privateKey`, and `X-Hub-Signature-256`. **No provider secrets, raw webhook headers, or internal stack traces ever enter Gemini prompts.**
- **SSRF Prevention:** Connectors only call fixed provider API base origins (`www.googleapis.com`, `oauth2.googleapis.com`, `api.github.com`)—never arbitrary user-supplied URLs or unvalidated `exportLinks` redirects pointing to private/link-local RFC 1918/169.254.169.254 IPs.
- **Prompt Injection Defense:** External Drive docs, GitHub PR descriptions, and comments are untrusted external data. Keep Tessivra's existing verified-evidence rule: Gemini claims MUST ground in verbatim quotes (`claim_evidence`), and structural XML/JSON delimiters separate untrusted document text from system instructions. External text NEVER triggers automatic impact approvals or writes.
- **Rate Limiting, DLQ & Observability (`pg-boss`):** Respect `Retry-After` / `X-RateLimit-Reset` using `pg-boss` `startAfter` rescheduling without inflating poison-pill counters; dead-letter after `attempts >= 5` into admin-visible diagnostics (`failed_events` / per-connection health badge); emit structured counters (`events_ingested`, `events_superseded`, `api_429_retries`, `sync_latency_ms`, `bytes_exported`, `unchanged_hash_skips`).

---

## 5. Tessivra Intelligence Model: Source Authority & Cross-App Deduplication (Section 7)

External connectors fail in enterprise KM when a Slack joke, an unmerged PR draft, and a signed board PDF are treated equally. Tessivra preserves trustworthy decision provenance through **Source Authority Tiers + Recurrence Gating**:

| Question / Scenario | Tessivra Architectural Rule (Proposed) |
| --- | --- |
| **1. Authoritative vs. Operational vs. Discussion Signals** | Every ingested source carries `authorityTier` (`regulatory_external` > `authoritative_policy` > `sop_procedure` > `proposed_change` > `operational_norm` > `discussion_signal`). Only tiers 1–3 automatically enter active (`temporalStatus = 'current'`) organizational knowledge. |
| **2. Contradiction Resolution Priority** | When Tier 5 (`operational_norm` from PR comments) or Tier 4 (open PR) conflicts with Tier 1–2 (law / active PDF policy), Tessivra flags a `contradicts_claim` / **potential drift finding**—the lower-authority discussion signal **never supersedes** the higher-authority policy. |
| **3. Version Chain Linking Across Edits** | Both Drive file updates (same `externalObjectId` -> new `documents` row) and GitHub main-branch commits map to the same `logical_documents.id`, advancing `versionNumber` cleanly so `analyze.policy-change` runs automatically (`oldDocumentId` vs. `newDocumentId`). |
| **4. Semantic & Content Deduplication Across Apps** | Exact byte matches dedupe via `(organizationId, contentHash)`. Cross-format mirrors (e.g., same policy authored in `docs/refund.md` on GitHub and exported as PDF to Google Drive) share normalized text + semantic entity/claim similarity; if mapped or linked to the same `logical_documents` or via `belongs_to_document` / similarity clustering, duplicate claims do not double-count contradiction severity. |
| **5. Handling Drafts, Unmerged PRs & Comments** | Open PRs create ephemeral/draft analysis previews (`scope = 'draft'`) cleaned up or superseded on merge/close; review comments require Lockstep's `RECURRENCE_MIN = 3` across `>= 2` PRs + zero prior human rejection before appearing as a **proposed** rule candidate. |
| **6. Provenance Preservation Without Pollution** | Every claim & impact finding preserves `documentId -> integration_documents -> (provider, externalObjectId, canonicalUri, externalVersionId, occurredAt)` so reviewers can click straight to the exact GitHub commit/PR line or Google Doc revision. |
| **7. Impact Analysis Triggers** | **Auto-trigger `analyze.policy-change` on:** Tier 1–3 content-hash updates on tracked `logical_documents`, or merged PRs modifying tracked policy paths. **Never auto-trigger on:** unchanged hashes, trashed-only metadata tweaks, raw issue comments, or unmerged WIP pushes (unless user explicitly clicks "Preview PR Impact"). |
| **8. Human Review & Approval Gate** | Preserves Sprint 2 invariant: human decisions (`claim_review_decisions`, `impact_review_decisions`) remain mandatory before finalizing downstream impact actions or promoting `operational_norm` PR signals into organizational policy. |
