# Tessivra Integration Implementation Roadmap

## 1. Strategic Sequencing & Why This Order Works

To deliver a compelling end-to-end organizational intelligence demo rapidly **without** compromising multi-tenant security or breaking Tessivra's existing core pipeline (`documents -> claims -> knowledge -> change_analyses -> impact_findings`), work is organized into **6 phased milestones (`M0`–`M5`)**:

- **First End-to-End Live Connector Demo Target:** Completing **`M0 + M1 + M2`** enables connecting a GitHub repository -> updating `policies/refund-policy.md` (`7 days` -> `14 days`) via Pull Request merge -> automatically creating `v2` under `logical_documents`, parsing + extracting claims, triggering `analyze.policy-change`, and reviewing the resulting `impact_findings` in Tessivra's existing UI!
- **Why GitHub (`M2`) precedes Google Drive (`M3`):** GitHub Apps require zero third-party Google CASA security verification, natively emit signed raw-body webhooks for PR/push events, deliver compact Markdown/text diffs directly, and unlock Lockstep's high-signal engineering-policy + PR-review-norm loop immediately. Google Drive (`M3`) follows cleanly onto the exact same connector control plane.
- **Why Read-Only MCP (`M4`) precedes Review-Write MCP (`M5`):** External AI agents immediately gain verifiable, cited access to Tessivra's knowledge graph, claims, and impact analyses while human write mutations stay safely gated behind Better Auth + RBAC + RFC 6750 scope challenges.

---

## 2. Milestone Breakdown & Effort Matrix

> Effort scale (1–2 engineers): **S** = 2–4 days · **M** = 1–1.5 weeks · **L** = 2–3 weeks.

| Milestone | Scope Summary | Dependencies | Relative Effort |
| --- | --- | --- | --- |
| **M0: Multi-Tenant Auth & Schema Prerequisite** | Better Auth + `orgId` session resolution, PostgreSQL RLS baseline, tenant-scoped `(organizationId, contentHash)` index, `text/markdown` MIME support | Existing Sprint 1 & 2 schema | **M** |
| **M1: Integration Control Plane & Worker Foundation** | 6 `integration_*` Drizzle tables, KMS envelope `AES-256-GCM` secret store, `pg-boss` `ingest.integration-event` + coalescing + DLQ, Integrations Settings API | `M0` | **M** |
| **M2: GitHub App Connector & Policy/PR Intelligence** | GitHub App JWT/`ghs_` client, raw-body HMAC webhook route, `push` / merged `pull_request` doc ingestion (`logical_documents`), PR-review recurrence detector (`>= 3` across `>= 2` PRs), first live connector E2E demo | `M1` | **L** |
| **M3: Google Drive Connector (Push Watch + Export Pipeline)** | OAuth PKCE (`drive.file` Picker MVP -> optional `drive.readonly`), `changes.getStartPageToken` + `changes.list` + `changes.watch` cron renewal + `410` reset, Docs->DOCX / Slides->PDF export + 10 MB guard + Drive ACL capture | `M1` | **L** |
| **M4: Hosted Read-Only MCP Server (Streamable HTTP + `stdio`)** | `@modelcontextprotocol/server` v2.4.0 + `@modelcontextprotocol/middleware/express`, RFC 9728 + RFC 8707 Bearer auth (`AuthInfo -> orgId`), 7 read-only tools + URI resources, local CLI `stdio` wrapper | `M0` (usable once `M0` + Sprint 2 exist; richer after `M2`/`M3`) | **M** |
| **M5: Enterprise Hardening & Gated Write MCP (`submit_impact_review`)** | RBAC + incremental `requireScopes("tessivra:reviews:write")` challenge for `submit_impact_review`, cross-app document/claim deduplication, optional Workspace Service Account & admin telemetry dashboard | `M2`, `M3`, `M4` | **M–L** |

---

## 3. Detailed Milestone Deliverables, Tests & Acceptance Criteria

### M0: Multi-Tenant Auth & Schema Prerequisite
- **DB / Migrations:** Add `organization_id` to `logical_documents`; migrate `documents_content_hash_uq` to composite `(organization_id, content_hash)`; add `'text/markdown'` to `documents_mime_type_chk`; enable baseline RLS policies driven by session setting.
- **Backend & Security:** Integrate Better Auth (`@better-auth/mcp` + `jwt()` readiness), replace hardcoded `"default"` tenant assumptions in existing routes/workers with authenticated `organizationId`.
- **Tests & Acceptance:** Multi-org isolation integration test proving Org A cannot read Org B docs/claims/findings, and identical file uploads across Org A & Org B succeed cleanly.

### M1: Integration Control Plane & Worker Foundation
- **DB / Migrations:** Create `integration_connections`, `integration_secrets`, `integration_cursors`, `integration_channels`, `integration_events`, and `integration_documents`.
- **Backend & Security:** Implement envelope encryption helper (`encryptSecret` / `decryptSecret` using versioned KEK), redaction logger middleware, transactional `integration_events` inbox (`ON CONFLICT DO NOTHING`) + `coalesceKey` supersession helper, `pg-boss` retry/`startAfter`/DLQ worker.
- **Frontend:** Minimal `/settings/integrations` page showing connected accounts, sync health badges, error logs, and disconnect button.
- **Tests & Acceptance:** Unit tests for encryption round-trip, idempotent event deduplication, burst coalescing, and DLQ dead-lettering after 5 permanent failures.

### M2: GitHub App Connector (**First End-to-End Demo Milestone**)
- **Backend:** GitHub App JWT signer (`RS256` -> `ghs_` cache), `/api/integrations/github/webhook` mounted with `express.raw` + `timingSafeEqual`, allow-listed repo/path config (`docs/**`, `*.md`), `push`/`pull_request` doc sync into `logical_documents` -> `ingest.parse` -> `ingest.extract` -> `analyze.policy-change`, plus PR review recurrence aggregator (`>= 3` signals, `>= 2` PRs, respect prior `rejected` status) creating proposed candidates. Handles `installation.deleted/suspend`.
- **Frontend:** GitHub App install CTA + repository/path selector modal + provenance badge on document cards ("Synced from GitHub `org/repo@sha`").
- **Tests & Acceptance:** Contract tests using signed webhook fixtures (`push`, `pull_request`, `installation.suspend`, bad HMAC -> `401`, duplicate delivery ID -> no-op). **Live/integration E2E demo:** PR updating `refund-policy.md` from `7 days` -> `14 days` automatically updates `logical_documents` v2 and surfaces verified `impact_findings` for linked FAQ/SOP docs.

### M3: Google Drive Connector
- **Backend:** Google OAuth 2.0 PKCE + token refresh (`AES-256-GCM` persisted), Google Picker (`drive.file`) folder allow-list, `changes.getStartPageToken` + paginated `files.list` initial backfill, `/api/integrations/google-drive/webhook` verifying `X-Goog-Channel-Token`, `pg-boss` `changes.list` delta sync + `newStartPageToken` atomic cursor advance + `410 Gone` recovery + 12h watch renewal cron (`channels.stop` old channel). Native export (`Docs -> docx`, `Slides -> pdf`) with 10 MB `exportSizeLimitExceeded` fallback to `text/plain` + fail-closed ACL snapshot.
- **Frontend:** "Connect Google Drive" button + Google Picker folder selector + Drive provenance link on document cards.
- **Tests & Acceptance:** Mocked Drive API tests covering `"sync"` ping no-op, empty ping -> `changes.list` delta, `410` cursor reset, `429` `Retry-After` non-degrading backoff (no cursor loss), 10 MB fallback, and trashed file tombstone preservation.

### M4: Hosted Read-Only MCP Server
- **Backend & Security:** Mount `@modelcontextprotocol/middleware/express` (`createMcpExpressApp`, `requireBearerAuth`, `mcpAuthMetadataRouter`) serving `/mcp` + `/.well-known/oauth-protected-resource` with `validateHostHeader`, `expectedResource` (RFC 8707), `maxRequestBodySize = 4 MiB`, `maxToolInputElements`. Register the 7 read-only tools + 3 read-only URI templates bound strictly to `ctx.http.authInfo` `organizationId`. Ship optional `@tessivra/mcp-cli` local `stdio` bridge.
- **Tests & Acceptance:** Auth matrix tests (`401` w/ `WWW-Authenticate: Bearer resource_metadata=...` on missing/wrong-resource token, `403` on missing scope), DNS-rebinding `Host` header rejection test, and MCP Inspector / client E2E querying `search_knowledge` & `get_impact_findings` with verbatim citations.

### M5: Enterprise Hardening & Gated Write MCP
- **Backend & Security:** Enable `submit_impact_review` tool gated by `requireScopes("tessivra:reviews:write")` (`scopeChallenge.ts`) + user RBAC (`reviewer`/`admin`) + mandatory `reviewRationale` -> `impact_review_decisions` audit trail. Add cross-app mirror deduplication linking GitHub Markdown + Drive PDF copies under shared canonical document lineage and optional Google Workspace Service Account impersonation adapter.
- **Tests & Acceptance:** Scope escalation test (`403 insufficient_scope` until re-consented), immutable audit record verification on MCP-submitted review, and multi-source dedupe test preventing duplicate contradictions.
