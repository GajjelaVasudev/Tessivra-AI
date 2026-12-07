# Tessivra Integration Architecture Decisions (ADRs & Open Questions)

> **Status:** Proposed Architecture Decision Records (ADRs) for Tessivra AI. Grounded in verified source code inspection from Task 02 (`feature/foundation` @ `22f47de`).

---

## ADR-001: Keep Unified Node/TypeScript + `pg-boss` + PostgreSQL Transactional Inbox (Reject Separate Python Worker / Celery / Redis)

- **Context:** Onyx uses Python/Celery/Redis (`backend/onyx/background/celery/tasks/docfetching/tasks.py`) with `ConnectorEventInbox` in Postgres. Tessivra's backend (`apps/api`) is TypeScript/Express 5/Drizzle/PostgreSQL using `pg-boss ^12.41.0` (`ingest.parse`, `ingest.extract.*`, `analyze.policy-change`), calling Docling only for PDF/DOCX parsing.
- **Decision:** Keep all OAuth, webhook ingestion, connector orchestration, delta polling, and scheduling inside Node/TypeScript + `pg-boss` + a PostgreSQL `integration_events` inbox table (`ON CONFLICT DO NOTHING` + `coalesceKey` supersession).
- **Alternatives Considered:**
  1. Spinning up a Python Celery/Redis integration service modeled directly after Onyx.
  2. In-memory Express background promises triggered directly inside webhook routes.
- **Consequences:**
  - *Positive:* Zero new infrastructure dependencies (no Redis/broker), shared Drizzle types and transactions (`integration_events` + `documents` + `pg-boss` inside Postgres), single TypeScript codebase.
  - *Tradeoff:* Node workers must offload heavy PDF/binary streaming cleanly (cap `<= 20 MiB` aligned with `documents_size_bytes_chk`) and share connection-pool budgets carefully.

---

## ADR-002: Hybrid Push-Webhook + Cursor-Delta Sync with Scheduled Watch Renewal and Reconciliation

- **Context:** Polling-only connectors (Onyx Google Drive `ParallelDriveLister`, n8n `GoogleDriveTrigger`) miss deletions or add minutes/hours of latency and burn API quotas. Webhook-only connectors drop events during outages or watch expiration (Drive watch expires ~7 days; tokens can expire with `HTTP 410`).
- **Decision:** Standardize on **Hybrid Event + Cursor Sync**:
  - **GitHub:** Raw-body HMAC webhook -> transactional `integration_events` inbox -> async `pg-boss` blob fetch (plus push/PR commit cursors and periodic reconciliation).
  - **Google Drive:** `changes.getStartPageToken` baseline + `changes.watch` empty ping -> `pg-boss` `changes.list` delta sync -> atomic `newStartPageToken` advance, paired with `12–24h` watch renewal cron, `410 Gone` auto-rebaseline, and daily lightweight drift audit.
- **Alternatives Considered:** Pure interval polling; synchronous webhook processing (Lockstep pattern).
- **Consequences:** Sub-minute latency on active changes, zero 10-second webhook timeout failures, resilience to dropped webhooks and `410` cursor expiry, at the cost of maintaining `integration_channels` renewal state.

---

## ADR-003: Build Native First-Party Adapters for GitHub App, Google Drive, and MCP (Do Not Embed Onyx/n8n/Airbyte or Third-Party Unified iPaaS Runtime Yet)

- **Context:** Third-party unified APIs / iPaaS tools (Composio, Nango, Airbyte) standardize basic CRUD but obscure domain semantics critical to Tessivra (Drive `export` -> DOCX/PDF page preservation for Docling, GitHub merged vs. draft PR authority tiers, custom `RECURRENCE_MIN` norm extraction), and `n8n` (SUL) / `airbyte` (ELv2) / `onyx/ee` licenses prohibit direct code reuse.
- **Decision:** Build lean, native TypeScript connectors inside `@tessivra/api` for the two highest-ROI knowledge sources (**GitHub App** + **Google Drive API v3**) and host **MCP** via official Apache-2.0/MIT `@modelcontextprotocol/server` v2.4.0 + `@modelcontextprotocol/middleware/express`. Revisit lightweight OAuth proxy libraries only if expanding to 10+ long-tail SaaS apps later.
- **Alternatives Considered:** Adopting Nango/Composio/Airbyte CDK sidecar as primary connector runtime.
- **Consequences:** Total control over quotas, `authorityTier` tagging, licensing purity, Docling export formats, and zero external SaaS vendor lock-in; requires owning OAuth PKCE & token refresh flows for 2 providers cleanly.

---

## ADR-004: Fail-Closed Security Baseline — Envelope-Encrypted Secrets + Multi-Tenant Better Auth & PostgreSQL RLS Prerequisite Before Production Connectors

- **Context:** Currently `apps/api/src/db/schema.ts` defaults `organization_id` to `"default"`, has globally unique `documents_content_hash_uq`, lacks `organization_id` on `logical_documents`, and has no authentication middleware.
- **Decision:** Require **Milestone M0** (Better Auth + JWT/JWKS + Postgres RLS + `(organizationId, contentHash)` composite uniqueness) BEFORE multi-tenant production rollout of connectors or remote MCP. Store provider secrets in isolated `integration_secrets` (`AES-256-GCM` envelope encryption), verify webhooks with raw bytes + `timingSafeEqual`, enforce fail-closed ACLs (`acl_principals`), and keep fixed provider API allow-lists (no SSRF vectors).
- **Alternatives Considered:** Shipping remote unauthenticated/single-tenant MCP or plaintext DB credentials first and retrofitting security later.
- **Consequences:** Prevents catastrophic cross-tenant leakage or unauthorized knowledge tampering; adds a clean 1–1.5 week `M0` prerequisite at the front of the roadmap.

---

## ADR-005: Official `@modelcontextprotocol/server` v2.4.0 Streamable HTTP + `stdio` Bridge, Strictly Read-Only in MVP

- **Context:** Organizations connect Claude/Cursor/internal agents to query rules, contradictions, and impacts, and potentially assist reviews. Remote MCP requires modern OAuth 2.1 + RFC 8707 + RFC 9728 discovery + DNS-rebinding guards.
- **Decision:** Adopt `@modelcontextprotocol/server` v2.4.0 (`WebStandardStreamableHTTPServerTransport`) + `@modelcontextprotocol/middleware/express` (`requireBearerAuth`, `mcpAuthMetadataRouter`) paired with Better Auth `@better-auth/mcp` + `@better-auth/cimd` (RFC 9728 / OAuth 2.1 / CIMD). Expose **7 read-only tools in M4**; defer `submit_impact_review` to **M5** behind incremental `requireScopes("tessivra:reviews:write")` + RBAC + mandatory attribution. Keep local `stdio` wrapper strictly as a developer CLI bridge calling the authenticated API.
- **Alternatives Considered:** Legacy HTTP+SSE v1 transport; allowing write/approval or expensive live Gemini scan tools directly in M4.
- **Consequences:** Eliminates unauthenticated write risks and surprise Gemini bills from chatty agents while immediately empowering grounded, cited agent Q&A.

---

## ADR-006: Preserve Human Governance & Source Authority Tiers Before Knowledge Promotion

- **Context:** GitHub PR review comments and issue threads contain valuable implicit norms (Lockstep's insight) alongside noisy nitpicks and bot replies. External text can also inject adversarial instructions or temporarily conflict with signed policies.
- **Decision:** Assign every normalized artifact an explicit `authorityTier`. Only Tier 1–3 sources (`regulatory_external`, `authoritative_policy`, `sop_procedure`) enter active `current` claims automatically. Operational norms (`operational_norm`) extracted from PR reviews require Lockstep's `>= 3` occurrences across `>= 2` distinct PRs, respect prior `rejected` decisions, and enter **human review queues**—never silent auto-promotion or auto-supersession over formal policy.
- **Alternatives Considered:** Treating all indexed Slack/PR/Drive text uniformly in a flat vector store.
- **Consequences:** Protects Tessivra's core differentiator (verifiable, high-precision organizational impact intelligence) at the cost of an extra triage step for emergent engineering norms.

---

## Open Architectural Questions to Confirm Before Coding `M0`–`M2`

1. **Google OAuth Verification Timing:** Should `M3` initially launch strictly with non-restricted `drive.file` (Google Picker folder grants) so enterprise trials are not blocked on 4–8 week Google `drive.readonly` + CASA verification? *(Recommended: Yes.)*
2. **Markdown Parser Path in Docling (`M0`/`M2`):** Should `.md` files fetched from GitHub be parsed directly through Docling's Markdown loader once `text/markdown` is added to `ALLOWED_DOCUMENT_MIME_TYPES`, or via a lightweight AST heading-chunker sharing the `document_sections` schema? *(Verify Docling container Markdown fidelity during `M0`.)*
3. **Resumable vs. Stateless Streamable HTTP (`M4`):** Will Tessivra's initial MCP tools execute sub-second queries (`enableJsonResponse: true` stateless mode) or long-running SSE progress streams requiring a PostgreSQL-backed `EventStore`? *(Recommended: Start stateless for read tools in `M4`; add PG `EventStore` only if streaming long tool jobs in `M5+`.)*
4. **KMS Key Backend (`M1`):** Will production secret wrapping use AWS KMS / GCP Cloud KMS via envelope DEK, or an environment-injected master key (`TESSIVRA_SECRETS_KEK_V1`) with key rotation CLI for self-hosted deployments? *(Supporting both via an `EnvelopeKeyProvider` interface is trivial and recommended.)*
