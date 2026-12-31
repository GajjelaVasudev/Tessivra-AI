# Lockstep Integration & Change-to-Decision Flow — Deep Dive

> **Repository:** `https://github.com/lockstep-team-agent/lockstep`
> **Inspected Commit:** `372d6c84c21fcfa98ddcbfd739b62d460bd551b7` (`2026-11-24 12:46:26 +0530`, `"test: briefing shape includes deprecations"`)
> **Inspection Date:** 2026-12-08
> **License:** Apache-2.0 (`LICENSE`)
> *Builds upon [lockstep-technical-analysis.md](file:///g:/Tessivra%20AI/docs/research/lockstep-technical-analysis.md), focusing specifically on external integrations, webhook security, change-to-decision promotion, MCP tooling, and what is concrete vs experimental.*

---

## 1. Implementation Maturity Triage (Concrete vs. Experimental vs. Scaffolded)

Source-code inspection of `packages/core`, `packages/ingest`, `packages/cli`, `packages/web`, and `actions/pr-check` shows a stark split between hardened core primitives and thinner connector layers:

| Area | Verified Source Paths | Concrete State |
| :--- | :--- | :--- |
| **GitHub App Auth & OAuth** | `packages/core/src/auth/github.ts`, `packages/web/app/github/setup/route.ts`, `packages/web/app/login/github/` | **Verified implementation:** RS256 App JWT signing (`appJwt()`), `/app/installations/{id}/access_tokens` exchange, GitHub user OAuth web & device flows, repo visibility probing. |
| **GitHub Webhook Gateway** | `packages/core/src/api/routes/github-webhook.ts`, `packages/core/src/auth/github-verify.ts`, `packages/core/src/gateway/github-webhook-service.ts`, `github-webhook.e2e.test.ts` | **Verified implementation:** Encapsulated Fastify raw-body parser, HMAC-SHA256 `X-Hub-Signature-256` verification, merged-PR surface capture + recurring PR review-comment clustering (`RECURRENCE_MIN = 3`, `>= 2` PRs). |
| **Postgres RLS & Audit Triggers** | `packages/core/src/db/rls.ts`, `packages/core/sql/0001_rls.sql`, `packages/core/sql/0002_append_only.sql`, `packages/core/src/audit/audit-service.ts` | **Verified implementation:** Production-grade `SET LOCAL ROLE lockstep_app` fail-closed `withOrg()` / privileged `withSystem()`, plus `BEFORE UPDATE OR DELETE` database immutability triggers. |
| **Ingest Sweep & Connectors** | `packages/core/src/ingest/ingest-service.ts`, `packages/core/drizzle/0002_ingestion.sql`, `packages/ingest/src/connectors/SourceConnector.ts`, `GDocsConnector.ts`, `NangoConnector.ts` | **Partially implemented / Early-stage:** `ingest-service.ts` manages org-level `source_connections`, `ingest_allowlist`, `ingest_watermarks`, and `(connection_id, external_id, content_hash)` `ingest_artifacts`. However, actual runtime providers delegate to dynamic `@composio/core` imports (`GDocsConnector`, `ComposioConnector`), CI tests run only `StubConnector`, and `NangoConnector.ts` is an adapter seam (`ingest-service.ts` + `StubConnector` verified; Composio shapes verified against docs comments). |
| **Per-Session MCP Server** | `packages/cli/src/mcp/server.ts`, `session.ts`, `api.ts` | **Verified implementation (local stdio only):** Exposes 19 tools over `StdioServerTransport` proxying the core Fastify HTTP API (`call(...)`). No remote Streamable HTTP MCP endpoint or OAuth resource server. |

---

## 2. Tracing Lockstep's External Event → Organizational Decision Flow

### 2.1 GitHub Webhook Pipeline (`routes/github-webhook.ts` -> `gateway/github-webhook-service.ts`)
1. **Raw-Body Boundary (`routes/github-webhook.ts#L11-L22`):** Registers an isolated Fastify content-type parser (`parseAs: "string"`) inside the webhook plugin so `req.body` stays untouched for HMAC-SHA256 computation against `X-Hub-Signature-256`, **prior to `JSON.parse()`**. Returns `503` if `GITHUB_WEBHOOK_SECRET` is unset (never a silent `200`).
2. **Delivery Ack Semantics (`#L33-L34`):** Always returns HTTP `200` once HMAC-verified even if the installation/repo is skipped (`unknown installation`, `repo not connected`, `not substantive`), preventing infinite GitHub webhook retries.
3. **Tenant & Actor Resolution (`github-webhook-service.ts#L153-L195`):** Uses `withSystem()` *exclusively* to look up verified `payload.installation.id` inside `github_installations` (`NEVER trust repo names alone`) and resolves `orgId`, connected non-archived `repos`, and `members` (`githubUserId` then `githubLogin`).
4. **Two Change Ingestion Paths:**
   - **Merged PRs (`pull_request` + `action === "closed"` + `merged === true`):** Calls `listPrFiles` and `getFile` to extract deterministic HTTP/GraphQL/gRPC interface contracts (`extractSurfaces`), writing `change_feed_entries` with `diffHash = ${merge_commit_sha}:${surface}` dedup and `verified: true` (`verifiedAgainst: "git-diff"`). Notice: it **ignores commits (`push`)** deliberately to avoid noisy rebase/force-push storms (`#L2-L4`), and it strips raw diffs out of PostgreSQL (`schema.ts` stores hashes and structured findings only).
   - **Review Discussions → Standards Promotion (`pull_request_review` / `pull_request_review_comment`, `#L199-L382`):** Filters out bot accounts (`isBot`) and filler replies (`"LGTM"`, `"nits"`, `"looks good"`, `< 15` chars). Persists valid comments in `review_comments` (`ON CONFLICT DO NOTHING` on `githubCommentId`), embeds comments via Voyage (`>= 0.8` cosine; Jaccard `>= 0.4` fallback), and only proposes a decision (`status = "proposed"`) once **at least 3 similar comments appear across at least 2 distinct PRs within 90 days**. Crucially: if a previously linked proposal was **rejected** by a human (`prior.status === "rejected"`, `#L331-L334`), Lockstep marks new matching comments folded without re-nagging reviewers!

### 2.2 Google Docs & Poll-Based Document Drift (`GDocsConnector.ts`, `ingest-service.ts`)
- Lockstep does **not** connect directly to Google Drive OAuth, `changes.list`, or `changes.watch`.
- Instead, `GDocsConnector` wraps `@composio/core` tool slugs (`GOOGLEDOCS_GET_DOCUMENT_BY_ID`, `GOOGLEDRIVE_CREATE_COMMENT`) on **manually registered URLs** (`listDocuments()` returns `[]`), building fuzzy heading-path anchors (`slug(headingPath.join(">"))` + 120-char snippet fallback).
- External sweeps (`ingest-service.ts#L40-L102`) rely on an out-of-process worker polling `listWork()` (cross-org `withSystem()` read returning `allowlist` rows + `ingestWatermarks` cursors) rather than webhook push triggers.

### 2.3 MCP Implementation (`packages/cli/src/mcp/server.ts`)
- Instantiates `McpServer` (`@modelcontextprotocol/sdk/server/mcp.js`) over `StdioServerTransport`.
- Registers session lazily on first tool invocation (`getSession()`), keeps the HTTP API server completely LLM-free (`query()` returns rows, client LLM synthesizes prose), validates inputs with Zod, and enforces CAS concurrency (`baseVersion` on `propose_decision` and `version` on `ack_decision`).

---

## 3. Architectural Comparison: Lockstep vs. Tessivra AI

| Dimension | Lockstep (`372d6c84c`) | Tessivra AI (`feature/foundation` `22f47de`) | Blueprint Recommendation |
| :--- | :--- | :--- | :--- |
| **Core Unit of Knowledge** | `decisions` + `decision_versions` (`rule \| architecture \| principle \| deprecation`) | `claims` + `claim_evidence` + temporal fields + `knowledge_entities` / `knowledge_relationships` | Map normalized external changes to **Tessivra's existing `documents` + `document_sections` + `claims` + `knowledge_relationships`**—do not create a parallel ledger. |
| **Change Authority Gate** | GitHub PR comments require `>= 3` occurrences across `>= 2` PRs before opening a `proposed` decision; `confirmed` graph edges gate blast radius | `claims`, `contradicts_claim`, and `impact_findings` all default to `reviewStatus = "proposed"`; never auto-approved | Adopt Lockstep's **threshold/promotion rule** for noisy discussion streams (PR comments, issue threads) before creating policy claims! |
| **Integration Execution Model** | Webhook handler runs `listPrFiles` + `getFile` + embeddings **synchronously/untracked** (`MAX_FILES_FETCHED = 20`) | Asynchronous `pg-boss` worker queues (`ingest.parse`, `ingest.extract.*`, `analyze.policy-change`) with generation fencing | Always persist webhook deliveries into PostgreSQL (`integration_events`) -> return `200/202` immediately -> process file fetches & Gemini extraction via `pg-boss`! |
| **Third-Party Sync vs Direct** | Delegates Drive/Slack/Notion to `@composio/core` (`GDocsConnector`, `ComposioConnector`) | Modular monolith using official SDKs directly (`@google/genai`, `@modelcontextprotocol/server`) | Use direct Google Workspace Drive API + GitHub App REST/Webhooks in Tessivra rather than Composio so Tessivra controls OAuth tokens, Drive `changes.watch` webhooks, and ACL fidelity. |
| **Tenant Security Boundary** | Mature `withOrg(orgId)` + Postgres `SET LOCAL ROLE lockstep_app` RLS + append-only SQL triggers | Provisional `organizationId = "default"` column + Zod query filtering; Better Auth + RLS planned | Prioritize implementing Lockstep-style Postgres RLS + Better Auth session org context **before** multi-tenant connector deployment or remote MCP writes. |

---

## 4. Patterns to Adopt vs. Limitations to Avoid

### Adopt
1. **Isolated Raw-Body Webhook Parsing (`routes/github-webhook.ts#L12`):** Capture raw bytes strictly inside the webhook route sub-router before Express JSON parsing so signature verification cannot be invalidated by JSON re-serialization.
2. **Noise Suppression Before Knowledge Promotion (`proposeFromRecurrence`):** Reject filler/bot PR comments and require multi-PR recurrence or formal PR approval/merge + human confirmation before polluting organizational knowledge—respecting prior human rejections (`prior.status === "rejected"`).
3. **`installation.id -> orgId` Server-Side Mapping:** Never resolve organization tenancy from webhook owner/repo string names or query parameters; map cryptographically verified GitHub App `installation_id` (or signed OAuth `state` / webhook channel token) in Postgres.
4. **LLM-Free Transactional Control Plane:** Perform all external API fetches (`listPrFiles`, Drive downloads, Gemini calls) *outside* PostgreSQL write transactions.

### Avoid
1. **Synchronous File Fetching & Inline Deferral Inside Webhooks:** `github-webhook-service.ts#L99-L108` makes sequential network calls inside GitHub's 10s webhook timeout and drops uncaptured failures (`work.catch(console.error)` when `defer: true`). Tessivra must persist webhook envelopes into a durable transactional inbox (`integration_events`) and enqueue `pg-boss` jobs.
2. **Missing Delivery-ID Deduplication Ledger:** Lockstep tracks `diffHash` and `githubCommentId`, lacking a generic `(provider, delivery_id)` webhook replay log across event types (`installation`, `pull_request`, `issues`).
3. **Middleware Proxy Dependency for Core Docs (`ComposioConnector` / `GDocsConnector`):** Wrapping Google Docs behind Composio loses native `changes.list` page tokens, Drive revision metadata, permission ACLs, and `X-Goog-Channel-Token` push webhooks.
