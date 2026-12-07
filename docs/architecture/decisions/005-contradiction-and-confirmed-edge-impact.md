# ADR-005: Co-Location Filtering, Prompt-Local Contradiction Review & Confirmed-Edge Impact

- **Status:** Finalized
- **Date:** 2026-12-04

## Context
Running LLM contradiction checks across all pairs of organizational claims is $O(N^2)$ and prone to ID hallucinations or silent overwriting of human decisions (Cognee/Graphiti analysis). Allowing unverified LLM-inferred graph edges into impact alerts causes alert fatigue (Lockstep analysis).

## Decision
1. Filter contradiction candidates via scope/entity co-location + `halfvec` cosine + Postgres FTS before invoking Gemini.
2. Ground Gemini contradiction prompts using Cognee's prompt-local label pattern (`c1`, `d1`) and reject unshown labels.
3. Enforce canonical pair ordering (`claim_a_version_id < claim_b_version_id`) and `UNIQUE (org_id, claim_a_version_id, claim_b_version_id)` on `conflicts`, serialize transitions under `conflicts FOR UPDATE` into append-only `conflict_lifecycle_events` (per-conflict `event_seq`, post-lock `clock_timestamp()`, `approval_id` FK), classify conflicts as `time_varying` or `fixed`, and preserve `human` resolutions across re-scans unless evidence anchors invalidate (`reverify`/`lost`).
4. Model `kg_edges` + append-only `kg_edge_lifecycle_events` (`event_seq`, `approval_id` FK) and `impact_assessments` + `impact_lifecycle_events` (`event_seq`, `UNIQUE(org_id, trigger_claim_version_id, target_key)`). Only `current_status = 'confirmed'` edges participate in **deterministic unrolled `hop_1..hop_3` traversal** (`depth <= 3`, per-hop `LATERAL LIMIT 51` top-50 + overflow probe, ordered `2,000`-row cap + `LIMIT 2001` probe, explicit `org_id` joins, `provenance_refs` join to active documents). Whenever any traversal cap fires or upstream stage was partial, persist `truncated = true` and `completeness_status <> 'complete'` and prohibit silent complete-impact sign-off.

## Consequences
- **Positive:** Bounded LLM cost, zero hallucinated conflict IDs, preserved human authority, and high-signal impact alerts.
- **Negative:** Newly extracted cross-entity relationships require one-click reviewer confirmation before triggering downstream alerts.
- **Open Question:** Determine whether deterministic metadata rules (e.g., document `owner_team_node_id` set on upload) should auto-land as `confirmed` edges.
