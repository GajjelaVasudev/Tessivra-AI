# Tessivra AI

**Organizational Change Impact Intelligence Platform** — working local foundation connecting a React + Vite + TypeScript frontend, Node.js + Express + TypeScript backend, and PostgreSQL (`pgvector`) via Drizzle ORM.

---

## Repository Structure

```text
Tessivra AI/
├── apps/
│   ├── api/                 # Express + TypeScript + Zod + Drizzle ORM + OpenAPI spec
│   │   ├── drizzle/         # Drizzle SQL migrations (enables pgvector extension)
│   │   └── src/
│   │       ├── ai/          # Google GenAI SDK extractor & configurable model pricing
│   │       ├── auth/        # Better Auth instance, Drizzle adapter & RBAC permission model
│   │       ├── config/      # Zod environment validation
│   │       ├── db/          # PostgreSQL Pool, Drizzle client, RLS tenant proxy, repositories & migrator
│   │       ├── extraction/  # Verbatim quote gate & Docling anchor grounding
│   │       ├── impact/      # Policy version comparison & organizational impact detector
│   │       ├── integrations/# Reusable connector registry, AES-256-GCM vault, SSRF guard & inbox
│   │       ├── jobs/        # pg-boss parse, extraction, change-analysis & integration queues/workers
│   │       ├── knowledge/   # Entity resolution, temporal state, embeddings & contradiction detection
│   │       ├── middleware/  # Session auth/RBAC middleware, error handling & 404 handler
│   │       ├── openapi/     # OpenAPI 3.1 JSON descriptor
│   │       ├── routes/      # /api/health, /api/auth, /api/session, /api/documents, /api/claims, /api/changes, /api/knowledge, /api/integrations
│   │       ├── app.ts       # Express app factory
│   │       └── server.ts    # HTTP bootstrap & graceful shutdown
│   └── web/                 # React + Vite + TypeScript + Tailwind CSS + shadcn/ui
│       └── src/
│           ├── components/ui/
│           ├── lib/         # Better Auth React client, tenant-aware API client & utilities
│           ├── pages/       # Documents, Claims Review, Policy Changes & Integrations pages
│           └── App.tsx      # Auth gate, organization switcher, navigation & health status view
├── docs/                    # Architecture & technical research documentation
├── docker-compose.yml       # PostgreSQL 16 + pgvector service
├── .env.example             # Sample local environment variables
└── package.json             # npm workspace root
```

---

## Prerequisites

- **Node.js** `>= 22.0.0` and **npm** `>= 10.0.0`
- **Docker** + **Docker Compose** (or Docker Desktop running locally)

---

## Local Setup

1. **Install workspace dependencies:**

   ```bash
   npm install
   ```

2. **Create your local `.env` file (never commit `.env`):**

   ```bash
   cp .env.example .env
   ```

   > Default host port is **`5433`** (`POSTGRES_PORT=5433`) to avoid colliding with any local system PostgreSQL instance running on port `5432`.

3. **Start PostgreSQL (`pgvector/pgvector:pg16`) via Docker Compose:**

   ```bash
   npm run db:up
   ```

   Verify health:

   ```bash
   docker compose ps
   ```

4. **Run Drizzle migrations (enables `pgvector` extension):**

   ```bash
   npm run db:migrate
   ```

5. **Start both Backend API and Frontend Web together:**
   ```bash
   npm run dev
   ```
   Or start individually in separate terminals:
   ```bash
   npm run dev:api
   npm run dev:web
   ```

---

## Local Endpoints & URLs

- **Web Frontend:** `http://localhost:5173`
- **Backend API Base:** `http://localhost:4000`
- **API Liveness Check:** `GET http://localhost:4000/api/health`
- **Database & `pgvector` Check:** `GET http://localhost:4000/api/health/db`
- **Authentication & Session Context:** `POST/GET /api/auth/*` (Better Auth email/password & organization plugin), `GET /api/session/context`
- **Integrations API:** `GET /api/integrations/connectors`, `POST/GET /api/integrations/connections`, `GET /api/integrations/connections/:id`, `GET /api/integrations/connections/:id/status`, `POST /api/integrations/connections/:id/disconnect`, `POST /api/integrations/connections/:id/sync`, `POST /api/integrations/google-drive/oauth/start`, `GET /api/integrations/google-drive/oauth/callback`, `GET/PUT /api/integrations/connections/:id/folders`, `POST /api/integrations/connections/:id/watch`, `POST /api/integrations/google-drive/webhook`
- **Documents API:** `POST/GET /api/documents`, `GET /api/documents/logical`, `GET/DELETE /api/documents/:id`, `POST /api/documents/:id/versions/link`, `POST /api/documents/:id/reparse`, `POST /api/documents/:id/extract`, `GET /api/documents/:id/extraction`
- **Claims & Review API:** `GET /api/claims`, `GET /api/claims/rejected`, `GET /api/claims/:id`, `GET /api/claims/:id/evidence`, `POST /api/claims/:id/approve`, `POST /api/claims/:id/reject`
- **Policy Change & Impact API:** `POST /api/changes/compare`, `GET /api/changes`, `GET /api/changes/:analysisId`, `GET /api/changes/:analysisId/findings`, `GET /api/impact-findings`, `POST /api/impact-findings/:findingId/approve`, `POST /api/impact-findings/:findingId/reject`, `GET /api/impact-findings/:findingId/decisions`
- **Organizational Knowledge Graph & Search API:** `GET /api/knowledge/entities`, `GET /api/knowledge/entities/:id`, `GET /api/knowledge/relationships`, `GET /api/knowledge/contradictions`, `GET /api/knowledge/supersessions`, `POST /api/knowledge/relationships/:id/approve`, `POST /api/knowledge/relationships/:id/reject`, `GET /api/knowledge/search`, `POST /api/knowledge/embeddings/sync`, `POST /api/knowledge/contradictions/scan`
- **AI Extraction Telemetry:** `GET /api/extraction/status`
- **OpenAPI 3.1 Specification:** `GET http://localhost:4000/api/openapi.json`

---

## Gemini AI Knowledge Extraction

### Modes & Billing Protection

Tessivra AI keeps Gemini API calls strictly server-side using `@google/genai` and defaults `GEMINI_MODE=mock` so local development never consumes paid API credits unintentionally.

| Variable                      | Default                 | Description                                                                                                |
| :---------------------------- | :---------------------- | :--------------------------------------------------------------------------------------------------------- |
| `GEMINI_MODE`                 | `mock`                  | `mock` (offline deterministic extractor), `disabled` (blocks all extraction), or `live` (calls Gemini API) |
| `GEMINI_API_KEY`              | empty                   | Server-side API key; required only when `GEMINI_MODE=live` (never exposed to frontend or logs)             |
| `GEMINI_MODEL`                | `gemini-3.5-flash-lite` | Configurable Gemini model name                                                                             |
| `GEMINI_TIMEOUT_MS`           | `60000`                 | Request timeout per extraction batch                                                                       |
| `GEMINI_MAX_INPUT_TOKENS`     | `32000`                 | Pre-flight input token budget cap                                                                          |
| `GEMINI_MAX_OUTPUT_TOKENS`    | `8192`                  | `maxOutputTokens` cap passed to Gemini                                                                     |
| `GEMINI_PRICING_JSON`         | empty                   | Optional JSON overrides per 1M input/output tokens                                                         |
| `GEMINI_EMBEDDING_MODEL`      | `gemini-embedding-001`  | Gemini embedding model for `halfvec(1536)` semantic indexing in `live` mode                                |
| `GEMINI_EMBEDDING_DIMENSIONS` | `1536`                  | Fixed `pgvector` HNSW `halfvec` dimensionality                                                             |

### Activating Live Gemini Mode Later

1. Set `GEMINI_API_KEY=<your-google-ai-studio-or-paid-key>` in `.env` (never commit `.env`).
2. Switch `GEMINI_MODE=live` and restart the Express backend.
3. Optional: override model rates via `GEMINI_PRICING_JSON`, e.g.:
   `GEMINI_PRICING_JSON={"gemini-3.5-flash-lite":{"inputPer1MTokensUsd":0.30,"outputPer1MTokensUsd":2.50}}`
4. Quota/billing errors (`402`, `403`, or exhausted quota `429`) fail immediately with diagnostics (`errorCategory: "quota" | "billing"`), record telemetry, and do not retry indefinitely or silently switch models.

### Document-Aware Claim Extraction, Classification & Validation

1. **Docling Parsing (`ingest.parse`):** Extracts normalized `document_sections` with PDF `pageNo`/`pageEnd` + `pdf_bbox` anchors or DOCX/TXT `structured_node` paths, and tracks PDF `pageCoverage` (`totalPages`, `parsedPages`, `failedPages`, `coverageRatio`), reporting `partial_success` whenever pages fail or are unparsed.
2. **Per-Mode Extraction Queues, Context Splitting & Section Outcomes:** Extraction dispatches to isolated mode queues (`ingest.extract.mock` / `ingest.extract.live`) with claim-time mode fencing, splits enumerated/quoted definitions and `Explanation` blocks into focused evaluation units, carries read-only `<UNTRUSTED_PARENT_CONTEXT readonly="true">` across page/clause breaks (while grounding evidence strictly in child sections), records explicit section/chunk outcomes in `extraction_section_outcomes` (`extracted_claims`, `no_relevant_claims`, `failed`, `skipped_unsupported_language`, `incomplete_input`), and exposes unambiguous `coverageBreakdown` counts separating unsupported-language skips, incomplete inputs, valid zero-claim sections, validation failures, processing failures, and partially evaluated sections (failed chunks never count as evaluated).
3. **Document Classification:** Every extraction run classifies the document before assuming policy semantics across 11 categories: `act_legislation` (Act / Legislation), `rules_regulations` (Rules / Regulations), `amendment` (Amendment), `guidelines` (Guidelines), `internal_policy` (Internal Policy), `sop_procedure` (SOP / Procedure), `faq` (FAQ), `contract_agreement` (Contract / Agreement), `training_material` (Training Material), `report` (Report), and `other_unknown` (Other / Unknown), storing `confidence`, `reasoning`, and grounded section excerpts on `extraction_runs`.
4. **Structured Claim Schema (11 Semantic Types):** Captures `requirement`, `prohibition`, `permission`, `definition`, `deadline`, `condition_exception`, `procedure`, `penalty_consequence`, `policy`, `amendment_change`, and `informational_statement` (retaining legacy `business_rule` and `responsibility` compatibility), along with `subject`, `predicate`, `objectValue` (up to `2500` chars to preserve full statutory text without silent truncation; failed structured outputs produce zero partial active claims), `conditions`, and nullable `applicabilityScope`, `effectiveDate` (resolving Gazette commencement-on-publication dates strictly from verified document headers), `deadlineOrDuration`, `sourceSection`, `sourcePage`, and `amendmentDetails` (`targetInstrument`, `amendedProvision`, `replacementOrInsertedText`, `effectiveDate`, `sourceReference`). Unidentifiable fields remain `Unknown` or `null`.
5. **Strict Evidence Grounding & Isolated Rejection Auditability:** Every active claim requires verbatim substring grounding (`exact` or `whitespace_normalized`, including strict PDF line-wrap spacing alignment across `-\n\n(` and `(or|and)\n\n(marker)` that still stores the exact untouched source slice). Failed candidates (`evidence_verification` mismatches or non-substantive `quality_validation` junk) are quarantined in `rejected_claim_candidates` (readable via `GET /api/claims/rejected`) with full diagnostic reasons and excluded from active `claims` and impact analysis. Deterministic quality rules flag (without silently deleting) incomplete fragments, Gazette boilerplate, misclassified clauses (distinguishing `may` vs `shall`, exclusions, deeming clauses, and office tenures), generic subjects, compound claims, insufficient quotes, and entity/statutory-section-scoped duplicates.
6. **Amendment Handling:** Amendment documents are classified as `amendment`. Provisions with substantive amendment metadata (`targetInstrument` + `amendedProvision`/`replacementOrInsertedText`) or explicit local substitution/insertion/omission stems are classified as `amendment_change` without misclassifying unrelated standalone obligations in an amendment instrument and without automatically rewriting or deactivating base instrument claims.
7. **Mock vs. Live Gemini Behavior:** `GEMINI_MODE=mock` uses deterministic heuristics and is explicitly labeled (`aiMode: "mock"`, `provider: "gemini-mock"`, `"Mock deterministic classification: ..."` in classification reasoning and **Mock Extraction** badge in the UI); live mode sends `<UNTRUSTED_DOCUMENT_SECTION>` delimited content to `@google/genai`, validates responses strictly with Zod, handles transient 429 per-minute rate pacing separately from non-retryable quota/billing errors, and records provider-reported token telemetry without fabricating counts.
8. **Human Review & Filtering:** All extracted claims enter `proposed` status and are reviewed in **Claims Review** or via `GET /api/claims` (with optional `reviewStatus`, `validationStatus`, and `category` filters) and `POST /api/claims/:id/approve` or `/reject`.

### Extraction Quality Closure & Controlled Live Evaluation (`gemini-3.5-flash-lite`)

Verified across the 4 Consumer Protection PDFs after Tasks 05.4.5–05.4.6 fixes (`0` failed sections across all 4 documents, `565` active proposed claims, `0` auto-approvals, full prior history preserved):

| Document                             | Run Gen | Active Claims (Flagged / Rejected) | Coverage (`eval / skip / fail`) | Key Verified Fixes                                                                                                                             |
| :----------------------------------- | :-----: | :--------------------------------: | :-----------------------------: | :--------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dark Patterns Guidelines, 2023**   |  `#9`   |          `49` (`1` / `3`)          |    `14 / 8 / 0` (`22` total)    | Recovered `"Drip pricing"` (`exact`) & `"Subscription trap"`; `2023-11-30` effective date; `8` Hindi pages skipped cleanly                     |
| **E-Commerce Amendment Rules, 2021** |  `#9`   |          `3` (`0` / `0`)           |     `5 / 1 / 0` (`6` total)     | Rule 4(1) classified `amendment_change` (`accepted`, `exact`, `2021-05-17`); `1` Hindi page skipped cleanly                                    |
| **E-Commerce Rules, 2020**           |  `#9`   |          `70` (`3` / `8`)          |    `9 / 8 / 0` (`17` total)     | `2020-07-23` effective date; `8` Hindi pages skipped cleanly                                                                                   |
| **Consumer Protection Act, 2019**    |  `#9`   |        `443` (`32` / `38`)         |    `46 / 0 / 0` (`46` total)    | `0` failed sections (`CHAPTER I` p. 7 recovered `14` claims incl. `"service"` & `"consumer"`); s. 101 `18/18` attributed to Central Government |

### Known Limitations & Security Boundaries

- **M1 Integration Scope & Live Credential Boundary:** Google Drive is active (`implementedInRuntime: true`) for OAuth + PKCE, folder selection, initial folder crawl, Workspace exports (`Docs->DOCX/PDF/TXT`, `Sheets->CSV/PDF`, `Slides->PDF/TXT`), Changes API cursors (`410` recovery), `changes.watch` push notifications + renewal, and `Docling` ingestion; GitHub, Slack, and MCP connectors remain scheduled for future milestones. Live Google OAuth requires setting `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_OAUTH_REDIRECT_URI` (returns `503 GOOGLE_OAUTH_NOT_CONFIGURED` cleanly when unconfigured; automated tests exercise mocked Google OAuth/Drive providers alongside real PostgreSQL RLS and `Docling` pipeline logic).
- **Credential Key Management in Local/Single-Node Mode:** Integration tokens are encrypted with `AES-256-GCM` (`tessivra-enc:v1:...`) using keys from `INTEGRATION_ENCRYPTION_KEY` and `INTEGRATION_ENCRYPTION_KEYS_JSON` (never returned in API responses or logs). Production multi-region deployments should back key storage with a managed KMS envelope (GCP Cloud KMS / AWS KMS).
- **Google Drive OAuth Scope Trade-offs (`drive.file`):** MVP defaults to non-restricted `drive.file` (user/admin selects specific files/folders); `drive.file` does **not** grant unrestricted access to pre-existing org Drive content that the user has not explicitly opened or shared with the app. Broad org-wide `drive.readonly` is a restricted Google scope requiring OAuth app verification and a CASA security assessment prior to general rollout.
- **Legacy `"default"` Development Data Policy:** Pre-M0 seeded/evaluated rows (`4` documents and `34` `logical_documents`) remain preserved under `organization_id = 'default'` for audit continuity and historical DB tests; production tenants operate strictly under Better Auth `organization.id` scopes with zero cross-tenant visibility.
- Automatic document rewriting and automatic cross-instrument claim replacement are intentionally out of scope: amendments are preserved alongside existing claims for human review.
- Bilingual Gazette PDFs whose parsed sections contain only Devanagari/non-Latin script on early pages are safely skipped as `skipped_unsupported_language` without wasting Gemini requests (`8` sections in Dark Patterns Guidelines, `8` in E-Commerce Rules 2020, `1` in Amendment Rules 2021).
- Strict substring grounding continues to quarantine model candidates that paraphrase or splice non-contiguous source sentences into `rejected_claim_candidates` (e.g., `3` in Dark Patterns, `8` in E-Commerce Rules 2020, `38` in CP Act 2019), trading recall on paraphrased spans for zero hallucinated citations in active claims.

See [M0 Integration Foundation & Security Architecture](./docs/m0-integration-foundation.md) and [M1 Google Drive Integration Guide](./docs/m1-google-drive-integration.md) for Google Cloud Console OAuth setup, `drive.file` boundaries, sync/webhook behavior, and RLS operations.

---

## Document Versioning, Policy Change Detection & Impact Intelligence

1. **Immutable Document Versioning:** Uploaded documents remain immutable blobs (`documents`), optionally grouped into `logical_documents` chains (`version_number`, `previous_version_id`) at upload time or via `POST /api/documents/:id/versions/link`.
2. **Policy Change Detection (`analyze.policy-change`):** Comparing `previousDocumentId` (`v1`) and `newDocumentId` (`v2`) pairs extracted grounded claims, flags numeric/duration/obligation/condition shifts (e.g., `7 calendar days` -> `14 calendar days`), added/removed/ambiguous rules while ignoring superficial wording changes, and stores verbatim `previous_evidence` and `new_evidence` snapshots in `claim_changes`.
3. **Organizational Impact Analysis (Sprint 2):** Every detected change traces both verified claim overlap and `organization_id`-scoped `knowledge_entities` / `knowledge_relationships`, enforces scope/jurisdiction/effective-window/exception compatibility guards, separates `relationshipType` (`direct` | `indirect` | `uncertain`), `impactCategory`, deterministic `confidence` (`confidenceFactors` + `confidenceRationale`), and independent operational consequence `severity` (`critical` | `high` | `medium` | `low` + `severityRationale`), never fabricating teams or processes when unlinked.
4. **Human Impact Review, Concurrency & Append-Only Audit History:** Findings enter `proposed` status in **Policy Changes & Impact Review** (filterable by document, category, classification, directness, severity, and review status) with side-by-side previous policy, revised policy, and affected document evidence. Explicit `POST /api/impact-findings/:findingId/approve` / `reject` actions execute inside PostgreSQL `FOR UPDATE` transactions with optimistic concurrency (`expectedVersion`), duplicate-submission protection (`idempotencyKey`), invalid-transition checks (`409 CONFLICT`), finding lineage versioning (`findingVersion` / `previousFindingId`) across subsequent policy revisions, and append-only `impact_review_decisions` preserving evidence snapshots, actions, comments, timestamps, and reviewer identity.
5. **Organizational Knowledge Engine, Temporal History & Hybrid Search:** Canonical entities (`knowledge_entities`, `knowledge_entity_aliases`) and evidence-backed relationships (`knowledge_relationships`) track governance, team/process impacts, supersession chains (`superseded` historical claims preserved cleanly with `superseded_at` / `superseded_by_claim_id`), and active cross-document contradictions (with disjoint-jurisdiction, scope, exception, and effective-window false-positive guards; always `proposed` for human confirmation). Hybrid retrieval (`GET /api/knowledge/search`) combines PostgreSQL `tsvector` GIN full-text search and `pgvector` `halfvec(1536)` HNSW similarity, filtering by organization, resolved entity, and temporal validity while excluding rejected and superseded claims unless explicitly requested.

### Database Migrations (`0000`–`0012`)

- `0000`–`0007`: `pgvector`, `documents`, `logical_documents`, `parse_attempts`, `document_sections`, `extraction_runs`, `claims`, `claim_evidence`, `claim_review_decisions`, `ai_usage_records`, `change_analyses`, `claim_changes`, `impact_findings`, `impact_review_decisions`, `extraction_section_outcomes`, `rejected_claim_candidates`.
- `0008`: Sprint 1 `knowledge_entities`, `knowledge_entity_aliases`, `knowledge_relationships`, claim temporal & `halfvec(1536)` HNSW + `tsvector` GIN search columns.
- `0009`: Sprint 2 `organization_id`, `impact_category`, `relationship_type`, `relationship_explanation`, rule summaries, `confidence_rationale`, `confidence_factors`, independent `severity` & `severity_rationale`, `finding_version`, `previous_finding_id`, optimistic lock `version`, and review audit `action`, `finding_version`, `evidence_snapshot`, and partial unique `(finding_id, idempotency_key)` protection.
- `0010`: M0 Better Auth (`user`, `session`, `account`, `verification`, `organization`, `member`, `invitation`), `logical_documents.organization_id`, tenant-scoped `documents_org_content_hash_uq`, dropped `'default'` SQL column defaults, non-superuser `tessivra_app` role (`NOSUPERUSER NOBYPASSRLS`), and `ENABLE`/`FORCE ROW LEVEL SECURITY` across all 18 domain tables.
- `0011`: M0 integration control plane (`integration_connections`, `integration_credentials`, `integration_sync_runs`, `integration_checkpoints`, `integration_events`, `external_resource_mappings`) with composite `(organization_id, connection_id)` foreign keys, active concurrent-sync partial unique index, `(connection_id, external_event_id)` deduplication, `tessivra_app` grants, and `ENABLE`/`FORCE ROW LEVEL SECURITY`.
- `0012`: M1 Google Drive support (`integration_oauth_states` with PKCE/state hash & `FORCE ROW LEVEL SECURITY`, plus extended `documents_mime_type_chk` supporting `text/csv` and `application/msword`).

### End-to-End Demonstration: 7-Day to 14-Day Refund Policy Change

1. Start PostgreSQL (`npm run db:up`), apply migrations (`npm run db:migrate`), and start the workspace (`npm run dev`).
2. In **Documents**, upload `refund-policy-v1.txt` (stating 7 calendar days), related `support-sop.txt`, `customer-faq.txt`, `support-template.txt`, and an unrelated `travel-expense-policy.txt`; allow parsing & extraction to finish.
3. Upload `refund-policy-v2.txt` (stating 14 calendar days), linking `previousDocumentId` to `refund-policy-v1.txt`.
4. In **Policy Changes**, select `refund-policy-v1.txt` -> `refund-policy-v2.txt` and click **Analyze Policy Change**.
5. Inspect the rule diff (`7 calendar days -> 14 calendar days`), confirm SOP/FAQ/Template appear as `Confirmed Outdated` + `Direct Impact` (`high severity`) while Travel Expense remains unflagged, inspect 3-way side-by-side evidence, add a review comment, and click **Approve** or **Reject** — verifying the persisted audit record under **Review History**.

---

## Quality & Testing Commands

```bash
npm test                                    # Run Vitest suites with mocked Gemini responses
$env:TESSIVRA_RUN_PG_TESTS="1"; npm test    # Include live PostgreSQL Drizzle integration tests
npm run test:e2e                            # Run Playwright browser E2E suite (built web app)
npm run typecheck                           # Strict TypeScript checks across workspaces
npm run lint                                # ESLint flat config checks
npm run format:check
npm run build                               # Compile API (tsc) and Web (vite build)
```
