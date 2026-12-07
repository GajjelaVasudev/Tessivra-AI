# Tessivra AI — PostgreSQL Database Design (Drizzle-Compatible)

> **Status:** Final Pre-Migration Integrity Review (Pre-Implementation — no migrations generated)  
> **Decision Labels:** `[Finalized]` = locked for initial implementation; `[Proposed]` = concrete schema designs ready for migration authoring; `[Verify at Implementation]` = tune/verify against PostgreSQL runtime & golden fixtures.

---

## 1. Design Principles & Guarantees

1. **Standardized UUID Identity (`[Finalized]`):**
   - Better Auth is configured with `advanced.database.generateId = "uuid"` and all Better Auth Drizzle schema tables (`user`, `session`, `account`, `verification`, `organization`, `member`, `invitation`) use native PostgreSQL `uuid` primary/foreign keys. Every tenant domain table uses `uuid` PKs and `org_id uuid NOT NULL`.
2. **Scoped Composite Tenant & Domain Foreign Keys (`[Finalized]`):**
   - Every child-to-parent foreign key includes `org_id` AND any structural parent key required for cross-table scope consistency (same `document_id`, same `claim_id`, same `document_version_id`, same `parse_attempt_id`, same `stage`, or same approval target).
   - No composite FK uses unscoped `ON DELETE SET NULL`: PostgreSQL 15+ column-scoped `ON DELETE SET NULL (<nullable_col>)` is used where a nullable pointer clears, and **`ON DELETE RESTRICT`** protects all immutable/historical references.
   - Redundant standalone FKs superseded by a stronger composite FK (for example, `document_chunks` referencing both `document_sections(org_id, document_version_id, parse_attempt_id, id)` and separate `(org_id, parse_attempt_id)`) are omitted.
3. **Fail-Closed Row-Level Security & Role Separation (`[Finalized]`):**
   - **Migration role (`tessivra_migrator`):** Owns schema objects; runs Drizzle migrations offline.
   - **Connection-pool login role (`tessivra_connector`):** `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`; member of `tessivra_app` (`GRANT tessivra_app TO tessivra_connector`). Has access **only** to Better Auth bootstrap tables (and `pgboss.*` in the worker process), and **zero direct grants** on tenant domain tables.
   - **Runtime domain role (`tessivra_app`):** `NOLOGIN NOSUPERUSER NOBYPASSRLS`. Entered exclusively inside `withOrgContext(orgId, fn)` via `SET LOCAL ROLE tessivra_app` + `set_config('app.current_org_id', orgId, true)`.
   - All tenant domain tables enable `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`, checking:
     `org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid`.
4. **Strict Historical Immutability & Serialized Per-Aggregate Ordering (`[Finalized]`):**
   - Append-only tables (`document_versions`, `document_sections`, `document_chunks`, `claim_versions`, `claim_lifecycle_events`, `claim_evidence`, `evidence_anchor_events`, `kg_edge_lifecycle_events`, `conflict_lifecycle_events`, `impact_lifecycle_events`, `approvals`, `audit_events`) are protected by `BEFORE UPDATE OR DELETE` trigger `tessivra_block_mutations()`.
   - Every lifecycle event table uses a **per-aggregate monotonic `event_seq int NOT NULL CHECK (event_seq > 0)`** (`UNIQUE (org_id, <aggregate_id>, event_seq)`) serialized under parent aggregate row locking (`SELECT ... FOR UPDATE` + CAS `last_event_seq`), rather than relying on a non-transactional global sequence (`IDENTITY`) or PostgreSQL transaction-start `now()`. Event timestamps use `GREATEST(clock_timestamp(), parent.last_event_at)` **after** lock acquisition, and every lifecycle event stores a complete effective-state snapshot (no `COALESCE` fallback masking explicit `NULL` clears).
   - Current-state tables (`documents`, `document_version_state`, `claims`, `kg_edges`, `conflicts`, `impact_assessments`) act as CAS-guarded (`version`, `last_event_seq`) projections synchronized atomically inside the same transaction as append-only event writes.
5. **Typed Referential Integrity (`[Finalized]`):**
   - Polymorphic references (`approvals`, `provenance_refs`) use **typed nullable columns + composite `(org_id, ...)` FKs + `CHECK (num_nonnulls(...) = 1)`** rather than untyped `(target_kind, target_id)` pointers.
   - `claim_lifecycle_events.approval_id`, `kg_edge_lifecycle_events.approval_id`, `conflict_lifecycle_events.approval_id`, and `impact_lifecycle_events.approval_id` enforce target-bound composite FKs into `approvals`.
6. **`pgvector >= 0.8.0` + `halfvec(1536)` (`[Finalized]`):**
   - `gemini-embedding-001` (`outputDimensionality: 1536`) stored as `halfvec(1536)` with HNSW (`halfvec_cosine_ops`) and `SET LOCAL hnsw.iterative_scan = 'relaxed_order'` inside `withOrgContext`.

---

## 2. Entity-Relationship Diagram

Every relationship below maps 1:1 to a declarative foreign key constraint in Section 3.

```mermaid
erDiagram
    organizations ||--o{ memberships : has
    users ||--o{ memberships : belongs_to
    organizations ||--o{ documents : owns
    documents ||--o{ document_versions : has_versions
    documents }o--o| document_versions : current_version
    documents }o--o| kg_nodes : owned_by_team
    document_versions ||--|| document_version_state : tracks_active_attempts
    document_versions ||--o{ ingestion_attempts : runs
    document_version_state }o--o| ingestion_attempts : active_parse_extract_analyze
    ingestion_attempts ||--o{ document_sections : stages_parse_attempt
    document_sections ||--o| document_sections : parent_in_same_attempt
    document_sections ||--o{ document_chunks : splits_into_same_attempt

    organizations ||--o{ claims : owns
    claims ||--o{ claim_versions : versioned_by
    claims }o--o| claim_versions : current_head_version
    claims }o--o| claims : superseded_by_claim
    claims }o--o| kg_nodes : scoped_to
    claim_versions }o--o| ingestion_attempts : extracted_in
    claim_versions ||--o{ claim_lifecycle_events : transitions
    claim_versions ||--o{ claim_evidence : backed_by
    document_sections ||--o{ claim_evidence : anchored_to_same_version
    claim_evidence ||--o{ evidence_anchor_events : revalidated_by
    document_versions ||--o{ evidence_anchor_events : checked_against

    organizations ||--o{ kg_nodes : owns
    kg_nodes ||--o{ entity_aliases : known_as
    kg_nodes ||--o{ kg_edges : from_node
    kg_nodes ||--o{ kg_edges : to_node
    kg_edges }o--o| kg_edges : superseded_by_edge
    kg_edges ||--o{ kg_edge_lifecycle_events : transitions
    provenance_refs }o--o| kg_nodes : references_node
    provenance_refs }o--o| kg_edges : references_edge
    provenance_refs }o--|| document_sections : grounded_in_same_version

    organizations ||--o{ conflicts : tracks
    claim_versions ||--o{ conflicts : claim_a
    claim_versions ||--o{ conflicts : claim_b
    kg_nodes ||--o{ conflicts : shared_scope
    conflicts ||--o{ conflict_lifecycle_events : transitions
    claim_versions ||--o{ conflict_lifecycle_events : selected_winner
    ingestion_attempts ||--o{ kg_edge_lifecycle_events : extracted_in
    ingestion_attempts ||--o{ conflict_lifecycle_events : analyzed_in
    organizations ||--o{ impact_assessments : computes
    document_versions ||--o{ impact_assessments : triggered_by_doc
    claim_versions ||--o{ impact_assessments : triggered_by_claim
    ingestion_attempts ||--o{ impact_assessments : computed_in_analyze_attempt
    kg_nodes ||--o{ impact_assessments : affected_node
    documents ||--o{ impact_assessments : affected_doc
    impact_assessments ||--o{ impact_lifecycle_events : transitions
    ingestion_attempts ||--o{ impact_lifecycle_events : analyzed_in

    approvals }o--o| claim_versions : approves_claim
    approvals }o--o| conflicts : resolves_conflict
    approvals }o--o| impact_assessments : reviews_impact
    approvals }o--o| kg_edges : reviews_edge
    claim_lifecycle_events }o--o| approvals : justified_by
    kg_edge_lifecycle_events }o--o| approvals : justified_by
    conflict_lifecycle_events }o--o| approvals : justified_by
    impact_lifecycle_events }o--o| approvals : justified_by

    organizations ||--o{ audit_events : logs
```

---

## 3. Complete Table Specifications

### 3.1 Identity & Tenancy (Better Auth with `generateId: "uuid"`) `[Finalized]`
Better Auth (`organization()` plugin + `@better-auth/drizzle-adapter`) owns `users` (`user`), `sessions` (`session`), `accounts` (`account`), `verifications` (`verification`), `organizations` (`organization`), `memberships` (`member`), and `invitations` (`invitation`). All IDs use `uuid`.

| Table | Key Columns | Constraints & Indexes | Cascading & Isolation |
| :--- | :--- | :--- | :--- |
| `organizations` | `id` uuid PK, `name` text, `slug` text, `logo` text nullable, `metadata` text nullable, `created_at` timestamptz | `UNIQUE(slug)` | Tenant root. Runtime tenant tables reference `organizations(id)` with `ON DELETE RESTRICT` so trigger-protected history cannot partially cascade. |
| `users` | `id` uuid PK, `email` text, `name` text, `email_verified` boolean, `image` text nullable, `created_at` timestamptz, `updated_at` timestamptz | `UNIQUE(email)` | Global identity (not org-scoped). |
| `memberships` | `id` uuid PK, `organization_id` uuid FK → `organizations(id)` RESTRICT, `user_id` uuid FK → `users(id)` RESTRICT, `role` text (`owner\|admin\|reviewer\|editor\|viewer`), `created_at` timestamptz | `UNIQUE(organization_id, user_id)`, `IX(user_id)` | Auth bootstrap table; separate bootstrap vs tenant RLS policies (see Section 4). |

### 3.2 Documents, Versions, Multi-Attempt Ingestion & Staged Sections

| Table | Columns (Types) | Keys, Composite FKs & Indexes | Cascading & Mutability |
| :--- | :--- | :--- | :--- |
| `documents` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `title` text, `doc_type` text (`policy\|sop\|faq\|guide`), `owner_team_node_id` uuid nullable, `current_version_id` uuid nullable, `status` text (`active\|archived`), `created_by` uuid nullable FK → `users(id)` SET NULL (`created_by`), `created_at` timestamptz | `UNIQUE(org_id, id)`; composite FKs `(org_id, owner_team_node_id)` → `kg_nodes(org_id, id)` `ON DELETE SET NULL (owner_team_node_id)`, **`(org_id, id, current_version_id)` → `document_versions(org_id, document_id, id)` `ON DELETE RESTRICT`**; `IX(org_id, doc_type, status)` | Mutable header (`current_version_id`, `status`, `title`). Invariant #1 guarantees `current_version_id` belongs to the same `(org_id, document_id)`. |
| `document_versions` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `document_id` uuid, `version_number` int, `blob_key` text, `sha256` text, `mime_type` text, `file_size_bytes` bigint, `effective_date_hint` timestamptz nullable, `uploaded_by` uuid nullable FK → `users(id)` SET NULL (`uploaded_by`), `created_at` timestamptz | `UNIQUE(org_id, id)`, **`UNIQUE(org_id, document_id, id)`**, `UNIQUE(org_id, document_id, version_number)`, `IX(org_id, sha256)`; composite FK `(org_id, document_id)` → `documents(org_id, id)` RESTRICT | **Strictly append-only** (DB trigger). Inserted with `documents.current_version_id = NULL` first, then `documents.current_version_id` is updated after upload/publish. |
| `ingestion_attempts` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `document_version_id` uuid, `stage` text (`parse\|extract\|analyze`), **`job_generation` int NOT NULL CHECK (`job_generation > 0`)**, `attempt_number` int NOT NULL CHECK (`attempt_number > 0`), `parent_attempt_id` uuid nullable, **`upstream_attempt_id` uuid nullable**, **`pg_boss_job_id`** text nullable, `execution_status` text (`queued\|running\|completed\|partial\|unavailable\|error\|superseded_before_publish`), `completeness_status` text NOT NULL default `'complete'` (`complete\|truncated_frontier\|partial_inputs`), `docling_confidence` jsonb nullable, **`error_details`** jsonb NOT NULL default `'[]'::jsonb`, `page_count` int nullable, `is_published` boolean NOT NULL default false, `started_at` timestamptz nullable, **`lease_expires_at` timestamptz nullable**, `finished_at` timestamptz nullable, `created_at` timestamptz | **`UNIQUE(org_id, stage, id)`**, **`UNIQUE(org_id, document_version_id, id)`**, **`UNIQUE(org_id, document_version_id, stage, id)`**, `UNIQUE(org_id, document_version_id, stage, attempt_number)`; composite FKs `(org_id, document_version_id)` → `document_versions(org_id, id)` RESTRICT, `(org_id, document_version_id, stage, parent_attempt_id)` → `ingestion_attempts(org_id, document_version_id, stage, id)` RESTRICT, `(org_id, document_version_id, upstream_attempt_id)` → `ingestion_attempts(org_id, document_version_id, id)` RESTRICT; `IX(org_id, document_version_id, stage, job_generation, attempt_number DESC)`, `IX(org_id, pg_boss_job_id)` *(non-unique: queue redeliveries share `pg_boss_job_id`)*, `IX(org_id, document_version_id, stage, is_published)` | Separates logical **`job_generation`** from individual **`attempt_number`** executions. `upstream_attempt_id` binds `extract` → `parse` attempt and `analyze` → `extract` attempt (including `partial` extracts). `parent_attempt_id` links redeliveries. |
| `document_version_state` | `document_version_id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `parse_stage` text GENERATED ALWAYS AS (`'parse'`) STORED, `extract_stage` text GENERATED ALWAYS AS (`'extract'`) STORED, `analyze_stage` text GENERATED ALWAYS AS (`'analyze'`) STORED, **`parse_generation` int NOT NULL default 1**, **`extract_generation` int NOT NULL default 0**, **`analyze_generation` int NOT NULL default 0**, `active_parse_attempt_id` uuid nullable, `active_extract_attempt_id` uuid nullable, `active_analyze_attempt_id` uuid nullable, `parse_status` text (`pending\|queued\|running\|completed\|partial\|unavailable\|error`), `extract_status` text (`pending\|queued\|running\|completed\|partial\|unavailable\|error`), `analyze_status` text (`pending\|queued\|running\|completed\|partial\|unavailable\|error`), `completeness_status` text NOT NULL default `'complete'`, `updated_at` timestamptz | `UNIQUE(org_id, document_version_id)`; composite FKs `(org_id, document_version_id)` → `document_versions(org_id, id)` RESTRICT, **`(org_id, document_version_id, parse_stage, active_parse_attempt_id)` → `ingestion_attempts(org_id, document_version_id, stage, id)` `ON DELETE RESTRICT`**, **`(org_id, document_version_id, extract_stage, active_extract_attempt_id)` → `ingestion_attempts(org_id, document_version_id, stage, id)` `ON DELETE RESTRICT`**, **`(org_id, document_version_id, analyze_stage, active_analyze_attempt_id)` → `ingestion_attempts(org_id, document_version_id, stage, id)` `ON DELETE RESTRICT`** | Invariant #3 + generation fencing: locked `FOR UPDATE` at enqueue, claim, and publish. `<stage>_generation` increments monotonically on manual re-runs or upstream re-publication to fence superseded jobs while preserving all retries within the active generation. |
| `document_sections` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `document_version_id` uuid, `parse_stage` text GENERATED ALWAYS AS (`'parse'`) STORED, `parse_attempt_id` uuid, `parent_section_id` uuid nullable, `ordinal` int, `heading` text nullable, `heading_level` int, `section_path` text[], `content` text, `content_hash` text, `anchor` jsonb (`EvidenceAnchor`), `created_at` timestamptz | **`UNIQUE(org_id, document_version_id, id)`**, **`UNIQUE(org_id, document_version_id, parse_attempt_id, id)`**, `UNIQUE(org_id, parse_attempt_id, ordinal)`, `CHECK(parent_section_id IS NULL OR parent_section_id <> id)`; composite FKs **`(org_id, document_version_id, parse_stage, parse_attempt_id)` → `ingestion_attempts(org_id, document_version_id, stage, id)` RESTRICT**, **`(org_id, document_version_id, parse_attempt_id, parent_section_id)` → `document_sections(org_id, document_version_id, parse_attempt_id, id)` RESTRICT** | **Strictly append-only** (DB trigger). Invariant #5 enforces parent section is in the same org, version, and parse attempt (`stage = 'parse'`). Separate `(org_id, document_version_id)` FK omitted as redundant. |
| `document_chunks` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `document_version_id` uuid, `parse_attempt_id` uuid, `section_id` uuid, `chunk_index` int, `content` text, `token_count` int, `anchor` jsonb, `embedding` `halfvec(1536)`, `search_tsv` tsvector STORED, `created_at` timestamptz | `UNIQUE(org_id, parse_attempt_id, section_id, chunk_index)`; single composite FK **`(org_id, document_version_id, parse_attempt_id, section_id)` → `document_sections(org_id, document_version_id, parse_attempt_id, id)` RESTRICT**; `HNSW(embedding halfvec_cosine_ops)`, `GIN(search_tsv)` | **Strictly append-only** (DB trigger). Invariant #4 guarantees `section_id` belongs to the exact same `(org_id, document_version_id, parse_attempt_id)` in one non-redundant FK. |

### 3.3 Bi-Temporal Claims, Lifecycle Events & Immutable Evidence

| Table | Columns (Types) | Keys, Composite FKs & Indexes | Cascading & Mutability |
| :--- | :--- | :--- | :--- |
| `claims` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `canonical_key` text nullable, `scope_node_id` uuid nullable, `claim_kind` text (`rule\|obligation\|threshold\|definition\|process_step`), `current_version` int NOT NULL default 0, `current_version_id` uuid nullable, `current_status` text (`proposed\|active\|contested\|superseded\|withdrawn\|archived`), **`last_event_seq` int NOT NULL default 0**, **`last_event_at` timestamptz nullable**, `superseded_by_claim_id` uuid nullable, `created_at` timestamptz, `updated_at` timestamptz | `UNIQUE(org_id, id)`; composite FKs `(org_id, scope_node_id)` → `kg_nodes(org_id, id)` `ON DELETE SET NULL (scope_node_id)`, **`(org_id, id, current_version_id)` → `claim_versions(org_id, claim_id, id)` RESTRICT**, `(org_id, superseded_by_claim_id)` → `claims(org_id, id)` RESTRICT; `IX(org_id, current_status)` | Invariant #2 guarantees `current_version_id` belongs to `(org_id, claim_id)`. Locked `FOR UPDATE` before any `claim_lifecycle_events` insert to serialize `event_seq` & post-lock `created_at`. |
| `claim_versions` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `claim_id` uuid, `version` int, `base_version` int, `extract_stage` text GENERATED ALWAYS AS (`'extract'`) STORED, `extract_attempt_id` uuid nullable, `claim_text` text, `normalized_summary` text, `structured_fields` jsonb, `effective_from` timestamptz nullable, `effective_to` timestamptz nullable, `embedding` `halfvec(1536)`, `search_tsv` tsvector STORED, `origin` text (`extracted\|manual`), `created_by` uuid nullable FK → `users(id)` SET NULL (`created_by`), `created_at` timestamptz | `UNIQUE(org_id, id)`, **`UNIQUE(org_id, claim_id, id)`**, `UNIQUE(org_id, claim_id, version)`; composite FKs `(org_id, claim_id)` → `claims(org_id, id)` RESTRICT, **`(org_id, extract_stage, extract_attempt_id)` → `ingestion_attempts(org_id, stage, id)` RESTRICT**; `HNSW(embedding halfvec_cosine_ops)`, `GIN(search_tsv)` | **100% Strictly append-only** (DB trigger). `extract_attempt_id` is nullable for `origin = 'manual'` and stage-constrained to `'extract'` when set. |
| `claim_lifecycle_events` | `id` uuid PK, **`event_seq` int NOT NULL CHECK (`event_seq > 0`)**, `org_id` uuid FK → `organizations(id)` RESTRICT, `claim_id` uuid, `claim_version_id` uuid, `event_type` text (`proposed\|ratified\|contested\|superseded\|withdrawn\|effective_window_amended\|archived`), **`resulting_status`** text (`proposed\|active\|contested\|superseded\|withdrawn\|archived`), `effective_from` timestamptz nullable, `effective_to` timestamptz nullable, `superseded_by_version_id` uuid nullable, `approval_id` uuid nullable, `actor_user_id` uuid nullable FK → `users(id)` SET NULL (`actor_user_id`), `actor_type` text (`user\|system_worker`), `reason` text nullable, `created_at` timestamptz | **`UNIQUE(org_id, claim_id, event_seq)`**, `CHECK ((event_type <> 'ratified' AND NOT (actor_type = 'user' AND event_type IN ('withdrawn', 'effective_window_amended'))) OR approval_id IS NOT NULL)`; composite FKs **`(org_id, claim_id, claim_version_id)` → `claim_versions(org_id, claim_id, id)` RESTRICT**, `(org_id, superseded_by_version_id)` → `claim_versions(org_id, id)` RESTRICT, **`(org_id, claim_version_id, approval_id)` → `approvals(org_id, claim_version_id, id)` RESTRICT**; `IX(org_id, claim_version_id, event_seq DESC)` | **Strictly append-only** (DB trigger). Per-claim `event_seq` assigned under `claims FOR UPDATE`; `created_at` set post-lock via `GREATEST(clock_timestamp(), last_event_at)`. Full-snapshot bounds prevent `NULL` fallback. |
| `claim_evidence` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `claim_version_id` uuid, `document_version_id` uuid, `section_id` uuid, `verbatim_quote` text, `anchor` jsonb (`EvidenceAnchor`), `quote_hash` text, `verified_at` timestamptz, `created_at` timestamptz | `UNIQUE(org_id, id)`, `UNIQUE(org_id, claim_version_id, section_id, quote_hash)`; composite FKs `(org_id, claim_version_id)` → `claim_versions(org_id, id)` RESTRICT, **`(org_id, document_version_id, section_id)` → `document_sections(org_id, document_version_id, id)` RESTRICT** | **100% Strictly append-only** (DB trigger). Locked via `SELECT ... FOR UPDATE` when appending `evidence_anchor_events` (`FOR UPDATE` does not fire `BEFORE UPDATE` triggers). |
| `evidence_anchor_events` | `id` uuid PK, **`event_seq` int NOT NULL CHECK (`event_seq > 0`)**, `org_id` uuid FK → `organizations(id)` RESTRICT, `claim_evidence_id` uuid, `checked_against_doc_version_id` uuid, `anchor_status` text (`valid\|reverify\|lost`), `relocated_section_id` uuid nullable, `reason` text nullable, `actor_user_id` uuid nullable FK → `users(id)` SET NULL (`actor_user_id`), `created_at` timestamptz | **`UNIQUE(org_id, claim_evidence_id, event_seq)`**; composite FKs `(org_id, claim_evidence_id)` → `claim_evidence(org_id, id)` RESTRICT, `(org_id, checked_against_doc_version_id)` → `document_versions(org_id, id)` RESTRICT, **`(org_id, checked_against_doc_version_id, relocated_section_id)` → `document_sections(org_id, document_version_id, id)` RESTRICT**; `IX(org_id, claim_evidence_id, event_seq DESC)` | **Strictly append-only** (DB trigger). Per-evidence `event_seq` & post-lock `created_at` computed while holding `SELECT ... FOR UPDATE` on parent `claim_evidence`. |

### 3.4 Knowledge Graph & Unified Lifecycle Events `[Finalized]`

| Table | Columns (Types) | Keys, Composite FKs & Indexes | Cascading & Mutability |
| :--- | :--- | :--- | :--- |
| `kg_nodes` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `kind` text (`policy\|team\|role\|process\|system\|concept`), `canonical_name` text, `normalized_name` text, `description` text, `embedding` `halfvec(1536)`, `search_tsv` tsvector STORED, `created_at` timestamptz | `UNIQUE(org_id, id)`, `UNIQUE(org_id, kind, normalized_name)`; `HNSW(embedding halfvec_cosine_ops)`, `GIN(search_tsv)` | Mutable `description`/`embedding` enrichment; canonical identity retained across document revisions. |
| `entity_aliases` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `node_id` uuid, `alias` text, `normalized_alias` text, `source` text (`extracted\|manual`), `created_at` timestamptz | `UNIQUE(org_id, normalized_alias, node_id)`; composite FK `(org_id, node_id)` → `kg_nodes(org_id, id)` RESTRICT; `IX(org_id, normalized_alias)` | Fast exact/alias resolution. |
| `kg_edges` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `from_node_id` uuid, `to_node_id` uuid, `relation` text (`governs\|owned_by\|affects_process\|referenced_by\|depends_on`), `version` int NOT NULL default 1, **`last_event_seq` int NOT NULL default 0**, **`last_event_at` timestamptz nullable**, `current_status` text (`proposed\|confirmed\|rejected\|superseded\|withdrawn`), `current_decision_source` text (`extracted\|deterministic\|human`), `current_valid_from` timestamptz nullable, `current_valid_to` timestamptz nullable, `latest_confidence` real, `superseded_by_edge_id` uuid nullable, `created_at` timestamptz, `updated_at` timestamptz | `UNIQUE(org_id, id)`, `CHECK(from_node_id <> to_node_id)`; partial unique index `UX(org_id, from_node_id, to_node_id, relation) WHERE current_status IN ('proposed','confirmed','rejected')`; composite FKs `(org_id, from_node_id)` & `(org_id, to_node_id)` → `kg_nodes(org_id, id)` RESTRICT, `(org_id, superseded_by_edge_id)` → `kg_edges(org_id, id)` RESTRICT; `IX(org_id, from_node_id, current_status)`, `IX(org_id, to_node_id, current_status)` | Projection updated atomically with `kg_edge_lifecycle_events` under `FOR UPDATE` + CAS (`last_event_seq` / `version`). Partial unique index allows historical `superseded`/`withdrawn` edges while preventing active duplicates. |
| `kg_edge_lifecycle_events` | `id` uuid PK, **`event_seq` int NOT NULL CHECK (`event_seq > 0`)**, `org_id` uuid FK → `organizations(id)` RESTRICT, `kg_edge_id` uuid, `event_type` text (`proposed\|confirmed\|rejected\|superseded\|withdrawn\|validity_amended\|reproposed`), **`resulting_status`** text (`proposed\|confirmed\|rejected\|superseded\|withdrawn`), `decision_source` text (`extracted\|deterministic\|human`), `valid_from` timestamptz nullable, `valid_to` timestamptz nullable, `confidence` real nullable, `extract_stage` text GENERATED ALWAYS AS (`'extract'`) STORED, `extract_attempt_id` uuid nullable, `superseded_by_edge_id` uuid nullable, `approval_id` uuid nullable, `actor_user_id` uuid nullable FK → `users(id)` SET NULL (`actor_user_id`), `actor_type` text (`user\|system_worker`), `reason` text nullable, `created_at` timestamptz | **`UNIQUE(org_id, kg_edge_id, event_seq)`**; composite FKs `(org_id, kg_edge_id)` → `kg_edges(org_id, id)` RESTRICT, `(org_id, extract_stage, extract_attempt_id)` → `ingestion_attempts(org_id, stage, id)` RESTRICT, `(org_id, superseded_by_edge_id)` → `kg_edges(org_id, id)` RESTRICT, **`(org_id, kg_edge_id, approval_id)` → `approvals(org_id, kg_edge_id, id)` RESTRICT**; `IX(org_id, kg_edge_id, event_seq DESC)` | **Strictly append-only** (DB trigger). Serialized per `kg_edge_id` (`FOR UPDATE`); post-lock `created_at` preserves strict non-decreasing history across confirmations, rejections, and supersessions. |
| `provenance_refs` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `target_kind` text (`kg_node\|kg_edge`), `kg_node_id` uuid nullable, `kg_edge_id` uuid nullable, `document_version_id` uuid, `section_id` uuid, `created_at` timestamptz | `CHECK(num_nonnulls(kg_node_id, kg_edge_id) = 1)`, `CHECK((target_kind = 'kg_node' AND kg_node_id IS NOT NULL) OR (target_kind = 'kg_edge' AND kg_edge_id IS NOT NULL))`; composite FKs `(org_id, kg_node_id)` → `kg_nodes(org_id, id)` RESTRICT, `(org_id, kg_edge_id)` → `kg_edges(org_id, id)` RESTRICT, **`(org_id, document_version_id, section_id)` → `document_sections(org_id, document_version_id, id)` RESTRICT**; partial unique indexes `(org_id, kg_node_id, section_id)` & `(org_id, kg_edge_id, section_id)` | **Invariant #7:** Single composite FK enforces `section_id` belongs to `(org_id, document_version_id)` without redundant `document_version_id`/`section_id` FKs. Refcounted across documents. |

### 3.5 Contradictions, Impact Assessments, Typed Approvals & Audit

| Table | Columns (Types) | Keys, Composite FKs & Indexes | Cascading & Mutability |
| :--- | :--- | :--- | :--- |
| `conflicts` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `kind` text (`time_varying\|fixed`), `claim_a_version_id` uuid, `claim_b_version_id` uuid, `shared_node_id` uuid nullable, `version` int NOT NULL default 1, **`last_event_seq` int NOT NULL default 0**, **`last_event_at` timestamptz nullable**, `current_status` text (`open\|resolved\|dismissed\|superseded_by_revision`), `current_resolution_source` text nullable (`system\|human`), `selected_claim_version_id` uuid nullable, `latest_explanation` text, `created_at` timestamptz, `updated_at` timestamptz | `UNIQUE(org_id, id)`, `CHECK(claim_a_version_id < claim_b_version_id)`, `CHECK(selected_claim_version_id IS NULL OR selected_claim_version_id IN (claim_a_version_id, claim_b_version_id))`, `UNIQUE(org_id, claim_a_version_id, claim_b_version_id)`; composite FKs `(org_id, claim_a_version_id)` & `(org_id, claim_b_version_id)` → `claim_versions(org_id, id)` RESTRICT, `(org_id, shared_node_id)` → `kg_nodes(org_id, id)` `ON DELETE SET NULL (shared_node_id)` | Projection updated atomically with `conflict_lifecycle_events` under `FOR UPDATE` + CAS (`last_event_seq` / `version`). Canonical ordering prevents `(A,B)`/`(B,A)` duplicates. |
| `conflict_lifecycle_events` | `id` uuid PK, **`event_seq` int NOT NULL CHECK (`event_seq > 0`)**, `org_id` uuid FK → `organizations(id)` RESTRICT, `conflict_id` uuid, `analyze_stage` text GENERATED ALWAYS AS (`'analyze'`) STORED, `analyze_attempt_id` uuid nullable, `event_type` text (`opened\|resolved\|dismissed\|reopened\|superseded_by_revision`), **`resulting_status`** text (`open\|resolved\|dismissed\|superseded_by_revision`), `decision_source` text (`system\|human`), `selected_claim_version_id` uuid nullable, `explanation` text, `evidence_summary` jsonb, `approval_id` uuid nullable, `actor_user_id` uuid nullable FK → `users(id)` SET NULL (`actor_user_id`), `actor_type` text (`user\|system_worker`), `reason` text nullable, `created_at` timestamptz | **`UNIQUE(org_id, conflict_id, event_seq)`**; composite FKs `(org_id, conflict_id)` → `conflicts(org_id, id)` RESTRICT, `(org_id, analyze_stage, analyze_attempt_id)` → `ingestion_attempts(org_id, stage, id)` RESTRICT, `(org_id, selected_claim_version_id)` → `claim_versions(org_id, id)` RESTRICT, **`(org_id, conflict_id, approval_id)` → `approvals(org_id, conflict_id, id)` RESTRICT**; `IX(org_id, conflict_id, event_seq DESC)` | **Strictly append-only** (DB trigger). Re-analysis acquires `conflicts FOR UPDATE`, preserves human resolutions, and appends `reopened` only on anchor loss (`reverify`/`lost`). |
| `impact_assessments` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `trigger_document_version_id` uuid, `trigger_claim_version_id` uuid, `affected_node_id` uuid nullable, `affected_document_id` uuid nullable, `impact_kind` text (`document_update_needed\|process_affected\|team_notified`), `target_key` text GENERATED ALWAYS AS (`impact_kind \|\| ':' \|\| COALESCE(affected_node_id::text, '') \|\| ':' \|\| COALESCE(affected_document_id::text, '')`) STORED, `latest_analyze_stage` text GENERATED ALWAYS AS (`'analyze'`) STORED, `latest_analyze_attempt_id` uuid nullable, `hop_distance` int, `graph_path` jsonb (`{ nodeIds: uuid[], edgeIds: uuid[], relations: string[] }`), `truncated` boolean NOT NULL default false, **`completeness_status` text NOT NULL default `'complete'` (`complete\|truncated_frontier\|partial_inputs`)**, `truncation_details` jsonb nullable, `current_status` text (`open\|confirmed\|not_applicable\|stale`), `version` int NOT NULL default 1, **`last_event_seq` int NOT NULL default 0**, **`last_event_at` timestamptz nullable**, `created_at` timestamptz, `updated_at` timestamptz | `UNIQUE(org_id, id)`, `UNIQUE(org_id, trigger_claim_version_id, target_key)`, `CHECK(num_nonnulls(affected_node_id, affected_document_id) >= 1)`; composite FKs `(org_id, trigger_document_version_id, latest_analyze_stage, latest_analyze_attempt_id)` → `ingestion_attempts(org_id, document_version_id, stage, id)` RESTRICT, `(org_id, trigger_document_version_id)` → `document_versions(org_id, id)` RESTRICT, `(org_id, trigger_claim_version_id)` → `claim_versions(org_id, id)` RESTRICT, `(org_id, affected_node_id)` → `kg_nodes(org_id, id)` RESTRICT, `(org_id, affected_document_id)` → `documents(org_id, id)` RESTRICT; `IX(org_id, trigger_document_version_id, current_status)` | Stable `target_key` prevents duplicate findings on re-run. Locked `FOR UPDATE` during lifecycle transitions. `truncated = true` or `completeness_status <> 'complete'` disables silent completeness guarantees. |
| `impact_lifecycle_events` | `id` uuid PK, **`event_seq` int NOT NULL CHECK (`event_seq > 0`)**, `org_id` uuid FK → `organizations(id)` RESTRICT, `impact_assessment_id` uuid, `analyze_stage` text GENERATED ALWAYS AS (`'analyze'`) STORED, `analyze_attempt_id` uuid nullable, `event_type` text (`detected\|recomputed\|confirmed\|not_applicable\|marked_stale`), **`resulting_status`** text (`open\|confirmed\|not_applicable\|stale`), `decision_source` text (`system\|human`), `hop_distance` int, `graph_path` jsonb, `truncated` boolean NOT NULL default false, `completeness_status` text NOT NULL default `'complete'`, `truncation_details` jsonb nullable, `explanation` text, `evidence_refs` jsonb, `approval_id` uuid nullable, `actor_user_id` uuid nullable FK → `users(id)` SET NULL (`actor_user_id`), `actor_type` text (`user\|system_worker`), `reason` text nullable, `created_at` timestamptz | **`UNIQUE(org_id, impact_assessment_id, event_seq)`**; composite FKs `(org_id, impact_assessment_id)` → `impact_assessments(org_id, id)` RESTRICT, `(org_id, analyze_stage, analyze_attempt_id)` → `ingestion_attempts(org_id, stage, id)` RESTRICT, **`(org_id, impact_assessment_id, approval_id)` → `approvals(org_id, impact_assessment_id, id)` RESTRICT**; `IX(org_id, impact_assessment_id, event_seq DESC)` | **Strictly append-only** (DB trigger). Preserves full history of recomputations, truncation state, path explanations, and human ack/dismiss decisions. |
| `approvals` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `target_kind` text (`claim_version\|conflict\|impact_assessment\|kg_edge`), `claim_version_id` uuid nullable, `conflict_id` uuid nullable, `impact_assessment_id` uuid nullable, `kg_edge_id` uuid nullable, `verdict` text (`approve\|reject\|supersede\|withdraw\|amend\|confirm\|dismiss\|not_applicable`), `note` text nullable, `actor_user_id` uuid nullable FK → `users(id)` SET NULL (`actor_user_id`), `created_at` timestamptz | `UNIQUE(org_id, claim_version_id, id)`, `UNIQUE(org_id, conflict_id, id)`, `UNIQUE(org_id, impact_assessment_id, id)`, `UNIQUE(org_id, kg_edge_id, id)`, `CHECK(num_nonnulls(claim_version_id, conflict_id, impact_assessment_id, kg_edge_id) = 1)`, `CHECK` matching `target_kind`; composite FKs `(org_id, claim_version_id)`, `(org_id, conflict_id)`, `(org_id, impact_assessment_id)`, `(org_id, kg_edge_id)` → respective `(org_id, id)` RESTRICT | **Strictly append-only** (DB trigger). Each `(org_id, <target>_id, id)` unique constraint binds downstream `*_lifecycle_events.approval_id` strictly to matching target & org. |
| `audit_events` | `id` uuid PK, `org_id` uuid FK → `organizations(id)` RESTRICT, `actor_user_id` uuid nullable FK → `users(id)` SET NULL (`actor_user_id`), `actor_type` text (`user\|system_worker\|mcp_agent`), `action` text, `entity_kind` text, `entity_id` uuid, `entity_version` int nullable, `payload` jsonb, `created_at` timestamptz | `IX(org_id, entity_kind, entity_id)`, `IX(org_id, created_at DESC, id DESC)` | **Strictly append-only** (DB trigger). `created_at` populated via `clock_timestamp()` at audit insert; decoupled from entity FKs to survive archival. |

---

## 4. RLS Roles, Bootstrap Policies & Immutability SQL Guarantees (`[Finalized]`)

1. **PostgreSQL Role Topology Required for `SET LOCAL ROLE tessivra_app`:**
   ```sql
   -- 1. Migration role (schema DDL owner only; never used by API/Worker at runtime)
   -- CREATE ROLE tessivra_migrator LOGIN ...;

   -- 2. Non-owner, non-superuser domain role (enforces FORCE ROW LEVEL SECURITY)
   CREATE ROLE tessivra_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

   -- 3. Pool connection role (used by Express API and pg-boss Worker)
   CREATE ROLE tessivra_connector LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
   GRANT tessivra_app TO tessivra_connector; -- Mandatory for SET LOCAL ROLE tessivra_app
   ```
   - `tessivra_connector` receives grants **only** on Better Auth auth/session/membership bootstrap tables (and `pgboss.*` for Worker), with **zero direct privileges** on domain tables (`documents`, `claims`, `kg_nodes`, `audit_events`, etc.). Because `NOINHERIT` is set, domain tables remain completely unreachable outside `withOrgContext()`.
   - `tessivra_app` receives `USAGE` on schema `public` plus `SELECT, INSERT` (and `UPDATE` strictly on non-append-only projection tables: `documents`, `document_version_state`, `ingestion_attempts`, `claims`, `kg_nodes`, `kg_edges`, `conflicts`, `impact_assessments`). No `DELETE` grants are needed on append-only tables.

2. **Bootstrap Auth Policies vs. Ordinary Tenant Domain Policies:**
   - **Bootstrap Auth/Membership Policies (`tessivra_connector` on `sessions`, `users`, `memberships`):**
     - `sessions`, `users`, `accounts`, and `verifications` allow `tessivra_connector` to execute Better Auth's signed cookie/session lookup (Step 1).
     - `memberships` enables `ENABLE` + `FORCE ROW LEVEL SECURITY` with a strict read-only bootstrap policy:
       ```sql
       CREATE POLICY membership_self_bootstrap ON memberships
         FOR SELECT
         TO tessivra_connector
         USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);
       ```
       Express sets `app.current_user_id` via transaction-local `SELECT set_config('app.current_user_id', $userId, true)` inside `withAuthUserContext()` during Step 3, guaranteeing zero cross-request leakage on pooled connections.
   - **Tenant-Scoped Domain RLS Policy Template (`tessivra_app` on all tenant domain tables):**
     ```sql
     ALTER TABLE <table_name> ENABLE ROW LEVEL SECURITY;
     ALTER TABLE <table_name> FORCE ROW LEVEL SECURITY;

     CREATE POLICY org_isolation ON <table_name>
       FOR ALL
       TO tessivra_app
       USING (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
       WITH CHECK (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
     ```
   - `memberships` (`member`) additionally defines `org_isolation FOR ALL TO tessivra_app` checking `organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid` for org-scoped member administration inside `withOrgContext()`.

3. **Append-Only Trigger (`tessivra_block_mutations()`) & Deletion Policy:**
   - Attached `BEFORE UPDATE OR DELETE` on: `document_versions`, `document_sections`, `document_chunks`, `claim_versions`, `claim_lifecycle_events`, `claim_evidence`, `evidence_anchor_events`, `kg_edge_lifecycle_events`, `conflict_lifecycle_events`, `impact_lifecycle_events`, `approvals`, and `audit_events`.
   - Runtime domain FKs into historical/immutable tables use `ON DELETE RESTRICT`. Full tenant offboarding uses soft archival (`status = 'archived'`) in normal operations (`[Verify at Implementation]` privileged offline GDPR hard-purge runbook).
