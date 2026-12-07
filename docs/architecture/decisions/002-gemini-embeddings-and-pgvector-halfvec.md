# ADR-002: `gemini-embedding-001` (1536d) with `pgvector` `halfvec` HNSW

- **Status:** Finalized
- **Date:** 2026-12-04

## Context
Google's `gemini-embedding-001` produces `3072`-dimensional vectors by default and supports Matryoshka truncation (`128–3072`, with `768`, `1536`, and `3072` recommended). Meanwhile, `pgvector` HNSW indexes cap standard `vector` (`FP32`) at `2,000` dimensions and `halfvec` (`FP16`, `pgvector >= 0.7.0`) at `4,000` dimensions. Under multi-tenant RLS filtering, pre-`0.8.0` HNSW post-filtering can under-return results for smaller organizations; `pgvector >= 0.8.0` resolves this via `hnsw.iterative_scan`.

## Decision
1. Configure `gemini-embedding-001` with `outputDimensionality: 1536`. `[Proposed]`
2. Store embeddings in PostgreSQL as `halfvec(1536)` and index with HNSW (`halfvec_cosine_ops`, `m = 16, ef_construction = 64`, query `hnsw.ef_search = 100`). `[Proposed]`
3. Require `pgvector >= 0.8.0` `[Finalized]` and set `SET LOCAL hnsw.iterative_scan = 'relaxed_order'` (with exact sequential scan fallback for small org subsets `< 1,000` rows `[Verify at Implementation]`).

## Consequences
- **Positive:** 50% lower RAM and disk usage than `vector(1536)`, 75% lower than `vector(3072)`, direct HNSW compatibility, accurate RLS-filtered recall via iterative scan, and headroom to bump to `3072`d later if needed.
- **Negative:** Requires PostgreSQL with `pgvector >= 0.8.0`.
- **Open Question:** Validate `1536`d vs `768`d vs `3072`d retrieval precision and exact-scan row threshold on Tessivra's policy/SOP evaluation corpus (`[Verify at Implementation]`).
