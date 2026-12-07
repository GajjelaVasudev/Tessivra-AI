# Graphiti & Cognee — Technical Investigation & Architecture Decision for Tessivra AI

> **Research Scope:** Source-code reverse-engineering of `getzep/graphiti` and `topoteretes/cognee` for **Tessivra AI** (Task 03). Every technical finding below is verified directly against inspected source files, distinguishing implemented behavior from docstrings/documentation claims.

---

## 1. Inspected Repositories & Exact Commits

| Project | Repository | Inspected Commit Hash | Commit Date & Subject | Version | License |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Graphiti** | `https://github.com/getzep/graphiti` | `736cc2a1bf96a375242c94d2642b5ecb1b1fe1e2` | `2026-12-01 09:22:21 -0800` — `test: check that the read gets the edge endpoints from the relationship` | `0.32.1` (`pyproject.toml`) | Apache-2.0 (`LICENSE`) |
| **Cognee** | `https://github.com/topoteretes/cognee` | `f63e43e4bc7df671ed3ca32a3dc4cdec616fb805` | `2026-11-28 15:56:50 -0500` — `chore: make mcp release workflow run on dev as well (#6922)` | `1.6.11` (`pyproject.toml`) | Apache-2.0 (`LICENSE`) |

---

## 2. Investigation A — Graphiti (`graphiti-core`)

### 2.1 Architecture & Core Modules
Graphiti is an async Python (`>=3.10,<4`) library centered on building and querying an episodic, bi-temporal property graph:
- **Orchestrator (`graphiti_core/graphiti.py`):** `Graphiti` coordinates episode ingestion (`add_episode`, `add_episode_bulk`, `add_triplet`, `remove_episode`), community clustering (`build_communities`), saga summarization (`summarize_saga`), and search (`search`, `search_`).
- **Graph Drivers (`graphiti_core/driver/`):** Abstract `GraphDriver` (`driver.py#L59-L63`) supporting `GraphProvider.NEO4J`, `FALKORDB`, `NEPTUNE`, and `RELATE` (with separate Cypher/operation modules per provider). **There is no PostgreSQL or pgvector driver.**
- **Extraction & Maintenance (`graphiti_core/utils/maintenance/`):** `node_operations.py` (entity extraction, summary generation, dedup), `edge_operations.py` (relation extraction, edge dedup, contradiction invalidation), `temporal_edge_utils.py`, `community_operations.py`.
- **Concurrent Ingestion (`graphiti_core/ingestion/`):** `ConcurrentIngestor` (`scheduler.py`), `change_set.py` (`ResolutionTrace`), `sqlite_state_store.py`.
- **LLM, Embedder & Reranker Clients:** `graphiti_core/llm_client/` (OpenAI, Anthropic, Groq, Gemini via `google-genai`, GLiNER2, Jev), `embedder/` (OpenAI, Azure, Gemini, Voyage), `cross_encoder/` (OpenAI, Gemini, BGE).

### 2.2 Entity, Episode & Relationship Data Models
- **Nodes (`graphiti_core/nodes.py`):**
  - `EpisodicNode` (`#L245`): Raw ingested input (`source: EpisodeType` = `message | json | text | fact_triple`), `content`, `source_description`, `valid_at`, `created_at`, `group_id`.
  - `EntityNode` (`#L499`): Resolved entity with `name`, `labels`, `name_embedding`, `summary`, `attributes: dict[str, Any]`, `group_id`.
  - `CommunityNode` & `SagaNode`: Higher-level graph clusters and chronological episode chains (`HasEpisodeEdge`, `NextEpisodeEdge`).
- **Edges (`graphiti_core/edges.py`):**
  - `EpisodicEdge` (`#L138`): `(:Episodic)-[:MENTIONS]->(:Entity)` linking episodes to mentioned entities.
  - `EntityEdge` (`#L258`): `(:Entity)-[:RELATES_TO]->(:Entity)` carrying `name` (relation type), `fact` (natural-language statement), `fact_embedding`, `episodes: list[str]` (source episode UUIDs), `attributes`, and four timestamps: `created_at`, `valid_at`, `invalid_at`, `expired_at` (plus `reference_time`).

### 2.3 Temporal & Historical Knowledge Handling
Graphiti implements a **bi-temporal model** (`edges.py#L266-L286`):
- **Valid time (`valid_at` → `invalid_at`):** When the fact held true in the domain world.
- **Transaction time (`created_at` → `expired_at`):** When Graphiti recorded or marked the edge as invalidated.
- **Future-tense normalization (`graphiti_core/utils/maintenance/temporal_edge_utils.py#L39-L96`):** `normalize_future_temporal_bounds()` uses regex heuristics (`_FUTURE_ASSERTION_RE`, `_DEADLINE_RE`, `_ONGOING_STATE_END_RE`) so planned/promised future facts use `reference_time` as `valid_at` and do not treat soft deadlines ("will complete by Friday") as `invalid_at`.

**Can Graphiti's temporal facts represent organizational policy changes accurately?**
- **Partially, at the interval-tracking level:** Separating domain effectivity (`valid_at`/`invalid_at`) from system history (`created_at`/`expired_at`) is well suited to modeling "Policy Rule v1 was effective Jan–Jun, superseded in July" while preserving audit history.
- **Insufficient on its own for Tessivra:**
  1. Graphiti models knowledge as binary `(source_entity) -[fact]-> (target_entity)` edges rather than multi-clause policy rules/claims tied to document structure.
  2. When a contradiction is detected, `resolve_edge_contradictions()` (`edge_operations.py#L795-L830`) **automatically sets `invalid_at` and `expired_at` during ingestion**—there is no `proposed`/`contested`/`human_approved` state machine.
  3. Provenance is only `episodes: list[str]` (an episode UUID), lacking verbatim quote spans, document revision IDs, page numbers, bounding boxes, or section paths.

### 2.4 Extraction, Entity Resolution, Contradiction & Retrieval
- **Episode Ingestion (`Graphiti.add_episode` in `graphiti.py#L1630-L1860`):**
  1. Retrieves prior episodes (`RELEVANT_SCHEMA_LIMIT`) for context.
  2. Extracts candidate `EntityNode`s (`extract_nodes`, with density-based chunking in `helpers.py#L54-L64`) and resolves them against existing entities (`resolve_extracted_nodes`).
  3. Extracts `EntityEdge`s (`extract_edges` in `edge_operations.py#L139`), enforces custom Pydantic `entity_types`/`edge_types` signatures (`enforce_edge_type_signatures`), and generates `fact_embedding`.
- **Contradiction & Invalidation (`edge_operations.py#L520-L664`, `prompts/dedupe_edges.py`):**
  - Runs two hybrid searches (`EDGE_HYBRID_SEARCH_RRF`): one filtered to the exact endpoint pair (`_pair_search_filter` + `_same_pair_edges`) for duplicate detection, and one graph-wide for invalidation candidates.
  - Calls the LLM with `dedupe_edges.resolve_edge` (`dedupe_edges.py#L44-L115`), which explicitly instructs the LLM *not* to mark progress/status updates as contradictions of ownership/assignment facts, requiring mutually exclusive current-state evidence.
  - `_apply_temporal_invalidation()` expires older overlapping edges (`expired_at = utc_now()`, `invalid_at = resolved_edge.valid_at`), or expires the incoming edge if a stored candidate starts later.
- **Retrieval (`graphiti_core/search/search.py`):** Supports concurrent search across edges, nodes, episodes, and communities using cosine similarity, BM25/Lucene full-text (`lucene_sanitize`), BFS neighborhood expansion, `SearchFilters` (`valid_at`, `invalid_at`, `created_at`, `expired_at`, `node_labels`, `edge_types`), and rerankers (RRF, MMR, node distance, episode mentions, cross-encoder).

### 2.5 Security, Testing & Maintenance
- **Tenancy/Isolation:** Scoped by `group_id: str` validated via `validate_group_id()` (`helpers.py`) and `SAFE_CYPHER_IDENTIFIER_PATTERN` for label safety; no RBAC, user auth, or row-level security.
- **Testing:** `pytest` + `pytest-asyncio`, unit tests and integration tests (`tests/ingestion/test_concurrent_ingestion_falkordblite_int.py`, `tests/evals/`). Note `pyproject.toml#L21` includes `posthog>=3.0.0` telemetry (`graphiti_core/telemetry/`).

---

## 3. Investigation B — Cognee (`cognee`)

### 3.1 Architecture & Core Modules
Cognee is a full-stack Python (`>=3.10,<3.15`) RAG/graph-memory platform combining ingestion pipelines, storage adapters, user/ACL management, and a FastAPI server:
- **Public API & Server (`cognee/api/v1/`):** FastAPI routers for `add`, `cognify`, `search`, `datasets`, `delete`, `forget`, `improve`, `conflicts`, `agents`, `integrations`, and `api_keys`.
- **Pipelines (`cognee/modules/cognify/`, `cognee/modules/pipelines/`):** Task-graph orchestration (`Task`, `run_memory_pipelines`, `DataItemExecutor`).
- **Storage Abstractions (`cognee/infrastructure/databases/`):**
  - Relational: SQLAlchemy + Alembic (`aiosqlite` default, Postgres optional).
  - Vector: `lancedb` (default), `pgvector` (`PGVectorAdapter.py`), `turso`.
  - Graph: `ladybug==0.22.3` (default embedded graph DB, replacing Kuzu), `neo4j`, `neptune`, `turso`, and **`postgres_demo/`** (explicitly documented in `cognee/infrastructure/databases/graph/postgres_demo/adapter.py#L3-L6` as *"DEMO: Using Postgres as a graph store is currently a demo feature and is not production-ready"*).
- **LLM & Embeddings (`cognee/infrastructure/llm/`, `databases/vector/embeddings/`):** `LLMGateway` backed by `litellm>=1.102.2`, `fastembed` (`onnxruntime`) for local default embeddings, plus optional GLiNER2 (`cognee/modules/cognify/config.py`).

### 3.2 Document Ingestion, Processing & Extraction
- **Document Classification (`cognee/tasks/documents/classify_documents.py#L24-L66`):**
  - `PdfDocument.py` uses **`pypdf.PdfReader`** (`page.extract_text()`)—plain text extraction only, with **no layout analysis, no OCR, and no table reconstruction**.
  - `DOCX`, `DOC`, `RTF`, `PPTX`, `XLSX`, `ODT` all route to `UnstructuredDocument.py`, which requires the optional `unstructured` library (`unstructured.partition.auto.partition`) and flattens all elements into `"\n\n".join([str(el) for el in elements])`.
- **Cognify Pipeline (`cognee/api/v1/cognify/cognify.py`, `cognee/tasks/graph/extract_graph_from_data.py`):**
  - Chunks text (`DefaultChunkEngine` / `TextChunker` / `LangchainChunker`), attaches regex/dateparser temporal hints (`_temporal_hints_for`), extracts `KnowledgeGraph` nodes/edges via `extract_content_graph` (with optional OWL/RDF ontology resolution via `rdflib`), optionally summarizes (`summarize_text` or `build_summary_from_extraction`), and persists `DataPoint`s via `add_data_points`.

### 3.3 Temporal Handling, Provenance & Conflict Review (Notable Findings)
1. **Temporal Graph Deprecation (`cognify.py#L69-L78`):**
   - `TEMPORAL_COGNIFY_DEPRECATED` explicitly states that `cognee 1.6.2` was the last release where `temporal_cognify=True` built an event graph; since `1.6.3`, the flag is stripped and ignored.
   - Today, `cognify()` extracts dates as `Timestamp` nodes, and `TemporalHybridRetriever` (`cognee/modules/retrieval/temporal_hybrid_retriever.py`) runs `HybridRetriever`, extracts a query time window, fetches `Timestamp`-anchored chunks (`get_temporal_anchors`), and reranks by window tightness (`tightness_rank`)—falling back to plain hybrid search if no window or anchors exist.
2. **Conflict Detection & Human Resolution (`cognee/tasks/memify/review_conflicts/`, `cognee/modules/conflicts/`):**
   - Runs as part of `improve()` / `memify`: groups facts per subject entity (`select_review_facts.py`), renders a **prompt-local label map** (`n1` nodes, `r1`/`s1` facts, `d1` documents, `f1` conflicts in `build_review_prompt.py#L124-L160`) so the LLM (`review_entities.py`) cannot invent unshown IDs (`accept_review.py` validates every returned label).
   - Classifies conflicts as `kind: Literal["time_varying", "fixed"]` (`schema.py#L16`) and marks facts as `current`, `superseded`, or `conflicting`.
   - Exposes `GET /api/v1/conflicts` and `POST /api/v1/conflicts/{conflict_id}/resolve` (`get_conflicts_router.py`), persisting `FactConflict` nodes and `write_pending` markers (`write_conflicts.py`). Crucially, `_preserve_user_resolutions()` (`write_conflicts.py#L51-L114`) guarantees that automated re-reviews **never overturn a `resolution_source == "user"` decision** while its selected evidence still exists.
3. **Chunk-Scoped Refcounted Provenance (`cognee/infrastructure/databases/provenance/source_refs.py`, `cognee/tasks/provenance/record_provenance.py`):**
   - Stamps graph/vector artifacts with `v2` chunk keys (`make_chunk_source_ref_key(dataset_id, data_id, chunk_id)`), enabling incremental updates/deletions without deleting shared entities referenced by other chunks (`provenance_delete_planner.py`).
   - Optional `PROVENANCE_TRACKING` (`default off`) writes one audit ledger row per `Data` item (`record_provenance.py`).

### 3.4 PostgreSQL / pgvector & Background Jobs
- **`PGVectorAdapter.py`:** Well-engineered pgvector patterns—uses `halfvec` (supports up to `4000` dims vs `2000` for `vector` under HNSW), tunes HNSW (`_HNSW_M = 8`, `_HNSW_EF_CONSTRUCTION = 64`, `_HNSW_DEFAULT_EF_SEARCH = 100`), uses binary `asyncpg` copy/write pools, and sorts rows by canonical UUID (`_row_order`) before multi-row `INSERT ... ON CONFLICT DO UPDATE` to eliminate concurrent write deadlocks (`#L135-L147`).
- **Background Execution (`cognee/infrastructure/background_tasks.py`):** Relies on an in-process `asyncio.Task` set (`_BACKGROUND_TASKS`) and dataset locks (`dataset_lock`), **not** a durable database-backed job queue.

### 3.5 Security, Multi-Tenancy & Testing
- **Auth & Multi-Tenancy:** Uses `fastapi-users[sqlalchemy]`, `Tenant`/`Role`/`ACL` tables (`cognee/modules/users/models/`), and `ContextVar` database switching (`context_global_variables.py`). Under `ENABLE_BACKEND_ACCESS_CONTROL=true`, `PGVectorSharedDatasetDatabaseHandler.py` creates a dedicated Postgres schema `ds_<dataset_id>` per dataset and pins `search_path` (no PostgreSQL RLS).
- **Web Scraper SSRF:** `cognee/tasks/web_scraper/ssrf_protection.py` guards remote URL crawling; `integrations/crypto.py` uses AES-256-GCM (`cryptography`) for OAuth credentials.
- **Testing:** Extensive `cognee/tests/` suite (unit, API, CLI, multi-tenant ACL e2e, backwards-compatibility seed/verify).

---

## 4. Comparative Matrix

| Capability | Graphiti (`0.32.1`) | Cognee (`1.6.11`) | Tessivra AI Requirement |
| :--- | :--- | :--- | :--- |
| **Temporal knowledge** | **Strong:** Bi-temporal `EntityEdge` (`valid_at`, `invalid_at`, `created_at`, `expired_at`) + future-tense normalization. | **Basic:** `temporal_cognify` event graph deprecated (`1.6.3+`); uses `Timestamp` nodes + window reranking (`TemporalHybridRetriever`). | Track effective dates, document versions, historical state, and point-in-time queries. |
| **Evidence provenance** | **Coarse:** `episodes: list[str]` UUIDs on `EntityEdge`; no verbatim quote span or doc coordinates. | **Medium:** `v2` chunk `source_refs` (`dataset:data:chunk`) + optional per-`Data` item audit ledger; no page/bbox/quote verification. | Exact source evidence: doc revision, page/bbox (PDF) or section path (DOCX), and verified verbatim quote. |
| **Entity resolution** | **Strong:** Hybrid search + LLM dedup (`resolve_extracted_nodes`) + optional identity properties / attributes. | **Medium:** Deterministic node IDs + optional OWL/RDF `OntologyResolver` + `consolidate_entity_descriptions`. | Resolve canonical teams, policies, systems, roles, and processes across documents without silent over-merging. |
| **Claim versioning** | **Implicit:** New edges invalidate old edges (`expired_at`, `invalid_at`), rather than CAS-versioned claim records. | **Partial:** `FactConflict` marks facts `current`/`superseded`, but edges lack structured version numbers. | Versioned claims/rules linked to document revisions with immutable audit history. |
| **Contradiction detection** | **Implemented:** LLM `resolve_edge` prompt (`dedupe_edges.py`) auto-invalidates overlapping contradicted edges at ingest. | **Implemented:** `review_conflicts` (`time_varying | fixed`, prompt-label grounding, `FactConflict` nodes). | Detect policy/document contradictions, distinguish temporal updates from true conflicts, and explain with evidence. |
| **Relationship management** | **Native Graph:** Neo4j / FalkorDB / Neptune / Relate property graphs (`RELATES_TO`, `MENTIONS`, `Community`). | **Multi-DB Graph:** Ladybug / Neo4j / Neptune (`postgres_demo` is explicitly non-production). | Model policies ↔ claims ↔ entities ↔ teams ↔ processes inside PostgreSQL + Drizzle. |
| **Document ingestion** | **None:** Accepts raw `text`/`json`/`message` strings (`EpisodicNode`); no PDF/DOCX parser. | **Weak:** `pypdf` (`extract_text()` only) for PDF; optional `unstructured` plain-text flatten for DOCX. | **Docling Python sidecar** (layout, OCR, TableFormer tables, heading hierarchy, PDF bboxes). |
| **Hybrid retrieval** | **Strong:** Vector + BM25 + BFS + RRF/MMR/cross-encoder rerankers + temporal `SearchFilters`. | **Strong:** `HybridRetriever` / `TemporalHybridRetriever` (chunks, entities, facts, graph traversal). | PostgreSQL `pgvector` + Postgres Full-Text Search (`tsvector`) + SQL graph traversal + reranking. |
| **PostgreSQL compatibility** | **None:** Requires Neo4j, FalkorDB, Neptune, or Relate. | **Partial:** `PGVectorAdapter` is solid, but `postgres_demo` graph adapter is explicitly **demo-only**. | **100% PostgreSQL** (`pgvector`, FTS, Drizzle ORM, `pg-boss`, PostgreSQL RLS). |
| **Human approval workflows** | **None:** Auto-invalidates edges without human review. | **Partial:** `/api/v1/conflicts/{id}/resolve` + `_preserve_user_resolutions()` protects user choices. | First-class human review/approval queues, ratification states, and audit logs. |
| **Multi-tenancy & authorization** | **Minimal:** String `group_id` partition only; no auth/RBAC/RLS. | **App-level:** `fastapi-users` + ACL tables + per-dataset schemas (`ds_<id>`); no Postgres RLS. | **Better Auth + PostgreSQL RLS** (`org_id` tenant isolation enforced at DB level). |
| **Operational complexity** | **Medium-High:** Adds Python runtime + Neo4j/FalkorDB graph database alongside Postgres. | **High:** Heavy Python stack (`ladybug`, `lancedb`, `litellm`, `dlt`, `fastapi-users`, `enola-cli`, etc.) + non-Postgres graph DB for production. | Lean **Node.js/Express + TypeScript + PostgreSQL + `pg-boss` + Docling sidecar**. |

---

## 5. Licensing & Dependency Evaluation

- **Licenses:** Both Graphiti and Cognee are **Apache-2.0**, permitting pattern adaptation and code reference (with standard attribution if code is copied verbatim).
- **Dependency Burden:**
  - Embedding **Graphiti** requires running a separate graph database (Neo4j/FalkorDB) in production, duplicating data outside PostgreSQL RLS, and managing a second Python AI orchestration layer alongside Docling.
  - Embedding **Cognee** pulls dozens of heavy, fast-moving dependencies (`ladybug==0.22.3`, `lancedb`, `pylance`, `litellm`, `fastembed`, `onnxruntime`, `dlt`, `fastapi-users`, `enola-cli`) and still warns against using its Postgres graph adapter in production (`postgres_demo/adapter.py#L3-L6`).
- **Stack Alignment:** Tessivra's finalized stack already covers every infrastructure layer these frameworks bundle: **Docling** (parsing) > Cognee `pypdf`/`unstructured`; **`pg-boss`** (durable jobs) > Cognee `asyncio.Task`; **Better Auth + Postgres RLS** > Cognee `fastapi-users` + schema-per-dataset; **Node.js + Zod + Gemini SDK** > `litellm` + Pydantic wrappers.

---

## 6. Architecture Decision: **Option D — Combine Selected Patterns Without Embedding Either Framework**

### Decision Rationale
We recommend **Option D** (implementing Tessivra's own TypeScript/PostgreSQL knowledge engine with **Drizzle + pgvector + FTS + `pg-boss` + Gemini**, while selectively adopting proven patterns from **Graphiti**, **Cognee**, and **Lockstep**):

1. **Zero non-PostgreSQL storage drift:** Keeping nodes, edges, claims, versions, chunks, `pgvector` embeddings, `tsvector` FTS, `pg-boss` jobs, and `audit_events` inside **one PostgreSQL database with RLS** preserves ACID transactions, joinability, and tenant isolation—which neither Graphiti (no Postgres driver) nor Cognee (`postgres_demo` graph warning) provides.
2. **Domain fit over chat-memory fit:** Graphiti is optimized for conversational agent memory (auto-expiring chat facts); Cognee is optimized for general-purpose Python RAG. Neither natively supports Docling's PDF bounding-box/section anchors, verbatim quote verification, or human ratification gates for organizational policies.
3. **Lower operational cost & higher maintainability:** The Python footprint stays strictly isolated to the stateless **Docling parsing sidecar**, while all domain logic, Zod schemas, Gemini calls, contradiction review, and MCP tools live in one typed **TypeScript** codebase.

### Concrete Patterns to Adapt (and What to Reject)

| Source | Patterns to Adapt into Tessivra (TypeScript / Postgres) | What to Reject / Leave Behind |
| :--- | :--- | :--- |
| **From Graphiti** | 1. **Bi-temporal claim intervals** (`effective_from`/`effective_to` + `created_at`/`superseded_at`) and `normalize_future_temporal_bounds` heuristics (`temporal_edge_utils.py`).<br>2. **Contradiction prompt guardrails** (`dedupe_edges.py`): explicitly separate status/progress updates from mutually exclusive state contradictions.<br>3. **Hybrid retrieval** (pgvector cosine + FTS + bounded 1–2 hop SQL edge traversal + RRF/reranking). | Neo4j/FalkorDB dependency; silent auto-invalidation of facts without human approval; episode-only provenance. |
| **From Cognee** | 1. **Human-protected conflict review** (`review_conflicts/`): `time_varying` vs `fixed` classification, `current`/`superseded` states, and `_preserve_user_resolutions()` invariant.<br>2. **Prompt-local ID grounding** (`build_review_prompt.py` + `accept_review.py`): label candidates (`c1`, `e1`, `d1`) and reject any LLM output referencing unshown IDs.<br>3. **PostgreSQL `pgvector` engineering** (`PGVectorAdapter.py`): `halfvec` indexing for >2000d embeddings and UUID-sorted batch upserts (`_row_order`) to avoid `ON CONFLICT` deadlocks.<br>4. **Refcounted chunk/claim provenance** (`source_refs.py`) for clean incremental document updates. | `ladybug`/`lancedb`/`litellm`/`fastapi-users` monolith; `pypdf`/`unstructured` ingestion; `asyncio` in-memory background tasks; schema-per-dataset isolation. |
| **From Lockstep & Docling (Tasks 01–02)** | 1. **Verbatim quote verification** before persisting extracted claims.<br>2. **Co-location pre-filtering** (shared entity/policy/scope) before LLM contradiction checks.<br>3. **Dual evidence anchors** (`page_no` + `bbox` + `section_path` for PDF; `section_path` + `item_ref` for DOCX) & explicit `execution` status tracking. | — |

---

## 7. Recommended Tessivra Knowledge Architecture

```
[Upload: PDF / DOCX / MD / HTML]
        │
        ▼ (Express API + Better Auth + Postgres RLS)
[pg-boss: ingest.parse] ──► [Python Docling Sidecar] ──► DoclingDocument JSON
        │                                                       │
        ▼                                                       ▼
[pg-boss: ingest.extract] ◄── (Normalized Sections, Tables, EvidenceAnchors)
        │
        ├──► Gemini Structured Extraction (Zod) + Verbatim Quote Gate
        │         └──► ClaimVersions (effective_from/to, created_at/superseded_at)
        ├──► Entity Resolution (pgvector halfvec + FTS + Gemini disambiguation)
        │         └──► kg_nodes / kg_edges (Policies, Teams, Roles, Systems, Processes)
        │
        ▼
[pg-boss: analyze.contradictions & impact]
        ├──► Candidate Selection: Scope/Entity Graph co-location + pgvector + FTS
        ├──► Gemini Contradiction Review (Prompt-local ID labels, time_varying vs fixed)
        │         └──► conflicts (open | resolved | dismissed; preserves human decisions)
        ├──► Impact Traversal: SQL recursive CTE / bounded neighborhood walk
        │         └──► Affected Teams, Processes, & Documents (with EvidenceAnchors)
        │
        ▼
[Human Review UI (React/Vite) & MCP TypeScript SDK] ──► Append-only audit_events
```

### Core PostgreSQL + Drizzle Table Primitives (Conceptual)
1. **Documents & Parsing:** `documents`, `document_versions` (content hash, Docling confidence/execution status), `document_sections`, `document_chunks` (`halfvec` / `vector` + `tsvector` GIN index + `EvidenceAnchor` JSONB).
2. **Temporal Claims & Evidence:** `claims` (canonical identity + current status `proposed | active | contested | superseded | archived`), `claim_versions` (append-only rule/claim text, `effective_from`, `effective_to`, `superseded_at`, `base_version` CAS), `claim_evidence` (links `claim_version_id` ↔ `document_version_id` + `section_id` + `verbatim_quote` + PDF `page_no`/`bbox`).
3. **Knowledge Graph (in Postgres):** `kg_nodes` (`org_id`, `kind`: `policy | team | role | process | system | entity`, `canonical_name`, `embedding`), `kg_edges` (`from_node_id`, `to_node_id`, `relation`, `status`: `proposed | confirmed`, `valid_from`, `valid_to`), `entity_aliases` & `provenance_refs` (refcounted source links).
4. **Conflicts, Impact & Governance:** `conflicts` (`kind`: `time_varying | fixed`, `status`: `open | resolved | dismissed`, `resolution_source`: `system | human`, `selected_claim_version_id`, `explanation`, `evidence_refs`), `impact_assessments`, `approvals`, and append-only `audit_events` — all isolated by PostgreSQL RLS (`org_id`).
