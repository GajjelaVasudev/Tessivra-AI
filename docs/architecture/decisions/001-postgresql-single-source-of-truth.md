# ADR-001: PostgreSQL as Single Source of Truth (No Separate Graph/Vector DB)

- **Status:** Finalized
- **Date:** 2026-12-04

## Context
Graphiti requires Neo4j, FalkorDB, Neptune, or Relate; Cognee relies on Ladybug/Neo4j and LanceDB in production (noting its Postgres graph adapter is demo-only). Running a separate graph or vector database introduces dual-write consistency risks, extra infrastructure cost, and weakens PostgreSQL RLS isolation.

## Decision
Use **PostgreSQL 16+** (with `pgvector >= 0.8.0`, built-in `tsvector` FTS, `pg-boss`, and forced PostgreSQL RLS) via **Drizzle ORM** as the single source of truth for relational records, vector search, full-text search, job queues, knowledge graph (`kg_nodes`, `kg_edges`), and immutable audit history.

## Consequences
- **Positive:** Atomic ACID transactions across claims, lifecycle events, evidence, conflicts, approvals, and audit events; unified RLS tenant isolation + composite `(org_id, id)` FKs; minimal solo-developer ops footprint.
- **Negative:** Graph traversals rely on bounded hop-unrolled SQL CTEs (`depth <= 3`, ordered per-node `LIMIT 51` overflow probe, `node_path`/`edge_path` provenance) rather than Cypher, requiring indexing `(org_id, from_node_id, current_status)`.
- **Open Question:** At multi-million-edge tenant scale (well beyond initial roadmap), evaluate read replicas or materialized neighborhood views before considering an external graph store.
