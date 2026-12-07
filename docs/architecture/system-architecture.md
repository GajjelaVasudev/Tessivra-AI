# Tessivra AI — System Architecture

> **Status:** Architecture Blueprint (Pre-Implementation)  
> **Scope:** Modular monolith architecture, runtime boundaries, module responsibilities, end-to-end demonstration flow, REST API contracts, and planned MCP TypeScript SDK surface.

---

## 1. High-Level System Architecture

Tessivra AI is structured as a **TypeScript modular monolith** (separate Web UI, API server, and background Worker processes sharing typed domain modules and Drizzle schemas), backed by **PostgreSQL** as the single source of truth and a stateless **Python Docling Sidecar** for document parsing.

```mermaid
flowchart LR
    User["User / Reviewer (Browser)"] -->|HTTPS| Web["Frontend (React + Vite + TS + Tailwind + shadcn/ui)"]
    Agent["AI Coding / Ops Agent"] -->|MCP stdio / Streamable HTTP| MCP["MCP Server (Official MCP TS SDK)"]

    Web -->|REST + Cookies/Session| API["Backend API (Node.js + Express + TS + Zod)"]
    MCP -->|Internal Service / API| API

    API -->|Better Auth + Drizzle + RLS| PG[("PostgreSQL 16+\npgvector >= 0.8.0 + FTS + RLS + pg-boss")]
    API -->|Raw File Write/Read| Blob[("Object / Blob Storage\n(Local Volume -> S3/MinIO)")]
    API -->|Enqueue Jobs| PG

    Worker["Background Worker (Node.js + pg-boss)"] -->|Poll / Claim Jobs| PG
    Worker -->|Read Raw Bytes| Blob
    Worker -->|POST /internal/parse| Docling["Docling Python Sidecar\n(FastAPI + Uvicorn + Docling)"]
    Worker -->|Structured Extraction & Verification| Gemini["Gemini API\n(LLM + gemini-embedding-001)"]
    Worker -->|Drizzle + RLS (per-org tx)| PG
```

### 1.1 Component Responsibilities & Trust Boundaries

| Component | Runtime & Stack | Responsibilities | Trust Boundary |
| :--- | :--- | :--- | :--- |
| **Web Frontend** | React, Vite, TypeScript, Tailwind CSS, shadcn/ui | Document upload, policy/claim explorer, side-by-side evidence viewer (PDF page/bbox highlight, DOCX section view), conflict & impact review queue, approval actions, audit timeline. | Untrusted client. Never talks directly to PostgreSQL, Docling, or Gemini. |
| **API Server** | Node.js, Express, TypeScript, Zod, Better Auth | Session/auth verification (Better Auth), RBAC checks, upload validation, blob persistence, `pg-boss` job enqueueing, read/query endpoints, human approval mutations, REST API for UI/MCP. | Public/authenticated HTTP boundary. Enforces `withOrgContext()` (PostgreSQL RLS) on all tenant reads/writes. |
| **Worker Process** | Node.js, TypeScript, `pg-boss`, Drizzle ORM | Executes async ingestion, Docling sidecar calls, Gemini extraction/embedding/contradiction checks, entity resolution, graph impact traversal. | Internal worker. Never executes user-supplied SQL; wraps all DB writes in explicit per-`org_id` RLS transactions. |
| **Docling Sidecar** | Python 3.11+, FastAPI, Uvicorn, `docling` | Stateless conversion of PDF/DOCX/HTML/MD into `DoclingDocument` JSON + markdown + confidence metrics. Models pre-baked offline (`DOCLING_ARTIFACTS_PATH`). | **Internal private network only.** No DB access, no Gemini keys, `enable_remote_services=False`, `allow_external_plugins=False`, shared internal bearer token. |
| **PostgreSQL** | PostgreSQL 16+, `pgvector >= 0.8.0`, FTS (`tsvector`), `pg-boss` `[Finalized]` | Single source of truth: Better Auth (`uuid` IDs), documents/versions/attempts, sections/chunks, bi-temporal claims & lifecycle events, evidence & anchor events, knowledge graph (`kg_nodes`/`kg_edges`), conflicts, impacts, approvals, append-only `audit_events`. | Enforces tenant isolation via `ENABLE` + `FORCE ROW LEVEL SECURITY` (`tessivra_app` non-owner role), composite `(org_id, id)` FKs, `pgvector` iterative scan safety, and immutability via `BEFORE UPDATE/DELETE` triggers. |
| **Blob Storage** | Local disk volume (dev/MVP) behind S3-compatible interface | Stores immutable raw uploaded files addressed by `(org_id, sha256)` content hash. | Private; never directly exposed via public URLs. |
| **MCP Server** | Node.js + Official MCP TypeScript SDK | Exposes read/search/impact/conflict tools to external AI agents on behalf of an authenticated org member. | Calls internal domain services with the authenticated member's `org_id` and role permissions. |

> **Finalized vs. Open:** The runtime topology above is **finalized**. Deployment packaging starts as a single Docker Compose stack (`web`, `api`, `worker`, `docling`, `postgres`) suitable for a solo developer and scales horizontally by adding worker replicas.

---

## 2. End-to-End Flow: Refund Policy Demo (7 Days → 14 Days)

1. **Initial Baseline Upload:**
   - Admin uploads `refund-policy-v1.pdf` ("Customers may request a full refund within **7 days** of purchase") and related `support-sop.docx`, `customer-faq.md`, and `billing-escalation-guide.pdf`.
   - Express validates file headers/size, writes raw bytes to blob storage, creates `documents` + `document_versions` (`v1`) + `document_version_state` + initial `ingestion_attempts` (`stage = 'parse'`), and enqueues `ingest.parse` in `pg-boss`.
   - Worker sends file bytes to **Docling Sidecar** → receives `DoclingDocument` JSON (`page_no` + `bbox` for PDFs; `section_path` + `item_ref` for DOCX/MD) → stages `document_sections` & `document_chunks` under `parse_attempt_id` and publishes `active_parse_attempt_id` atomically.
   - Gemini extracts structured claims (`"Refund window is 7 days from purchase"`), verifies the verbatim quote exists in the section text, persists immutable `claim_versions` + `claim_lifecycle_events` (`proposed` / human `ratified`) + `claim_evidence` + `evidence_anchor_events` (`valid`), generates `gemini-embedding-001` (`1536`d `halfvec`) vectors, resolves entities (`Refund Policy`, `Customer Support Team`, `Billing Process`), and proposes `kg_edges` + `kg_edge_lifecycle_events`. Human reviewer confirms key ownership/dependency edges (`approvals` + `kg_edge_lifecycle_events`, `current_status = 'confirmed'`).
2. **Policy Change Upload (`v2`):**
   - User uploads `refund-policy-v2.pdf` ("Customers may request a full refund within **14 days** of purchase", effective `2027-01-01`).
   - Ingestion parses `v2`, computes section diffs against `v1`'s published sections, detects the modified refund-window section, and creates a new immutable `claim_versions` row (`effective_from = 2027-01-01`) linked to `v2`'s `claim_evidence` (and appends `reverify`/`lost` events to `evidence_anchor_events` on changed/removed prior sections).
3. **Change, Contradiction & Impact Detection:**
   - `analyze.impact` runs contradiction screening first: filters candidate claims via co-location (shared entity `Refund Window` / `Refund Policy` + `pgvector >= 0.8.0` iterative HNSW + FTS), passes prompt-local labeled candidates (`c1`, `c2`, `d1`) to Gemini, and detects:
     - **Version Supersession (`time_varying`):** `v1` (7 days) vs `v2` (14 days) on the same policy (`conflicts` + `conflict_lifecycle_events`).
     - **Cross-Document Contradictions (`fixed`):** `support-sop.docx` ("Reject refund requests after 7 calendar days") and `customer-faq.md` ("Refunds are available for 7 days") contradict the new 14-day rule.
   - Next, `analyze.impact` runs a deterministic unrolled hop-by-hop SQL traversal (`depth <= 3`, per-hop `LATERAL LIMIT 50` fan-out guard, ordered `2,000`-row cap with explicit overflow detection) across **`confirmed`** `kg_edges` from `Refund Policy` and `Refund Window`, joined with explicit `org_id` equality via `provenance_refs` to active `document_sections` & `documents` → persists `impact_assessments` (`truncated`, `completeness_status`) + `impact_lifecycle_events` (`event_seq`) with verbatim `claim_evidence` quotes and graph path arrays.
4. **Human Review & Audit:**
   - Reviewer inspects each conflict and impact item side-by-side with PDF page/bbox highlights and DOCX section quotes, submits typed `approvals` (appending `ratified`/`superseded` rows with serialized per-aggregate `event_seq` to `claim_lifecycle_events` so `v2` becomes head and `v1` expires cleanly on `2027-01-01` without mutating `claim_versions`), resolves conflicts (`conflict_lifecycle_events`), confirms/dismisses impacts (`impact_lifecycle_events`), and triggers SOP/FAQ update tasks.
   - Every extraction, conflict creation, approval, lifecycle transition, and supersession appends an immutable row to `audit_events`.

---

## 3. Modular Monolith Design (`apps/api` + `apps/worker` + `packages/shared`)

Inside the TypeScript backend, domain boundaries are organized into strict modules (inspired by Lockstep's clean service separation, without cross-module raw SQL leaks):

| Module | Owns Tables / Primitives | Public Service Interface | Key Invariants |
| :--- | :--- | :--- | :--- |
| **`auth-orgs`** | Better Auth tables (`user`, `session`, `account`, `organization`, `member`, `invitation`, all `uuid` PKs), `org_settings` | `requireSession()`, `withAuthUserContext()`, `verifyMembership()`, `withOrgContext()`, `requireRole()` | 6-step auth bootstrap under `tessivra_connector` (`NOINHERIT`, transaction-local `app.current_user_id`), `SET LOCAL ROLE tessivra_app` inside `withOrgContext()`, `FORCE ROW LEVEL SECURITY`; `generateId: "uuid"`. |
| **`documents`** | `documents`, `document_versions`, `document_version_state` | `createDocumentVersion()`, `getDocument()`, `diffDocumentVersions()` | Raw file hashes deduplicate identical uploads; `documents.current_version_id` constrained to same `(org_id, document_id)`; `document_version_state` active attempts stage/version-constrained (`FOR UPDATE` fenced). |
| **`ingestion`** | `pg-boss` queues, `ingestion_attempts`, `document_version_state` | `enqueueStageJob()`, `handleStageResult()`, `triggerManualRerun()` | Separates logical `<stage>_generation` from individual `attempt_number` executions; canonical per-generation `singletonKey = "<stage>:" + documentVersionId + ":gen:" + jobGeneration`; fences superseded generations & rotated upstream attempts (`upstream_attempt_id`) while allowing repeated queue redeliveries. |
| **`parsing-client`** | *(Stateless HTTP client)* | `parseViaDoclingSidecar()` | Enforces timeouts, Zod schema validation on Docling JSON, explicit `DocumentLimits`. |
| **`normalization`** | `document_sections`, `document_chunks` | `normalizeDoclingDocument()` | Staged per `(org_id, document_version_id, parse_attempt_id)` (`ON DELETE RESTRICT`, append-only); chunks & parent sections constrained to matching parse attempt. |
| **`evidence`** | `claim_evidence`, `evidence_anchor_events`, `provenance_refs` | `verifyQuoteInSection()`, `revalidateAnchors()` | `claim_evidence` & `provenance_refs` enforce `(org_id, document_version_id, section_id)` composite FK; `claim_evidence FOR UPDATE` serializes `evidence_anchor_events.event_seq`. |
| **`claims`** | `claims`, `claim_versions`, `claim_lifecycle_events` | `proposeClaimVersion()`, `ratifyOrSupersedeClaim()`, `queryClaimsAtTime()` | `claims.current_version_id` constrained to `(org_id, claim_id, id)`; `claims FOR UPDATE` serializes `event_seq` + post-lock `GREATEST(clock_timestamp(), last_event_at)`; full-snapshot effective bounds. |
| **`entities`** | `kg_nodes`, `entity_aliases` | `resolveOrCreateEntity()`, `mergeAliases()` | Hybrid `pgvector` (`iterative_scan`) + FTS candidate lookup + Gemini disambiguation; preserves canonical IDs across doc edits. |
| **`knowledge-graph`** | `kg_edges`, `kg_edge_lifecycle_events` | `upsertProposedEdge()`, `confirmEdge()`, `supersedeEdge()`, `getBoundedNeighborhood()` | Only `current_status = 'confirmed'` edges drive alerts; `kg_edges FOR UPDATE` serializes `event_seq`; preserves human confirmations, rejections, and supersession chains. |
| **`change-detection`** | `document_version_diffs` (computed/cached diffs over `active_parse_attempt_id`) `[Proposed]` | `detectSectionChanges()` | Matches published sections across document revisions by structural path + heading + content hash before calling Gemini. |
| **`contradictions`** | `conflicts`, `conflict_lifecycle_events` | `runContradictionReview()`, `resolveConflict()` | Prompt-local ID grounding (`c1`, `d1`); canonical ordering `claim_a_version_id < claim_b_version_id`; `conflicts FOR UPDATE` serializes `event_seq`; preserves human resolutions. |
| **`impact`** | `impact_assessments`, `impact_lifecycle_events` | `computeImpactForChange()`, `ackImpact()` | Deterministic ordered hop-unrolled traversal (`depth <= 3`, `LATERAL LIMIT 50`, overflow detection, `truncated`/`completeness_status`, explicit `org_id` joins) + serialized `event_seq`. |
| **`approvals`** | `approvals` | `submitDecision()`, `ratifyClaimVersion()` | Append-only typed composite FKs (`claim_version_id | conflict_id | impact_assessment_id | kg_edge_id`); locks parent aggregate `FOR UPDATE` and writes `approvals` + `<entity>_lifecycle_events` + `audit_events`. |
| **`audit`** | `audit_events` | `appendAuditEventTx()`, `exportAuditTrail()` | Database trigger blocks `UPDATE`/`DELETE`; uses `clock_timestamp()`; written in same tx as state change. |
| **`mcp`** | *(Stateless adapter)* | `createMcpServer()` | Read-focused + human-gated proposal tools using `@modelcontextprotocol/sdk`. |

---

## 4. REST API & Planned MCP Tool Surface

### 4.1 Core REST API Contracts (Express + Zod) `[Proposed]`
All `/api/v1/*` routes (except `/api/auth/*` handled by Better Auth and `/healthz`, `/readyz`) require an active Better Auth session and `activeOrganizationId`.

| Method & Path | Role | Request / Query | Response (`200`/`201`/`202`) & Persistence |
| :--- | :--- | :--- | :--- |
| `POST /api/v1/documents/upload` | `editor+` | `multipart/form-data`: `file`, `title?`, `docType` (`policy|sop|faq|guide`), `documentId?` (new version), `effectiveFrom?` | `202`: `{ documentId, versionId, versionNumber, jobGeneration: 1, attemptId, jobId, status: "queued" }` *(creates `document_versions`, `document_version_state`, `ingestion_attempts`, `audit_events`)* |
| `POST /api/v1/documents/:id/versions/:versionId/reparse` | `editor+` | `{ forceExtract?: boolean, reason? }` | `202`: `{ versionId, jobGeneration, attemptId, attemptNumber, jobId, status: "queued" }` *(increments `parse_generation` + appends queued `ingestion_attempts` without disturbing `active_parse_attempt_id`)* |
| `GET /api/v1/documents` | `viewer+` | `?docType=&status=&q=&limit=&cursor=` | `{ items: DocumentSummary[], nextCursor }` |
| `GET /api/v1/documents/:id/versions/:versionId` | `viewer+` | — | `{ version, state, attempts[], activeSections[], confidence }` |
| `GET /api/v1/documents/:id/diff` | `viewer+` | `?fromVersionId=&toVersionId=` | `{ sectionDiffs[], claimDiffs[] }` |
| `GET /api/v1/claims` | `viewer+` | `?status=&effectiveAt=&recordedAt=&entityId=&q=` | `{ items: ClaimWithDerivedState[] }` |
| `GET /api/v1/claims/:id/history` | `viewer+` | — | `{ claim, versions[], lifecycleEvents[], evidence[] }` |
| `POST /api/v1/search` | `viewer+` | `{ query, asOfDate?, recordedAt?, docTypes?, limit? }` | `{ claims[], chunks[], entities[] }` (Hybrid RRF) |
| `GET /api/v1/conflicts` | `viewer+` | `?status=open|resolved|dismissed|superseded_by_revision&kind=time_varying|fixed` | `{ items: ConflictWithEvidence[] }` |
| `POST /api/v1/conflicts/:id/resolve` | `reviewer+` | `{ resolution: "accept_new" | "keep_existing" | "dismiss", selectedClaimVersionId?, expectedVersion, reason }` | `{ approvalId, conflict, lifecycleEventId, updatedClaimLifecycleEvents[], auditEventId }` *(appends `approvals` + `conflict_lifecycle_events` + CAS update)* |
| `GET /api/v1/impacts` | `viewer+` | `?documentVersionId=&status=` | `{ items: ImpactAssessmentWithPaths[] }` |
| `POST /api/v1/impacts/:id/ack` | `reviewer+` | `{ decision: "confirmed" | "not_applicable", expectedVersion, note? }` | `{ approvalId, impact, lifecycleEventId, auditEventId }` *(appends `approvals` + `impact_lifecycle_events` + CAS update)* |
| `POST /api/v1/graph/edges/:id/confirm` | `reviewer+` | `{ status: "confirmed" | "rejected", expectedVersion, validFrom?, validTo?, note? }` | `{ approvalId, edge, lifecycleEventId, auditEventId }` *(appends `approvals` + `kg_edge_lifecycle_events` + CAS update)* |
| `POST /api/v1/approvals` | `reviewer+` | Unified approval dispatcher: `{ targetKind: "claim_version"|"conflict"|"impact_assessment"|"kg_edge", targetId, verdict, expectedVersion, effectiveFrom?, effectiveTo?, note? }` | `{ approval, lifecycleEventId, resultingStatus, auditEventId }` *(writes typed `approvals` FK + target `<entity>_lifecycle_events` + `audit_events`)* |
| `GET /api/v1/audit` | `viewer+` | `?entityKind=&entityId=&limit=&cursor=` | `{ events: AuditEvent[] }` |

### 4.2 Planned MCP TypeScript SDK Tool Surface (Design Only)
Using `@modelcontextprotocol/sdk`, Tessivra will expose a scoped MCP server for AI agents (e.g., support/ops copilots or developer assistants):

| MCP Tool | Purpose | Key Inputs | Guardrails |
| :--- | :--- | :--- | :--- |
| `search_org_knowledge` | Hybrid retrieval over active/historical claims & document sections | `query`, `asOfDate?`, `scopeEntity?`, `limit?` | Read-only; returns verbatim quotes + `EvidenceAnchor`s. |
| `get_claim_with_evidence` | Fetch full claim history, effective window, and verbatim citations | `claimId`, `includeHistory?` | Read-only; enforces caller's org RLS. |
| `check_proposed_change_impact` | Dry-run impact & contradiction preview for proposed policy text | `proposedRuleText`, `targetPolicyId?`, `effectiveFrom?` | Advisory only (`proposed` / dry-run); never writes binding state. |
| `list_open_conflicts` | Retrieve unresolved policy/document contradictions | `documentId?`, `status?` | Read-only; includes both sides' verbatim evidence. |
| `get_affected_teams_and_docs` | Traverse confirmed graph edges to list impacted teams, processes, and docs | `entityOrPolicyId`, `maxHops?` (capped at 3) | Only traverses `current_status = 'confirmed'` edges; surfaces `is_truncated` warnings if capped. |
| `explain_finding` | Return structured evidence path (claim -> edge -> doc anchor -> quote) | `findingKind` (`conflict|impact`), `findingId` | Deterministic DB assembly; never fabricates citations. |
