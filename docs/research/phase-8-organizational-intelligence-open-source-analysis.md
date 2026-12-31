# Phase 8 Open-Source Research: Organizational Intelligence & Dependency Mapping

This analysis grounds Tessivra AI's Phase 8 design in the existing repository research documents (`docs/research/graphiti-cognee-analysis.md`, `docs/research/onyx-connector-deep-dive.md`, `docs/research/docling-technical-analysis.md`, `docs/research/connector-architecture-blueprint.md`) and compares relevant open-source graph/memory approaches against Tessivra's PostgreSQL-only modular monolith constraints.

## Architectural Decision Summary

Tessivra AI keeps **PostgreSQL + pgvector + FTS** as its single source of truth. We explicitly avoid introducing Neo4j, MongoDB, Redis, Kafka, or separate graph engines during Phase 8.

| System | Primary Strength | License / Operational Model | Adopted Pattern for Tessivra Phase 8 | Rejected / Deferred |
| --- | --- | --- | --- | --- |
| **Graphiti** (Zep) | Bi-temporal edges (`valid_from` / `valid_until`) and supersession | Open-source temporal KG framework (Neo4j/FalkorDB) | Temporal edge validity (`validFrom`, `validUntil`), `asOfDate` traversal filtering, non-destructive supersession | Separate Neo4j/FalkorDB runtime |
| **Cognee** | Modular ECL (Extract–Cognify–Load) pipelines | Open-source Python memory layer | Explicit entity alias resolution separated from ingestion | Python graph orchestration runtime |
| **Microsoft GraphRAG** | Hierarchical community summaries over documents | MIT-licensed research pipeline | Bounded multi-hop reasoning with explicit evidence attribution | Unbounded global community summarization costs |
| **Onyx** | Enterprise connector sync, permissions, and hybrid retrieval | Open-source enterprise search | Tenant isolation (`organization_id` + PostgreSQL RLS) and provenance linking | External vector DB / Vespa stack |
| **Apache AGE** | OpenCypher graph queries inside PostgreSQL | Apache-2.0 PostgreSQL extension | Relational graph modeling in PostgreSQL | Installing custom PG extension (bounded BFS in TypeScript avoids extension ops burden) |

## Key Engineering Trade-offs Applied in Phase 8

1. **Bounded BFS in TypeScript over PostgreSQL tables** (`apps/api/src/knowledge/dependency-engine.ts`):
   - Enforces `maxDepth` (1–6) and `maxPaths` (1–200) deterministically.
   - Prevents infinite loops with per-path cycle detection.
   - Computes propagated confidence across hops and preserves exact verbatim evidence quotes.
   - Filters edges temporally using `asOfDate` (`validFrom <= asOfDate < validUntil`).
2. **Non-destructive Entity Resolution** (`apps/api/src/knowledge/entity-resolution.ts`):
   - Deterministic normalization + alias lookup + token-Jaccard similarity.
   - Blocks fuzzy merging of `person` entities and incompatible entity types (e.g., `policy` vs `system_application`).
   - Never silently merges entities; human approval links aliases while preserving source history.
3. **Evidence-Grounded Governance Checks** (`apps/api/src/knowledge/governance-engine.ts`):
   - Uses cautious wording (*"not established from available evidence"*) instead of claiming organizational failure.
   - Computes deterministic SHA-256 `findingFingerprint` values to prevent duplicate findings across repeated scans.
