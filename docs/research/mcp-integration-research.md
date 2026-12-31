# MCP Integration Research (`modelcontextprotocol/typescript-sdk` v2 + Tessivra Server Design)

## 1. Metadata & Verification Scope

| Attribute | Value |
| --- | --- |
| Primary SDK Repository | `https://github.com/modelcontextprotocol/typescript-sdk` |
| Inspected Commit Hash | `5ee54ee30ddc00a914a3d981880f87fdce0e6246` (committed `2026-11-18 17:31:43 +0000`) |
| Package Version | `@modelcontextprotocol/server` `2.4.0` (verified in `packages/server/package.json`) |
| SDK License | **MIT** transitioning to **Apache-2.0** (documentation CC-BY-4.0) |
| Reference Local Prototype | `https://github.com/lockstep-team-agent/lockstep` (`372d6c84c`, Apache-2.0, `packages/cli/src/mcp/server.ts`) |
| Tessivra Target Runtime | `@tessivra/api`: Express `^5.1.0`, Zod `^4.1.5`, Node `>=22`, ESM |

---

## 2. Architecture Overview: SDK v2 Package Split & Middleware Alignment

Unlike v1's single monolithic SDK package, `modelcontextprotocol/typescript-sdk` at `5ee54ee30` splits runtime-neutral server core from Node/Express adapters:

1. **`@modelcontextprotocol/server` (`packages/server`)** — core `McpServer`, `WebStandardStreamableHTTPServerTransport`, `EventStore`, `bearerAuth` verification helpers, `scopeChallenge`, and DNS-rebinding `hostHeaderValidation`.
2. **`@modelcontextprotocol/middleware/express` (`packages/middleware/express`)** — drop-in Express adapter matching Tessivra's `express ^5.1.0` stack:
   - `createMcpExpressApp` (`packages/middleware/express/src/express.ts`)
   - `requireBearerAuth` (`packages/middleware/express/src/auth/bearerAuth.ts`) populating `req.auth`, which bridges to `ctx.http.authInfo` inside MCP tool handlers
   - `mcpAuthMetadataRouter`, `metadataHandler`, `allowedMethods` (`packages/middleware/express/src/auth/metadataRouter.ts`) serving RFC 9728 and RFC 8414 discovery endpoints with CORS and `GET`/`OPTIONS` allow-listing.

Lockstep (`372d6c84c`, `packages/cli/src/mcp/server.ts`) implements only a single-user local `stdio` wrapper around a CLI API token (`Authorization: Bearer <apiKey>`), with `McpServer`, Zod tool schemas, and 4 domain tools (`lockstep_status`, `lockstep_list_findings`, `lockstep_search_specs`, `lockstep_check_drift`). Tessivra needs **both** a hosted/remote authenticated MCP server for AI clients inside teams (Claude Desktop/Team, Cursor, IDE/web agents) and an optional local `stdio` dev bridge.

---

## 3. Protocol Internals Verified in `@modelcontextprotocol/server` v2.4.0

### 3.1 Streamable HTTP vs. `stdio` Transport Selection

| Dimension | `WebStandardStreamableHTTPServerTransport` (Remote) | `StdioServerTransport` (Local CLI / Dev) |
| --- | --- | --- |
| Primary Use Case | Multi-tenant organizational AI agents connecting to hosted `@tessivra/api` | Local developer IDE / Claude Desktop calling local dev API or wrapped HTTP client |
| HTTP Endpoint Pattern | `POST /mcp` (JSON-RPC + SSE responses), `GET /mcp` (server-initiated SSE stream), `DELETE /mcp` (explicit session close) | `stdin` / `stdout` newline-delimited JSON-RPC; diagnostics strictly on `stderr` |
| Stateful vs. Stateless (`packages/server/src/server/streamableHttp.examples.ts`) | Supports stateful `sessionIdGenerator` + `EventStore` resumability (`Last-Event-ID` -> `replayedEventIds`) OR stateless `sessionIdGenerator: undefined` + `enableJsonResponse: true` | Single local process lifetime per client spawn |
| Request Bounds (`packages/server/src/server/streamableHttp.ts`) | Built-in `maxRequestBodySize = 4194304` (4 MiB) limit before JSON parsing | Process pipe bound |
| DNS Rebinding Protection (`packages/server/src/server/middleware/hostHeaderValidation.ts`) | `validateHostHeader`, `localhostAllowedHostnames`, `hostHeaderValidationResponse` validate `Host` / `Origin` headers | Not exposed on network socket |
| Auth Binding | Bearer JWT (`req.auth` -> `ctx.http.authInfo`) scoped per request/session | Local OS user credentials / explicit dev token pointing at org-scoped API |

**Tessivra Recommendation (Proposed):** Deploy **stateless or Redis/PG-less resumable `StreamableHTTP`** (`enableJsonResponse: true` for single-shot tool calls or DB-backed `EventStore` if long SSE streams are introduced later) mounted on Express via `@modelcontextprotocol/middleware/express` as the primary enterprise transport, plus a thin local `stdio` CLI wrapper calling Tessivra's authenticated API (similar to Lockstep's `cli/src/mcp/server.ts`) for local developer workflows. **Legacy HTTP+SSE (`2024-11-05`) is not recommended** for new greenfield implementation.

### 3.2 Authentication, OAuth 2.1, RFC 8707 & RFC 9728 Integration

Verified SDK security primitives in `packages/server/src/server/middleware/bearerAuth.ts` and `packages/server/src/server/scopeChallenge.ts`:

- **`OAuthTokenVerifier` & `VerifyBearerTokenOptions`:** Validates incoming Bearer tokens against:
  - `expectedResource` (**RFC 8707** Resource Indicators — prevents token replay across different backend APIs/services by requiring `aud` / resource binding to Tessivra's canonical MCP URL, e.g., `https://api.tessivra.ai/mcp`),
  - `requiredScopes` (coarse baseline scopes),
  - `resourceMetadataUrl` (**RFC 9728** Protected Resource Metadata URL, returned in `WWW-Authenticate` via RFC 6750 `buildWwwAuthenticateHeader` on `401` / `403`).
- **Incremental / Per-Tool Scope Challenges (`scopeChallenge.ts`):** `requireScopes(...scopes)` inspects `{ request, authInfo }` at runtime and returns RFC 6750 `insufficient_scope` challenges (`errorDescription`, `scopes`, and `resource_metadata` pointing to RFC 9728) when a high-privilege tool (such as human impact review mutation) requires narrower elevated scopes than read-only search.
- **Metadata Discovery (`metadataRouter.ts`):** `mcpAuthMetadataRouter({ oauthMetadata, resourceServerUrl })` serves:
  - `/.well-known/oauth-protected-resource[/<path>]` (RFC 9728 §3.1, listing trusted `authorization_servers`),
  - `/.well-known/oauth-authorization-server` (RFC 8414 pass-through),
  - with `MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL` explicitly disabled in production (`http://` issuers blocked unless dev escape hatch is explicitly toggled).
- **Compatibility with Future Tessivra Better Auth (Documented in Better Auth docs):** `@better-auth/mcp` paired with `jwt()` and `@better-auth/cimd` (Client ID Metadata Documents, replacing deprecated Dynamic Client Registration) turns Better Auth into a spec-compliant OAuth 2.1 Authorization Server + JWKS issuer whose tokens validate cleanly in `@modelcontextprotocol/server`'s `OAuthTokenVerifier`.

> [!WARNING]
> **Critical Security Precondition:** Tessivra's current `apps/api/src/db/schema.ts` (lines 297–299) explicitly notes that `organization_id` currently defaults to `"default"` and authentication + PostgreSQL RLS are not yet live. **Do NOT expose an unauthenticated or multi-tenant remote HTTP MCP server** without `requireBearerAuth` resolving cryptographic JWT claims (`userId`, `organizationId`, `scopes`, `role`) -> Postgres `SET LOCAL app.org_id`.

### 3.3 Input Validation, Rate Limiting & Tool Output Safety

- **Schema Validation & Bounds:** `McpServer` accepts Zod schemas for tool `inputSchema` / `outputSchema` and enforces `maxToolInputElements` (`packages/server/src/server/mcp.ts`) to prevent pathological array/object fan-out DoS payloads alongside `maxRequestBodySize` (4 MiB).
- **Safe Output Construction:** External connector contents (`documents`, `claims`, `evidence`) returned by MCP tools MUST be treated as structured data (quotes + citation metadata + `documentId`/`sectionId`), never serialized directly into server system prompts or unescaped HTML.
- **Read-Only vs. Side-Effect Annotation & Audit:** Every mutating tool (e.g., review decision writes) requires strict human confirmation/RBAC (`role IN ('reviewer', 'admin')`) and writes an immutable audit row attributing the acting user + MCP client ID (`actorId`, `oauthClientId`, `rationale`).

---

## 4. Architecture Comparison: Lockstep Local MCP vs. Tessivra Enterprise MCP

| Capability | Lockstep (`packages/cli/src/mcp/server.ts`) | Tessivra Target MCP Architecture (Proposed) |
| --- | --- | --- |
| SDK & Transport | Local `stdio` only (`McpServer` over stdin/stdout) | Remote Streamable HTTP (`@modelcontextprotocol/middleware/express` + `@modelcontextprotocol/server` v2.4.0) + optional `stdio` CLI wrapper |
| Auth & Tenancy | Static CLI API key passed via env/flag | OAuth 2.1 Bearer JWT (`requireBearerAuth`, RFC 8707 `expectedResource`, RFC 9728 metadata, `AuthInfo` -> `orgId` RLS + RBAC) |
| Tool Coverage | 4 tools (status, findings list, spec search, drift check) | 8 read + gated review tools mapped directly to existing Tessivra services (`knowledge`, `changes`, `claims`, `documents`) |
| Citation Integrity | Returns finding summary + file snippet | Returns `claimId`, `temporalStatus`, `verbatimQuote`, `pageNo`, `sectionPath`, `anchor` (`pdf_bbox` / `structured_node`), and `documentId` |
| Write Safety | Read/check focused over MCP | **Read-only (`7 tools`) in MVP**; `submit_impact_review` deferred behind Better Auth + RBAC + incremental `scopeChallenge` (`tessivra:reviews:write`) |

---

## 5. Evaluation of the 8 Proposed Tessivra MCP Tools

Every proposed tool maps onto existing Tessivra database tables (`apps/api/src/db/schema.ts`) and Express service routes (`apps/api/src/routes/`):

| # | Tool Name | Existing Service / Route Backing | MVP Phase & Auth Scope | Input Bounds & Design Notes |
| --- | --- | --- | --- | --- |
| 1 | `search_knowledge` | `GET /api/knowledge/search` (`knowledge-service.ts`) | **Phase M4 (Read-Only)** `tessivra:knowledge:read` | Filters by `temporalStatus` (`default: "current"`), `entityTypes`, `limit <= 25`. Returns claims + provenance IDs, never cross-org results. |
| 2 | `get_claim_with_evidence` | `GET /api/claims/:id`, `GET /api/claims/:id/evidence` (`claim_evidence`, `documents`, `document_sections`) | **Phase M4 (Read-Only)** `tessivra:knowledge:read` | Returns claim subject/predicate/object, temporal bounds, `amendmentDetails`, and exact `verbatimQuote` + `EvidenceAnchor` (`pageNo`, `sectionPath`). |
| 3 | `list_impact_analyses` | `GET /api/changes` (`change_analyses`, `claim_changes`) | **Phase M4 (Read-Only)** `tessivra:changes:read` | Paginated (`limit <= 25`, cursor/offset) sorted by `createdAt DESC`; filter by `status` or `documentId`. |
| 4 | `get_impact_findings` | `GET /api/changes/:analysisId/findings` & `GET /api/impact-findings` (`impact_findings`) | **Phase M4 (Read-Only)** `tessivra:changes:read` | Filters by `classification`, `severity`, `reviewStatus`; projects compact summary + evidence pair (`previousPolicyEvidence` vs. `updatedPolicyEvidence` + `affectedDocumentEvidence`). |
| 5 | `list_knowledge_entities` | `GET /api/knowledge/entities`, `GET /api/knowledge/entities/:id` (`knowledge_entities`, `knowledge_entity_aliases`) | **Phase M4 (Read-Only)** `tessivra:knowledge:read` | Filter by `entityType` (`policy`, `team`, `process`, `regulatory_authority`, etc.) and search query; bounded graph neighborhood. |
| 6 | `detect_contradictions_or_supersessions` | `GET /api/knowledge/contradictions`, `GET /api/knowledge/supersessions` (read-only query; **do NOT trigger LLM scan from MCP** without explicit admin budget guard) | **Phase M4 (Read-Only)** `tessivra:knowledge:read` | **Important distinction:** MCP tool queries existing detected `supersedes_claim` / `contradicts_claim` relationships (`knowledge_relationships`). Triggering `POST /api/knowledge/contradictions/scan` invokes Gemini and incurs cost, so keep expensive AI scans opt-in via a separate rate-limited admin tool or UI action. |
| 7 | `get_document_provenance` | `GET /api/documents/:id`, `logical_documents`, `parse_attempts`, plus proposed `integration_documents` / `integration_events` | **Phase M4 (Read-Only)** `tessivra:documents:read` | Returns `logicalDocumentId`, `versionNumber`, `previousVersionId`, `sourceProvider` (`upload` / `google_drive` / `github`), canonical external URI/PR/file version, and parse/extraction coverage. **Never exposes OAuth tokens or webhook payloads.** |
| 8 | `submit_impact_review` | `POST /api/impact-findings/:findingId/approve` & `/reject` (`impact_review_decisions`) | **Phase M5 (Gated Write)** `tessivra:reviews:write` | **Deferred out of read-only MVP.** Requires authenticated Better Auth identity + org RBAC (`reviewer`/`admin`) + RFC 6750 `requireScopes("tessivra:reviews:write")` + `reviewRationale` (>= 10 chars) + audit attribution (`actorType: "mcp_client"`, `userId`, `oauthClientId`). Must follow existing Sprint 2 human-gate rule: **MCP clients must never auto-approve findings silently.** |

### Recommended MCP Resources & Prompts (Supplementary to Tools)

- **MCP Resources (Read-Only URIs):** `tessivra://documents/{documentId}`, `tessivra://changes/{analysisId}`, `tessivra://entities/{entityId}` for direct client citation prefetching.
- **MCP Prompts:** `audit_policy_change_impact` and `trace_rule_contradictions` templating disciplined multi-tool verification workflows (always inspect `get_claim_with_evidence` before answering).

---

## 6. Key Failure Modes & Guardrails

1. **Cross-Tenant Token Confusion / Missing RLS:** Never accept `organizationId` as an unconstrained MCP tool argument. Derive `organizationId` strictly from verified OAuth `authInfo` and bind every Postgres transaction with `SET LOCAL`.
2. **LLM Prompt Injection via External Document Text:** Claims and `verbatimQuote` payloads extracted from Drive or GitHub issues/PRs may contain adversarial instructions. Wrap returned text fields in structured JSON tool outputs (`structuredContent`) with clear data provenance tags rather than executable instructions.
3. **Unbounded Payload / Cost Exhaustion:** Enforce `limit <= 25` on list/search tools, omit full `docling` raw JSON / embedding `halfvec` columns from MCP responses, and prohibit unauthenticated or high-frequency triggering of live Gemini workflows (`POST /api/changes/compare` or `/contradictions/scan`) over unthrottled MCP calls.
4. **Silent Knowledge Mutation:** Without authenticated identity, `submit_impact_review` would violate Tessivra's core auditability invariant ("preserve decisions and historical audit records" attributed to accountable human reviewers). Keeping M4 strictly read-only ensures immediate enterprise safety.
