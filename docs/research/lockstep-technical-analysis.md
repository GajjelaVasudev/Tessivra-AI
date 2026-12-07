# Lockstep AI — Technical Reverse-Engineering & Architectural Analysis

> **Research Scope:** Strictly read-only source-code reverse-engineering of `lockstep-team-agent/lockstep` for **Tessivra AI** (Task 01). All findings below are verified directly against source files in the inspected repository; no claims rely solely on README documentation.

- **Repository:** `https://github.com/lockstep-team-agent/lockstep`
- **Inspected Commit:** `372d6c84c21fcfa98ddcbfd739b62d460bd551b7` (`2026-11-24 12:46:26 +0530`, `"test: briefing shape includes deprecations"`)
- **License:** Apache-2.0

---

## 1. Repository & Package Topology

Lockstep is structured as a TypeScript/Node.js (`>=20`, ESM) npm workspace monorepo (`package.json`):

| Package | Role | Key Technologies (Observed) |
| :--- | :--- | :--- |
| `@lockstep/core` (`packages/core`) | Multi-tenant control-plane API, ledger, graph, routing, ingestion coordination, checks | Fastify 5, Drizzle ORM, `postgres` (Postgres), Zod, Composio SDK (`@composio/core`), AWS S3 SDK |
| `lockstep-cli` (`packages/cli`) | Developer CLI + per-session stdio MCP server (`runMcpServer`) + git/hook capture | `@modelcontextprotocol/sdk`, Zod, optional `keytar` |
| `@lockstep/web` (`packages/web`) | Multi-tenant web dashboard (org standards, project ledger, inbox, conflicts, map) | Next.js 14, React 18, Tailwind CSS, Radix UI, Playwright (e2e) |
| `actions/pr-check` (`actions/pr-check`) | Dependency-free GitHub Action for Tier-2 PR enforcement | Node `.mjs` scripts, GitHub REST API, vendored surface/deprecation matchers |

---

## 2. Core Architecture & Trust Boundaries

### 2.1 Control Plane vs. Worker vs. Agent Seam
1. **LLM-Free Core API (`packages/core/src/api/app.ts`):**
   - `buildApp()` registers Fastify routes for auth, orgs, sessions, ledger, dashboard, ingest, documents, concepts, standards, Slack, and GitHub webhooks.
   - Core avoids direct connector delivery: outbound notifications (Notion conflict comments, Slack ratification digests) are enqueued into the `writebacks` table (`packages/core/src/db/schema.ts#L776-L798`) with a unique `dedupeKey` and drained asynchronously by an external worker via `/internal/*` endpoints.
   - Persistent background scheduling uses `scheduled_jobs` (`packages/core/src/ledger/jobs-service.ts`) with `FOR UPDATE SKIP LOCKED` and a 10-minute `locked_until` lease (`LEASE_MS = 10 * 60 * 1000`).
2. **Per-Session MCP Server (`packages/cli/src/mcp/server.ts`):**
   - Exposes 19+ tools over `StdioServerTransport` (`notify`, `inbox`, `ack_inbox`, `query`, `ask`, `answer`, `delegate`, `complete`, `propose_decision`, `ack_decision`, `register_dependency`, `decisions`, `whoowns`, `consumers`, `get_product_context`, `set_feature_context`, `check_decisions`, `session_briefing`, `refresh_decision_pack`, `sync_skills`).
   - Session registration is lazy on the first tool call; core returns structured rows and the calling coding agent synthesizes answers.
3. **Data Minimization:**
   - Schema principles (`packages/core/src/db/schema.ts#L1-L11`) state that raw source code is never stored in the DB.
   - `decision_checks` (`schema.ts#L432-L441`) explicitly stores fingerprints, findings, and rule versions—never raw diffs.

### 2.2 Multi-Tenancy & Append-Only Enforcement
- **Postgres Row-Level Security (`packages/core/src/db/rls.ts`):**
  - `withOrg(orgId, fn)` runs inside a transaction with `SET LOCAL ROLE lockstep_app` and `SELECT set_config('lockstep.org_id', orgId, true)`. Fail-closed: queries without an org context evaluate against `NULL` and return zero rows.
  - `withSystem(fn)` sets `lockstep.system = 'on'` strictly for cross-org system paths (auth, job claiming, worker enumeration).
- **Database-Level Immutability (`packages/core/sql/0002_append_only.sql`):**
  - A `BEFORE UPDATE OR DELETE` trigger (`lockstep_block_mutations()`) blocks mutations on 12 core tables: `audit_events`, `decision_versions`, `answers`, `ownership_rules`, `ownership_rule_owners`, `native_document_versions`, `usage_events`, `releases`, `assignment_revisions`, `receipts`, `release_withdrawals`, and `artifact_checks`.
  - Mutable state is isolated to narrow status columns on parent tables (e.g., `decisions.status`, `dependency_edges.active`).

---

## 3. Knowledge Representation & Data Model

### 3.1 Versioned Decision Ledger (`decisions`, `decision_versions`)
- **Optimistic Concurrency (CAS):** `decision_versions` (`schema.ts#L213-L232`) enforces `baseVersion` matching `decisions.currentVersion` (`proposeDecision` in `ledger-service.ts`), preventing silent overwrites.
- **Taxonomy:**
  - `scopeKind`: `surface | repo | topic | project | capability` (plus `shared`/`contract` in legacy/surface helpers).
  - `decisionType`: `rule | architecture | principle | deprecation` (deprecations carry structured `{ retired, replacement }` JSONB).
  - `origin`: `agent | ingested | document`.
  - `status`: `proposed | open | ack | binding | superseded | rejected | stale | expired`.
  - `constraintKind` (for `origin = "document"`): `behavioral | launch_gate | scope_exclusion`, with optional `expiresAt` and `reviewAt` tripwires.

### 3.2 Multi-Provenance & Evidence Anchors (`decision_provenances`)
- Implemented as "one decision, many provenances" (`schema.ts#L605-L632`). Instead of duplicating a rule discovered in multiple channels or docs, `fileProposedDecision` attaches a new `decision_provenances` row (`uq_provenance_decision_source` on `(decisionId, source, externalId)`).
- Each provenance stores `evidence` (`[{externalId, quote}]`), `confidence` (`0..100`), `url`, `anchor` (e.g., `{type: "notion_block", pageId, blockId, headingPath[], snippet}`), and `anchorStatus` (`valid | reverify | lost`).

### 3.3 Organizational & Dependency Graphs
Lockstep models organizational impact across four connected layers:
1. **Code Surface & Dependency Graph (`surfaces`, `contracts`, `dependency_edges`):**
   - `surfaces` tracks canonical produced interfaces (`http | gql | proto | event | ws`) per repo.
   - `dependency_edges` maps `consumerRepoId -> (producedRepoId, producedSurface)` with soft-delete (`active`).
2. **File Ownership Graph (`ownership_snapshots`, `ownership_rules`, `ownership_rule_owners`):**
   - Parses `CODEOWNERS` into precompiled `patternRegex` rules with line-order `precedence` (last match wins).
3. **Org & Capability Graph (`graph_nodes`, `graph_edges` in `packages/core/src/graph/graph-service.ts`):**
   - Node kinds: `team | project | doc | person | topic | surface | capability`.
   - Edge kinds: `relates | owns | member | governs`.
   - **Anti-rot invariant (`upsertGovernsEdgeTx`):** LLM-seeded `capability -> surface` `governs` edges start as `proposed` and only count for briefing scoping and conflict detection once `confirmed` (by a tech lead or `confirmGovernsEdgesForSurfacesTx` on PR check). Confirmed edges can never be downgraded back to `proposed`.
4. **Concept Navigation Layer (`domains`, `concepts`, `concept_placements`, `concept_overrides`):**
   - Groups surfaces and decisions for UI navigation without altering authoritative decision scopes; `concept_overrides` pins human edits against derived rebuilds.

---

## 4. Change Detection & Ingestion Pipelines

### 4.1 Document / PRD Lifecycle & Drift Detection (`packages/core/src/documents/document-service.ts`)
- **State Authority:** Each `source_documents` row has a single permanent `stateAuthority`:
  - `mirrored`: Source tool (e.g., Notion database status property) owns state, mapped onto `draft | review | active | archived` via `document_state_mappings`. Unknown status values are queued in `pendingValues` rather than guessed.
  - `native`: Lockstep hosts state (e.g., pasted Google Docs / Notion URLs).
- **Lifecycle Semantics:** `draft` (ignored) → `review` (extraction + pre-approval reconciliation; ratification locked) → `active` (ratification unlocked; drift monitoring) → `archived` (constraints transition to `stale`).
- **Change & Removal Detection (`fileDocCandidates`):**
  - Whole-document `contentHash` (hash of section hashes) detects edits; `ingest_artifacts` enforces `(connectionId, externalId, contentHash)` idempotency.
  - **Edited sections:** Existing constraints matched by `anchorKey` (`existingByAnchor`) are re-versioned via `reproposeDocConstraint`, returning to ratification rather than minting duplicates.
  - **Removed constraints:** If a section was revisited (`extractedAnchorKeys`) and an existing `binding`/`proposed` constraint's anchor no longer appears in `seenAnchors`, the constraint is marked `stale` and any open conflicts on it are auto-dismissed (`dismissReason: "constraint_removed"`).
  - **Anchor relocation (`relocateAnchorsTx`):** Verifies existing anchors against freshly fetched sections; missing blocks/snippets flip `anchorStatus` to `reverify` rather than silently re-pointing.

### 4.2 Code & Surface Change Detection
- **Canonical Surface Extraction (`packages/core/src/ledger/surface-extract.ts` & `actions/pr-check/surface.mjs`):**
  - Deterministic regex extractors (kept in parity across core, CLI, and GitHub Action via `surface-extract.parity.test.ts`) parse:
    - Express/Fastify HTTP routes (`.get('/path')` → `http:GET /path`)
    - Next.js App Router (`app/.../route.ts` → `http:GET /...`)
    - Protobuf RPCs (`proto:pkg.Service/Rpc`)
    - GraphQL root fields (`gql:Query.field`, `Mutation`, `Subscription`)
  - `packages/cli/src/capture/classify.ts` explicitly dropped naive `export` heuristics in favor of extractable surfaces or interface file paths (`openapi`/`swagger`, `.proto`, `.graphql`, `routes/`, `controllers/`, etc.) to avoid flooding the ledger with false `shared` tiers.

---

## 5. Impact & Blast Radius Calculation

1. **Blast Radius (`impactForScopeTx` in `packages/core/src/ledger/ledger-service.ts#L140-L153`):**
   - `surface` / `contract` / `shared` scope: Org-wide distinct `consumerRepoId` count (`consumerCountTx`), including cross-project edges (scalar count only, preserving walled-project privacy).
   - `project` scope: `max(0, projectRepos.length - 1)`.
   - `topic` scope: Count of linked people/teams in `graph_nodes`/`graph_edges`.
   - `capability` scope: `max` consumer count across all `confirmed` governed surfaces (`capabilityImpactTx`).
2. **Tiered Routing (`packages/core/src/routing/routing-engine.ts`):**
   - `fanoutChangeTx` queries active `dependency_edges` for `producedSurface`, resolves each consuming repo's project, and delivers `inbox_items` with a `reason` route trace (`{ surface, consumerRepoId, tier }`).
   - `resolveProjectRecipientsTx` resolves recipients in tiers:
     - `walled` project: active `project_members` only.
     - `shared` project: `project_members` ∪ `sessions`-active members; falls back to all org `members` only if the union is empty.

---

## 6. Contradiction, Conflict & Fusion Detection

Lockstep separates **fusion/supersession**, **co-location conflicts**, and **semantic diff/artifact checks** into distinct pipelines:

### 6.1 Co-Location Conflict Detection (`packages/core/src/documents/reconcile-service.ts` & `ledger-service.ts`)
- **Design Principle:** `reconcile-service.ts#L9-L14` explicitly states that v3 conflict detection is **co-location, not semantic contradiction**: two rules governing the same surface trigger a human review flag (`"may conflict / review both"`), never an automated contradiction claim.
- **Pre-Approval Conflicts (`reconcileCandidateTx`):** When a PRD candidate constraint is filed, Lockstep checks for `binding` engineering decisions on the same surface (or confirmed governed surfaces for `capability` scopes). Matches open a `pre_approval` conflict (`uq_conflict_pair` prevents duplicates) and enqueue a `conflict_comment` writeback onto the source document.
- **Post-Approval Drift (`openDriftForEngDecisionTx`, `openDriftForConfirmedCapabilityTx`):** When an engineering decision binds on a surface governed by an `active` document's `binding` constraint, a `drift` conflict opens—**unless** both carry the same `capabilityRef` (implementation suppression).
- **Resolution:** Humans resolve conflicts via `holds` (`resolved_eng_revised`, re-notifying the eng author) or `dismiss`; PRD amendments auto-resolve open drift via `autoResolveDriftForConstraintTx` (`resolved_prd_amended`).

### 6.2 Three-Tier Fusion & Supersession (`fileProposedDecision`, `jev.ts`, `embeddings.ts`)
When ingesting a rule (`origin !== "explicitReview"`), Lockstep compares it against live scope-mates in three fallback tiers (HTTP calls always execute *outside* DB transactions):
1. **Tier 1 — Jev (`packages/core/src/ledger/jev.ts`):** Calls Typesafe System One (`https://api.typesafe.ai/v1/systemone`, model `jev-latest`) with `choice` questions (`same_rule | replaces | unrelated`). Verdicts with `confidence >= 0.8` (`JEV_RELATION_MIN_CONF`) fuse (`same_rule`) or mark `supersedes` (`replaces` against a `binding` non-document decision).
2. **Tier 2 — Voyage AI Embeddings (`packages/core/src/ledger/embeddings.ts`):** Uses `voyage-3.5-lite`, caching vectors in `decision_embeddings` (JSONB float arrays + TS cosine similarity; deliberately no `pgvector` since scope-mate sets are small). Thresholds: `>= 0.85` (`EMBED_FUSE_MIN`) fuses; `< 0.6` (`EMBED_SUPERSEDE_MAX`) against a binding decision flags supersession.
3. **Tier 3 — Jaccard Fallback:** Pure token Jaccard similarity (`>= 0.6` fuses; `< 0.4` supersedes) when no API keys are configured or upstream providers fail.

### 6.3 Semantic Diff & Artifact Checks (`adoption/checks.ts`, `standards/checks.ts`, `adoption/providers.ts`)
- **Code Diff Contradiction Checks (`runCheck`):**
  - Bounds diffs to 20 hunks and 3,000 bytes/hunk; only **added lines** (`+`) can be blamed (`addedLines()`).
  - Evaluates up to 30 scoped rules against hunks using `systemOne` (`noul` probability `[0, 1]`). Scores `>= 0.8` emit findings (`interpretJudgments`). Results are deduplicated by content fingerprint in `decision_checks`.
- **PRD & Standards Checks (`standards/checks.ts`):**
  - **Structural:** Deterministic markdown heading + non-empty section verification (`structuralFindings`).
  - **Rubric:** Calls Anthropic (`LOCKSTEP_EXTRACT_MODEL`, default `claude-sonnet-4-6`) per requirement (`anthropicRubric`), returning `satisfied | possible_violation | inconclusive` with verbatim `quotes`.
  - **Staleness & Non-Silent Failure:** `artifact_checks` records `execution` (`completed | partial | skipped | unavailable | error`) separately from `findings` and binds to an `EvaluationSnapshot` hash so provider outages or missing inputs never masquerade as a pass.

---

## 7. Evidence, Retrieval & Explainability

- **Verbatim Evidence Gate (`validateExtraction` in `providers.ts#L51-L56`):** Extracted rules from Anthropic are rejected unless `confidence >= 0.67` and `section.text.includes(rule.evidence)` holds verbatim. If Anthropic fails/is unavailable, extraction degrades gracefully to `selectVerbatimWithJev` (keeps the whole section verbatim, `degraded: true`).
- **Hybrid Retrieval (`packages/core/src/ledger/retrieval.ts`):** `semanticDecisionScores` + `hybridRank` layer Voyage cosine similarity (`MIN_QUERY_SIM = 0.45`, `SEMANTIC_TOP_K = 12`) *on top of* exact substring matches, ensuring exact token hits always rank ahead of semantic neighbors.
- **Auditability & Route Traces:** Every state transition writes to append-only `audit_events`; `inbox_items.reason` preserves the routing justification; `conflicts` and `artifact_checks` preserve exact rule versions, surface keys, and verbatim quotes.

---

## 8. Architectural Takeaways for Tessivra AI

1. **Separate Co-Location from Semantic Contradiction:** Lockstep intentionally avoids claiming semantic contradictions in PRD-vs-eng co-location (`reconcile-service.ts`), reserving NLI/LLM judgment for bounded diff checks and rule fusion. For Tessivra AI—where contradiction detection *is* a first-class requirement—combining deterministic scope/entity co-location as a **candidate filter** with evidence-grounded LLM/NLI contradiction verification (requiring verbatim quotes from both conflicting sources) gives high precision without quadratic LLM cost.
2. **Evidence-Anchored Provenance & Anchor-Rot Protection:** Lockstep's `decision_provenances` (`anchor` + `anchorStatus: valid | reverify | lost`) and `validateExtraction` (`section.text.includes(evidence)`) prevent hallucinated citations and silent drift when source documents are edited.
3. **Graceful Degradation & Explicit Execution States:** Recording `execution` (`completed | partial | unavailable | error`) separately from `findings` ensures an LLM/provider outage never reads as "zero contradictions."
4. **LLM-Free Transactional Core:** Keeping HTTP/LLM inference *outside* database transactions (read-tx → external inference → short write-tx) prevents connection-pool exhaustion and aligns cleanly with idempotent worker queues.
5. **Confirmed-Edge Gate for Graph Impact:** Lockstep's `proposed` vs. `confirmed` `governs` edges prevent noisy LLM-inferred links from polluting blast-radius calculations until verified by code/PRs or humans.
