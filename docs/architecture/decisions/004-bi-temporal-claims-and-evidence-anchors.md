# ADR-004: Bi-Temporal Versioned Claims & Unified `EvidenceAnchor`

- **Status:** Finalized
- **Date:** 2026-12-04

## Context
Graphiti provides bi-temporal edges (`valid_at`/`invalid_at` + `created_at`/`expired_at`) but lacks quote-level evidence and human ratification; Lockstep provides CAS-versioned rules and verbatim evidence checks; Docling provides `page_no`/`bbox` for PDFs but structural-only trees for DOCX/HTML/MD.

## Decision
1. Model `claims` (locked `FOR UPDATE` + CAS `last_event_seq`/`current_version` + `(org_id, id, current_version_id)` FK to `claim_versions(org_id, claim_id, id)`) + strictly append-only `claim_versions` + strictly append-only `claim_lifecycle_events` with **per-aggregate monotonic `event_seq`** (`UNIQUE(org_id, claim_id, event_seq)`), post-lock `GREATEST(clock_timestamp(), last_event_at)` timestamps (avoiding `now()` tx-start inversion and non-transactional `IDENTITY` sequences), full-snapshot `resulting_status` / `effective_from` / `effective_to`, and target-bound `(org_id, claim_version_id, approval_id)` FK. Current business-effective claims derive deterministically via `ORDER BY claim_version_id, event_seq DESC` without `COALESCE` NULL masking.
2. Model strictly append-only `claim_evidence` (locked via `SELECT ... FOR UPDATE` without triggering `BEFORE UPDATE`) with composite `(org_id, document_version_id, section_id)` FK to `document_sections`, discriminated union `EvidenceAnchor` (`pdf_bbox` vs `structured_node`), and append-only `evidence_anchor_events` (`event_seq`, `valid | reverify | lost`) with `(org_id, checked_against_doc_version_id, relocated_section_id)` scoping.

## Consequences
- **Positive:** Supports historical point-in-time queries, future-effective policies, lossless PDF/DOCX evidence rendering, and zero hallucinated citations.
- **Negative:** Requires maintaining section-matching heuristics across document revisions so unchanged sections reuse verified evidence cleanly.
- **Open Question:** Define cross-page table stitching rules if multi-page policy tables split rules across page boundaries in Docling.
