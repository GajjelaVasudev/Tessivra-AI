# Tessivra AI — Temporal Knowledge, Contradiction & Impact Engine

> **Status:** Final Architecture Specification (Pre-Implementation)  
> **Decision Labels:** `[Finalized]` = locked design; `[Proposed]` = concrete SQL/algorithm pattern; `[Verify at Implementation]` = tune thresholds against runtime data & golden fixtures.

---

## 1. Per-Aggregate Concurrency, Commit-Order Serialization & Bi-Temporal Replay `[Finalized]`

### 1.1 Why `IDENTITY` Sequences and `now()` Fail Under Concurrent Commits
1. **PostgreSQL `now()` is transaction-start time:** If Transaction T1 starts at `t = 0ms`, waits on a lock until `t = 20ms`, and commits at `t = 22ms` after Transaction T2 (`t = 5ms` to `t = 15ms`), `DEFAULT now()` stamps T1 with `0ms < 5ms` — inverting causal history relative to what actually committed later.
2. **Global `IDENTITY` / `nextval()` sequences are non-transactional:** `nextval()` increments outside MVCC commit order. T1 can draw `seq = 10`, pause, commit after T2 (`seq = 11`), or roll back — so global `IDENTITY` values never prove commit serialization.

### 1.2 Serialization Protocol (Per-Aggregate Row Lock + CAS + Post-Lock `clock_timestamp()`)
Every lifecycle transition on `claims`, `kg_edges`, `conflicts`, `impact_assessments`, and `claim_evidence` MUST execute inside a single short PostgreSQL transaction following this exact protocol:

1. **Acquire Exclusive Aggregate Lock:** Execute `SELECT id, last_event_seq, last_event_at, version FROM <aggregate> WHERE org_id = $orgId AND id = $aggregateId FOR UPDATE`.
   - In PostgreSQL `READ COMMITTED`, concurrent writers block cleanly until the lock holder commits or rolls back, then automatically re-read the newly committed `last_event_seq` and `last_event_at`.
   - For immutable `claim_evidence` (`tessivra_block_mutations()`), `SELECT id FROM claim_evidence WHERE org_id = $orgId AND id = $evidenceId FOR UPDATE` acquires the row lock *without* firing `BEFORE UPDATE` triggers; the worker then reads `COALESCE(MAX(event_seq), 0)` and `MAX(created_at)` from `evidence_anchor_events`.
2. **Check Optimistic CAS:** For human/mutating commands (`expectedVersion`), reject stale callers with `409 Conflict` if `row.version !== expectedVersion`.
3. **Assign Per-Aggregate `event_seq` & Post-Lock Timestamp:** Inside the lock window (never before acquiring `FOR UPDATE`, and never using `DEFAULT now()`):
   - `nextSeq = row.last_event_seq + 1` (enforced by `UNIQUE (org_id, <aggregate_id>, event_seq)`).
   - `eventTs = GREATEST(clock_timestamp(), COALESCE(row.last_event_at, '-infinity'::timestamptz))` — guaranteeing monotonic non-decreasing timestamps aligned strictly with serialized commit order even under microsecond clock skew or sub-millisecond transactions.
4. **Insert Full-Snapshot Event & Update Projection:** Insert `<entity>_lifecycle_events` (`event_seq = nextSeq`, `created_at = eventTs`, complete `resulting_status`, `effective_from`, `effective_to`), update `<aggregate>` (`last_event_seq = nextSeq`, `last_event_at = eventTs`, `version = version + 1`), append `audit_events`, and commit immediately (zero external HTTP calls inside DB transactions).

### 1.3 Bi-Temporal Semantics Matrix

| Concern | Mechanism | Exact Semantics |
| :--- | :--- | :--- |
| **Per-Aggregate Deterministic Order** | `ORDER BY <aggregate_id>, event_seq DESC` | `event_seq` (`1, 2, 3, ...`) is strictly gap-free per aggregate, breaking same-millisecond/same-tx ties deterministically in true commit order. |
| **Full State Snapshots vs. Partial Updates** | `resulting_status`, `effective_from`, `effective_to` on every `claim_lifecycle_events` row | Every event records the **complete resulting validity state**. An amendment clearing `effective_to` back to `NULL` copies the full active `effective_from` and writes `effective_to = NULL`. |
| **Explicit `NULL` vs. Omitted Values** | No `COALESCE` fallback to `claim_versions` | Queries read `le.effective_from` and `le.effective_to` **directly** from the latest lifecycle event (`NULL` always means open-ended start/end). |
| **Ratification & Withdrawal** | `resulting_status` + `approval_id` FK | Unratified `proposed` claims are excluded regardless of date edits. Prospective withdrawal sets `effective_to = withdrawal_date`; *ab-initio* error withdrawal sets `effective_to = effective_from` (empty interval `[T, T)` matches zero dates). |
| **Future-Effective & Retroactive Rules** | `effective_from > now()` vs. `created_at = T_tx2` with past `effective_from` | `claims.current_version_id` tracks head `v2`, while `now()` queries evaluate `claim_lifecycle_events` so `v1` governs until `v2.effective_from`. Queries at `T_tx < T_tx2` reconstruct knowledge prior to retroactive fixes. |

### 1.4 Corrected Deterministic SQL Replay Examples `[Proposed]`

All queries run inside `withOrgContext()` under `ROLE tessivra_app` (`org_id` enforced by `FORCE ROW LEVEL SECURITY` and joined explicitly).

**A. Currently Effective & Ratified Claims (`now()`):**
```sql
WITH latest_events AS (
  SELECT DISTINCT ON (claim_version_id)
    claim_version_id, resulting_status, effective_from, effective_to, event_seq
  FROM claim_lifecycle_events
  ORDER BY claim_version_id, event_seq DESC
)
SELECT cv.claim_id, cv.id AS version_id, cv.version, cv.claim_text,
       le.resulting_status, le.effective_from, le.effective_to
FROM claim_versions cv
JOIN latest_events le ON le.claim_version_id = cv.id
WHERE le.resulting_status IN ('active', 'superseded', 'withdrawn')
  AND (le.effective_from IS NULL OR le.effective_from <= now())
  AND (le.effective_to IS NULL OR le.effective_to > now());
```

**B. Point-in-Time Business Query (*"What was effective on `2026-10-01`?"*):**
```sql
WITH latest_events AS (
  SELECT DISTINCT ON (claim_version_id)
    claim_version_id, resulting_status, effective_from, effective_to, event_seq
  FROM claim_lifecycle_events
  ORDER BY claim_version_id, event_seq DESC
)
SELECT cv.claim_id, cv.id AS version_id, cv.version, cv.claim_text,
       le.resulting_status, le.effective_from, le.effective_to
FROM claim_versions cv
JOIN latest_events le ON le.claim_version_id = cv.id
WHERE le.resulting_status IN ('active', 'superseded', 'withdrawn')
  AND (le.effective_from IS NULL OR le.effective_from <= $1::timestamptz)
  AND (le.effective_to IS NULL OR le.effective_to > $1::timestamptz);
```

**C. Full Bi-Temporal Audit Replay (*"What did Tessivra know at `T_tx` about business date `T_biz`?"*):**
```sql
WITH state_at_tx AS (
  SELECT DISTINCT ON (claim_version_id)
    claim_version_id, resulting_status, effective_from, effective_to, event_seq
  FROM claim_lifecycle_events
  WHERE created_at <= $1::timestamptz -- Post-lock monotonic transaction timestamp
  ORDER BY claim_version_id, event_seq DESC
)
SELECT cv.claim_id, cv.id AS version_id, cv.version, cv.claim_text,
       st.resulting_status, st.effective_from, st.effective_to
FROM claim_versions cv
JOIN state_at_tx st ON st.claim_version_id = cv.id
WHERE cv.created_at <= $1::timestamptz
  AND st.resulting_status IN ('active', 'superseded', 'withdrawn')
  AND (st.effective_from IS NULL OR st.effective_from <= $2::timestamptz)
  AND (st.effective_to IS NULL OR st.effective_to > $2::timestamptz);
```

---

## 2. Unified Lifecycle for Edges, Conflicts & Impacts `[Finalized]`

| Entity | Serialized Parent Lock | Append-Only Event Log | Preserved Across Re-Analysis | Historical Replay Key |
| :--- | :--- | :--- | :--- | :--- |
| **Knowledge Graph Edges** | `kg_edges FOR UPDATE` (`last_event_seq`) | `kg_edge_lifecycle_events` | `current_status IN ('confirmed', 'rejected')` never reverts to `proposed` and rejected edges are never re-proposed; supersession adds replacement edge + `superseded` event with `superseded_by_edge_id`. | `DISTINCT ON (kg_edge_id) ... WHERE created_at <= $T_tx ORDER BY kg_edge_id, event_seq DESC` |
| **Conflicts** | `conflicts FOR UPDATE` (`last_event_seq`) | `conflict_lifecycle_events` | `human` resolutions (`resolved` / `dismissed`) stay intact unless underlying `claim_evidence` anchors leave `valid` (`reverify`/`lost`). | `DISTINCT ON (conflict_id) ... WHERE created_at <= $T_tx ORDER BY conflict_id, event_seq DESC` |
| **Impact Assessments** | `impact_assessments FOR UPDATE` (`last_event_seq`) | `impact_lifecycle_events` | Keyed uniquely by `(org_id, trigger_claim_version_id, target_key)`. Human `confirmed` / `not_applicable` states survive recomputes unless confirmed edges are `rejected`/`superseded`. | `DISTINCT ON (impact_assessment_id) ... WHERE created_at <= $T_tx ORDER BY impact_assessment_id, event_seq DESC` |

---

## 3. Contradiction Detection & `pgvector >= 0.8.0` Retrieval `[Finalized]`

1. **Filtered HNSW Under Tenant RLS:** Queries inside `withOrgContext()` set `SET LOCAL hnsw.iterative_scan = 'relaxed_order'` (`hnsw.max_scan_tuples = 20000`) with a materialized CTE (`ORDER BY dist + 0`), falling back to exact sequential scan for smaller tenant subsets (`< 1,000` active rows `[Verify at Implementation]`).
2. **Gemini Grounding & Canonical Conflict Pairs:** Prompt-local labels (`c1`, `d1`) reject hallucinated IDs; `conflicts` enforces `claim_a_version_id < claim_b_version_id` and `UNIQUE (org_id, claim_a_version_id, claim_b_version_id)`.

---

## 4. Deterministic Bounded Graph Traversal & Overflow Guarantees

### 4.1 Explicit Unrolled Bounded BFS (No Unordered `LIMIT`) `[Proposed]`
Because authoritative impact depth is fixed at **`depth <= 3`** (`[Finalized]`), Tessivra unrolls `hop_1 → hop_2 → hop_3` cleanly in SQL instead of relying on an unordered `LIMIT 2000` over a recursive CTE. Every hop enforces:
- **Strict confirmed-edge & temporal filter:** `e.current_status = 'confirmed'` and active at `$asOfBiz`.
- **Per-parent fan-out cap with overflow detection:** `LATERAL (... ORDER BY e.latest_confidence DESC, e.created_at ASC, e.id ASC LIMIT 51)` takes top 50 edges (`rn <= 50`) while flagging `per_node_overflow = true` whenever row `51` exists (`hub-degree overflow`).
- **Deterministic global frontier cap with overflow detection:** Each ordered frontier checks `LIMIT 2001` explicitly ordered by `(depth ASC, min_confidence DESC, edge_path ASC, node_path ASC)`. Keeping rows `<= 2,000` is 100% deterministic, and row `2001` sets `frontier_overflow = true`.
- **Explicit `org_id` equality on every join:** Every join (`kg_edges`, `kg_nodes`, `provenance_refs`, `document_sections`, `document_version_state`, `document_versions`, `documents`) joins explicitly on matching `org_id` alongside RLS.
- **Non-authoritative incomplete-run guardrail (`[Finalized]`):** Whenever `per_node_overflow_count > 0` OR `frontier_overflow = true`, the traversal **MUST** persist `impact_assessments.truncated = true`, `completeness_status = 'truncated_frontier'` (or `'partial_inputs'` when upstream parse/extract was partial), and `truncation_details`. Incomplete/truncated assessments **can never** satisfy automated clean-impact clearance and render a mandatory UI/MCP incomplete-coverage banner.

```sql
WITH RECURSIVE
-- Note: depth is strictly capped at 3; explicit hop CTEs guarantee deterministic ordering & overflow detection.
seeds AS (
  SELECT
    NULLIF(current_setting('app.current_org_id', true), '')::uuid AS org_id,
    s.seed_node_id
  FROM unnest($1::uuid[]) AS s(seed_node_id)
),
hop_1_probe AS (
  SELECT
    s.org_id,
    e.to_node_id AS node_id,
    1 AS depth,
    ARRAY[e.from_node_id, e.to_node_id] AS node_path,
    ARRAY[e.id] AS edge_path,
    ARRAY[e.relation] AS relation_path,
    e.latest_confidence AS min_confidence,
    COUNT(*) OVER (PARTITION BY s.seed_node_id) AS out_degree_probe
  FROM seeds s
  CROSS JOIN LATERAL (
    SELECT e.*
    FROM kg_edges e
    WHERE e.org_id = s.org_id
      AND e.from_node_id = s.seed_node_id
      AND e.current_status = 'confirmed'
      AND (e.current_valid_from IS NULL OR e.current_valid_from <= $2::timestamptz)
      AND (e.current_valid_to IS NULL OR e.current_valid_to > $2::timestamptz)
    ORDER BY e.latest_confidence DESC, e.created_at ASC, e.id ASC
    LIMIT 51 -- 50 kept + 1 overflow detector
  ) e
),
hop_1_dedup AS (
  SELECT DISTINCT ON (node_id)
    org_id, node_id, depth, node_path, edge_path, relation_path, min_confidence,
    (out_degree_probe > 50) AS parent_overflow
  FROM (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY node_path[1] ORDER BY min_confidence DESC, edge_path ASC, node_path ASC) AS rn
    FROM hop_1_probe
  ) ranked_edges
  WHERE rn <= 50
  ORDER BY node_id, edge_path ASC, node_path ASC
),
hop_1_capped AS (
  SELECT *, (COUNT(*) OVER () > 2000) AS frontier_overflow
  FROM hop_1_dedup
  ORDER BY min_confidence DESC, edge_path ASC, node_path ASC
  LIMIT 2001
),
hop_1 AS (
  SELECT * FROM hop_1_capped ORDER BY min_confidence DESC, edge_path ASC, node_path ASC LIMIT 2000
),
hop_2_probe AS (
  SELECT
    h1.org_id,
    e.to_node_id AS node_id,
    2 AS depth,
    h1.node_path || e.to_node_id AS node_path,
    h1.edge_path || e.id AS edge_path,
    h1.relation_path || e.relation AS relation_path,
    LEAST(h1.min_confidence, e.latest_confidence) AS min_confidence,
    COUNT(*) OVER (PARTITION BY h1.node_id) AS out_degree_probe
  FROM hop_1 h1
  CROSS JOIN LATERAL (
    SELECT e.*
    FROM kg_edges e
    WHERE e.org_id = h1.org_id
      AND e.from_node_id = h1.node_id
      AND e.current_status = 'confirmed'
      AND (e.current_valid_from IS NULL OR e.current_valid_from <= $2::timestamptz)
      AND (e.current_valid_to IS NULL OR e.current_valid_to > $2::timestamptz)
      AND NOT (e.to_node_id = ANY(h1.node_path))
      AND NOT EXISTS (SELECT 1 FROM seeds s WHERE s.org_id = e.org_id AND s.seed_node_id = e.to_node_id)
      AND NOT EXISTS (SELECT 1 FROM hop_1 prev WHERE prev.org_id = e.org_id AND prev.node_id = e.to_node_id)
    ORDER BY e.latest_confidence DESC, e.created_at ASC, e.id ASC
    LIMIT 51
  ) e
),
hop_2_dedup AS (
  SELECT DISTINCT ON (node_id)
    org_id, node_id, depth, node_path, edge_path, relation_path, min_confidence,
    (out_degree_probe > 50) AS parent_overflow
  FROM (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY node_path[2] ORDER BY min_confidence DESC, edge_path ASC, node_path ASC) AS rn
    FROM hop_2_probe
  ) ranked_edges
  WHERE rn <= 50
  ORDER BY node_id, edge_path ASC, node_path ASC
),
hop_2_capped AS (
  SELECT *, (COUNT(*) OVER () > 2000) AS frontier_overflow
  FROM hop_2_dedup
  ORDER BY min_confidence DESC, edge_path ASC, node_path ASC
  LIMIT 2001
),
hop_2 AS (
  SELECT * FROM hop_2_capped ORDER BY min_confidence DESC, edge_path ASC, node_path ASC LIMIT 2000
),
hop_3_probe AS (
  SELECT
    h2.org_id,
    e.to_node_id AS node_id,
    3 AS depth,
    h2.node_path || e.to_node_id AS node_path,
    h2.edge_path || e.id AS edge_path,
    h2.relation_path || e.relation AS relation_path,
    LEAST(h2.min_confidence, e.latest_confidence) AS min_confidence,
    COUNT(*) OVER (PARTITION BY h2.node_id) AS out_degree_probe
  FROM hop_2 h2
  CROSS JOIN LATERAL (
    SELECT e.*
    FROM kg_edges e
    WHERE e.org_id = h2.org_id
      AND e.from_node_id = h2.node_id
      AND e.current_status = 'confirmed'
      AND (e.current_valid_from IS NULL OR e.current_valid_from <= $2::timestamptz)
      AND (e.current_valid_to IS NULL OR e.current_valid_to > $2::timestamptz)
      AND NOT (e.to_node_id = ANY(h2.node_path))
      AND NOT EXISTS (SELECT 1 FROM seeds s WHERE s.org_id = e.org_id AND s.seed_node_id = e.to_node_id)
      AND NOT EXISTS (SELECT 1 FROM hop_1 prev WHERE prev.org_id = e.org_id AND prev.node_id = e.to_node_id)
      AND NOT EXISTS (SELECT 1 FROM hop_2 prev WHERE prev.org_id = e.org_id AND prev.node_id = e.to_node_id)
    ORDER BY e.latest_confidence DESC, e.created_at ASC, e.id ASC
    LIMIT 51
  ) e
),
hop_3_dedup AS (
  SELECT DISTINCT ON (node_id)
    org_id, node_id, depth, node_path, edge_path, relation_path, min_confidence,
    (out_degree_probe > 50) AS parent_overflow
  FROM (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY node_path[3] ORDER BY min_confidence DESC, edge_path ASC, node_path ASC) AS rn
    FROM hop_3_probe
  ) ranked_edges
  WHERE rn <= 50
  ORDER BY node_id, edge_path ASC, node_path ASC
),
hop_3_capped AS (
  SELECT *, (COUNT(*) OVER () > 2000) AS frontier_overflow
  FROM hop_3_dedup
  ORDER BY min_confidence DESC, edge_path ASC, node_path ASC
  LIMIT 2001
),
hop_3 AS (
  SELECT * FROM hop_3_capped ORDER BY min_confidence DESC, edge_path ASC, node_path ASC LIMIT 2000
),
overflow_summary AS (
  SELECT
    COALESCE(BOOL_OR(parent_overflow OR frontier_overflow), false) AS traversal_truncated,
    COUNT(*) FILTER (WHERE parent_overflow) AS truncated_hub_count
  FROM (
    SELECT parent_overflow, frontier_overflow FROM hop_1_capped
    UNION ALL
    SELECT parent_overflow, frontier_overflow FROM hop_2_capped
    UNION ALL
    SELECT parent_overflow, frontier_overflow FROM hop_3_capped
  ) flags
),
all_hops AS (
  SELECT org_id, node_id, depth, node_path, edge_path, relation_path, min_confidence FROM hop_1
  UNION ALL
  SELECT org_id, node_id, depth, node_path, edge_path, relation_path, min_confidence FROM hop_2
  UNION ALL
  SELECT org_id, node_id, depth, node_path, edge_path, relation_path, min_confidence FROM hop_3
),
final_frontier AS (
  SELECT *, (COUNT(*) OVER () > 2000) AS final_cap_hit
  FROM all_hops
  ORDER BY depth ASC, min_confidence DESC, edge_path ASC, node_path ASC
  LIMIT 2001
),
shortest_paths AS (
  SELECT DISTINCT ON (node_id)
    org_id, node_id, depth AS hop_distance, node_path, edge_path, relation_path, final_cap_hit
  FROM (
    SELECT * FROM final_frontier ORDER BY depth ASC, min_confidence DESC, edge_path ASC, node_path ASC LIMIT 2000
  ) bounded
  ORDER BY node_id, depth ASC, edge_path ASC, node_path ASC
)
SELECT
  sp.node_id,
  kn.kind AS node_kind,
  kn.canonical_name,
  sp.hop_distance,
  sp.node_path,
  sp.edge_path,
  sp.relation_path,
  (ov.traversal_truncated OR sp.final_cap_hit) AS is_truncated,
  ov.truncated_hub_count,
  d.id AS affected_document_id,
  d.title AS affected_document_title,
  dv.id AS affected_document_version_id,
  ds.id AS cited_section_id,
  ds.heading AS cited_section_heading
FROM shortest_paths sp
CROSS JOIN overflow_summary ov
JOIN kg_nodes kn
  ON kn.org_id = sp.org_id
  AND kn.id = sp.node_id
LEFT JOIN provenance_refs pr
  ON pr.org_id = sp.org_id
  AND (pr.kg_node_id = sp.node_id OR pr.kg_edge_id = ANY(sp.edge_path))
LEFT JOIN document_sections ds
  ON ds.org_id = pr.org_id
  AND ds.document_version_id = pr.document_version_id
  AND ds.id = pr.section_id
LEFT JOIN document_version_state dvs
  ON dvs.org_id = ds.org_id
  AND dvs.document_version_id = ds.document_version_id
  AND dvs.active_parse_attempt_id = ds.parse_attempt_id
LEFT JOIN document_versions dv
  ON dv.org_id = dvs.org_id
  AND dv.id = dvs.document_version_id
LEFT JOIN documents d
  ON d.org_id = dv.org_id
  AND d.id = dv.document_id
  AND d.current_version_id = dv.id
  AND d.status = 'active';
```

- **Proposed Links UI Panel:** A parallel `depth = 1` read-only query (`current_status = 'proposed'`) populates a separate `"Suggested / Unconfirmed Relationships"` panel without triggering authoritative impact alerts.

---

## 5. Technical Uncertainties Resolution Matrix

| # | Uncertainty | Decision Status | Resolution & Verification Note |
| :--- | :--- | :--- | :--- |
| **1** | Gemini embedding model & dimensionality | `[Finalized]` | `gemini-embedding-001`, `outputDimensionality: 1536` (`ADR-002`); `[Verify at Implementation]` benchmark `1536` vs `768`/`3072`. |
| **2** | `pgvector` `halfvec` & HNSW under RLS | `[Finalized]` | `pgvector >= 0.8.0`, `SET LOCAL hnsw.iterative_scan = 'relaxed_order'`; `[Verify at Implementation]` verify exact-scan `< 1,000` cutoff. |
| **3** | Commit-ordered lifecycle & bi-temporal replay | `[Finalized]` | Per-aggregate row lock (`FOR UPDATE`), per-aggregate `event_seq`, post-lock `GREATEST(clock_timestamp(), last_event_at)`, full snapshots. |
| **4** | Deterministic bounded traversal & overflow flagging | `[Finalized]` / `[Proposed]` | Ordered `hop_1..hop_3` unroll (`depth <= 3`, per-node top-50, ordered `2,000` cap, overflow probe, `truncated = true`, explicit `org_id` joins); `[Verify at Implementation]` tune `50`/`2,000` caps. |

---

## 6. Impact Precision, Grouping, Context & Contradiction Hardening

- **Claim-level context classification (`classifyClaimContext`):** Evaluates section headings, section paths, verbatim evidence quotes, claim statements, and `temporalStatus` (`operational` vs `illustrative_or_demo` vs `historical_or_superseded` vs `ambiguous_context`), never inferring historical status from filename alone. Demo walkthroughs, historical baselines, and future-effective claims are excluded from false `confirmed_outdated` findings and active contradictions; ambiguous phrasing mixing historical and active obligation cues routes to `potentially_affected` with `uncertain` relationship.
- **Domain token & entity grounding:** Generic workflow/verification/meta terms and software `return`/`returns` statements are excluded from commerce `refund` aliasing unless paired with commerce context (`product/customer/free returns`, `return policy/window`). Knowledge graph team/process edges require evidence-grounded context; operational SOP rules may inherit verified teams from operational claims within the same SOP document, while technical/illustrative docs remain unlinked unless explicitly evidenced.
- **Document-level grouping (`groupImpactFindingsByDocument`):** Exposed cleanly as `groupedFindings` on `ChangeAnalysisDto` and `groupedItems` on `/findings` endpoints, consolidating repeated claim-level findings within the same `(affectedDocumentId, claimChangeId, impactClassification, remediationActionBucket)` without discarding individual claim evidence or blocking per-claim human approval/rejection.
- **Non-probabilistic score presentation:** Certainty values computed by `computeDeterministicConfidence` are explicitly labeled as deterministic heuristic scores (`X/100 heuristic score`), separated from consequence severity (`computeIndependentSeverity`), and all human decisions preserve the boundary that approving/rejecting records an audit decision without altering source documents.
