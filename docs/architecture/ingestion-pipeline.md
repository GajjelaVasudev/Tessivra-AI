# Tessivra AI — Ingestion Pipeline & Unified Evidence Model

> **Status:** Architecture Blueprint (Pre-Implementation)  
> **Scope:** Unified `EvidenceAnchor` model, end-to-end document ingestion pipeline (`pg-boss`), Docling Python sidecar HTTP contract, normalization, verbatim quote verification, and initial deployment blob storage strategy.

---

## 1. Unified Evidence Model (`EvidenceAnchor`)

Based on Task 02 (`docling-technical-analysis.md#L77-L82`), Docling emits `ProvenanceItem` (`page_no`, `bbox`, `charspan`) for PDF/image inputs, **but emits 0 `ProvenanceItem`s for DOCX/Markdown/HTML** (declarative formats). Therefore, Tessivra defines a discriminated union `EvidenceAnchor` (validated via Zod) that normalizes provenance uniformly across formats while never relying on LLM summaries as evidence.

### 1.1 `EvidenceAnchor` Schema (Zod / JSONB Shape)
```typescript
type EvidenceAnchor =
  | {
      kind: "pdf_bbox";
      documentId: string;
      documentVersionId: string;
      sectionId: string | null;
      pageNo: number;              // 1-indexed from Docling ProvenanceItem.page_no
      bbox: { l: number; t: number; r: number; b: number; coordOrigin: "BOTTOMLEFT" | "TOPLEFT" };
      doclingItemRef: string;      // e.g., "#/texts/42" or "#/tables/3"
      sectionPath: string[];       // Heading ancestry e.g. ["3. Refunds", "3.2 Eligibility"]
      quoteHash: string;           // sha256 of normalized verbatim quote
    }
  | {
      kind: "structured_node";     // DOCX, HTML, MD, TXT
      documentId: string;
      documentVersionId: string;
      sectionId: string | null;
      doclingItemRef: string;      // Stable path/item ref within DoclingDocument JSON
      sectionPath: string[];       // Heading ancestry from Docling tree
      cellCoords?: { row: number; col: number }; // Present if extracted from a TableItem
      quoteHash: string;
    };
```

### 1.2 Verbatim Evidence Gate & Anchor Verification
1. **Extraction Verification (Adapted from Lockstep `validateExtraction`):**
   - Every claim or rule extracted by Gemini MUST include `verbatimQuote` and `sectionId`.
   - Before persisting `claim_evidence`, the worker normalizes whitespace/case and checks `normalizedSectionText.includes(normalizedQuote)` (with fallback fuzzy token alignment only to locate character offsets, **never** rewriting the stored verbatim quote). If the quote is absent from the source section, the extracted claim is rejected or quarantined—never stored as verified evidence.
2. **Anchor Status Lifecycle (`evidence_anchor_events` — Append-Only):** `[Finalized]`
   - `claim_evidence` rows are **strictly immutable** once inserted (capturing the original `document_version_id`, `section_id`, `verbatim_quote`, `char_start`, `char_end`, and `quote_hash`).
   - Revalidation state transitions are appended to `evidence_anchor_events` (current anchor status is derived from the latest `evidence_anchor_events` row per `claim_evidence_id`):
     - `valid`: Initial anchor verified against the target `document_version` (or confirmed still valid after an unchanged revision).
     - `reverify`: Source section changed in a newer document version; human or re-extraction must confirm whether the evidence still applies.
     - `lost`: Referenced section/content was deleted in a newer version; **never silently re-pointed** (Lockstep anti-silent-repoint rule).

---

## 2. Document Ingestion Pipeline (`pg-boss`)

### 2.0 Job Generation vs. Execution Attempts (`[Finalized]`)

Tessivra strictly separates the **logical work generation** from **physical worker executions** so multi-attempt `pg-boss` retries never falsely fail stale-job checks:

| Concept | Database Representation | Queue Payload Field | Lifecycle Semantics |
| :--- | :--- | :--- | :--- |
| **Job Generation** | `document_version_state.<stage>_generation` (`parse_generation` init `1`, `extract_generation`/`analyze_generation` init `0` and `+1` per logical request) + `ingestion_attempts.job_generation` | `jobGeneration` (constant across all `pg-boss` deliveries/retries of that logical request) | Identifies the currently authorized logical request for `(document_version_id, stage)`. Manual re-parse / re-extract / re-analyze or upstream re-publication increments `<stage>_generation`, immediately superseding all queued/in-flight deliveries from older generations. |
| **Execution Attempt** | `ingestion_attempts` (`id`, `attempt_number`, `parent_attempt_id`, `pg_boss_job_id`, `execution_status`, `lease_expires_at`, `is_published`) | `initialAttemptId` (queued slot allocated at enqueue; **no** static `attemptNumber` in queue messages) | Identifies one physical worker run. Reuses `initialAttemptId` *only* if that row is still `queued` (pre-claim crash); every retry after a failed, unavailable, or lease-expired run allocates a new row (`attempt_number = max + 1`, `parent_attempt_id = priorAttempt.id`) inside the **same** `job_generation`. |

```
Upload (Express)
  │ 1. Auth + RBAC + MIME/magic-byte & size check (max 50 MiB MVP) [Finalized]
  │ 2. Compute sha256 -> deduplicate or store raw bytes in Blob Storage [Finalized]
  │ 3. In one tx: insert immutable document_versions, initialize document_version_state
  │    (parse_generation = 1, extract_generation = 0, analyze_generation = 0,
  │     parse_status = 'queued', extract_status = 'pending', analyze_status = 'pending'),
  │    create ingestion_attempts row A1 (stage = 'parse', job_generation = 1, attempt_number = 1,
  │     upstream_attempt_id = NULL, execution_status = 'queued'),
  │    enqueue pg-boss job J1 (singletonKey: "parse:" + documentVersionId + ":gen:1"), stamp A1.pg_boss_job_id = J1
  │ 4. Queue payload: ingest.parse { orgId, documentId, documentVersionId, jobGeneration: 1, initialAttemptId: A1, blobKey, mimeType }
  ▼
Worker: ingest.parse [Finalized]
  │ 1. Stage-generic Claim TX1 (stage = "parse"): lock document_version_state FOR UPDATE;
  │    verify payload.jobGeneration === dvs.parse_generation; reuse queued initialAttemptId or allocate attempt_number + 1
  │ 2. Outside TX: Read Blob Storage -> POST /internal/parse -> Docling Python Sidecar (timeout: 120s)
  │ 3. Zod-validate Docling response -> map confidence, error_details, and timings
  │ 4. Stage Normalized DoclingDocument -> insert document_sections & document_chunks tagged with effectiveAttemptId
  │ 5. Stage-generic Publish/Quarantine TX3 (stage = "parse"): lock document_version_state FOR UPDATE;
  │    verify payload.jobGeneration === dvs.parse_generation AND effectiveAttemptId is latest 'running' attempt
  │    - If 'completed': is_published = true, active_parse_attempt_id = effectiveAttemptId, parse_status = 'completed',
  │      advance documents.current_version_id, increment dvs.extract_generation += 1 AND dvs.analyze_generation += 1,
  │      create extract attempt (upstream_attempt_id = effectiveAttemptId), enqueue ingest.extract (gen: nextExtractGen)
  │    - If 'partial': KEEP is_published = false (quarantined), parse_status = 'partial'; DO NOT advance active_parse_attempt_id or downstream
  ▼
Worker: ingest.extract [Finalized]
  │ 1. Stage-generic Claim TX1 (stage = "extract"): lock document_version_state FOR UPDATE;
  │    verify payload.jobGeneration === dvs.extract_generation AND payload.parseAttemptId === dvs.active_parse_attempt_id
  │ 2. Outside TX: Call Gemini API on new/changed sections + Verbatim Quote Gate + batch-embed + entity resolution
  │ 3. Stage-generic Publish TX3 (stage = "extract"): lock document_version_state FOR UPDATE;
  │    fence dvs.extract_generation === payload.jobGeneration, dvs.active_parse_attempt_id === payload.parseAttemptId,
  │    and latest 'running' attempt identity
  │    - Persist claims, claim_versions, claim_lifecycle_events, claim_evidence, evidence_anchor_events, kg_nodes/edges, provenance_refs
  │    - If 'completed': is_published = true, active_extract_attempt_id = effectiveAttemptId, extract_status = 'completed',
  │      increment dvs.analyze_generation += 1, create analyze attempt (upstream_attempt_id = effectiveAttemptId),
  │      enqueue analyze.impact { ..., allowPartialInput: false }
  │    - If 'partial': save succeeded claims as proposed, is_published = false, extract_status = 'partial',
  │      completeness_status = 'partial_inputs'; optional degraded analyze.impact increments analyze_generation += 1
  │      and enqueues with { extractAttemptId: effectiveAttemptId, allowPartialInput: true }
  ▼
Worker: analyze.impact [Finalized]
  │ 1. Stage-generic Claim TX1 (stage = "analyze"): lock document_version_state FOR UPDATE;
  │    verify payload.jobGeneration === dvs.analyze_generation AND upstream extract validity:
  │    - allowPartialInput = false -> payload.extractAttemptId === dvs.active_extract_attempt_id
  │    - allowPartialInput = true  -> partial attempt E matches job_generation = dvs.extract_generation AND E.upstream_attempt_id === dvs.active_parse_attempt_id
  │ 2. Outside TX + Candidate Filtering: section-change matching, pgvector >= 0.8.0 iterative_scan + FTS, Gemini verification
  │ 3. Stage-generic Traversal & Publish TX3 (stage = "analyze"): lock document_version_state FOR UPDATE;
  │    fence dvs.analyze_generation === payload.jobGeneration, upstream extract lineage, and latest 'running' attempt identity
  │    - Deterministic unrolled hop_1..hop_3 traversal + upsert conflicts/lifecycle events + impact_assessments/lifecycle events
  │    - If input was partial ('allowPartialInput = true') or analysis itself was 'partial': persist findings with
  │      completeness_status = 'partial_inputs', is_published = false, analyze_status = 'partial' (active_analyze_attempt_id unchanged)
  │    - If 'completed': completeness_status = (truncated ? 'truncated_frontier' : 'complete'), is_published = true,
  │      active_analyze_attempt_id = effectiveAttemptId, analyze_status = 'completed'
```

### 2.1 Canonical `singletonKey`, Job Payloads & Idempotency `[Finalized]`

Retries and manual re-runs **never overwrite or delete** immutable rows (`document_versions`, `document_sections`, `document_chunks`, `claim_versions`, `claim_evidence`). One canonical `singletonKey` rule governs every stage:

> **Canonical `singletonKey` Rule:** Every `pg-boss` job uses **`"<stage>:" + documentVersionId + ":gen:" + jobGeneration`** (for example, `parse:<docVersionId>:gen:2`).
> - Same-generation duplicate enqueues collapse cleanly while allowing a newly triggered manual generation (`gen + 1`) to enqueue immediately without waiting behind an older retrying generation.
> - **`pg-boss` `singletonKey` is never relied on as the sole concurrency safeguard:** PostgreSQL row locking on `document_version_state FOR UPDATE` + `<stage>_generation` / `active_<upstream>_attempt_id` fencing remain authoritative. When Express starts generation `N + 1`, it may optionally call `boss.cancel(...)` on queued generation `N` jobs to save worker cycles, knowing TX1/TX3 fencing guarantees safety even if `cancel` races or misses an active job.

| `pg-boss` Queue | Canonical `singletonKey` | Payload (Zod-Validated) | Stage DB Guards & Attempt Ownership | Retry & Backoff | Publication & Failure Visibility |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `ingest.parse` | `"parse:" + documentVersionId + ":gen:" + jobGeneration` | `{ orgId, documentId, documentVersionId, jobGeneration, initialAttemptId, blobKey, mimeType }` | Requires `payload.jobGeneration === dvs.parse_generation`. Staged sections & chunks keyed by `(org_id, effectiveAttemptId, ordinal)` / `(org_id, effectiveAttemptId, section_id, chunk_index)`. `upstream_attempt_id = NULL`. | 3 retries (`30s, 2m, 10m`) | `execution_status`: `queued \| running \| completed \| partial \| unavailable \| error \| superseded_before_publish`; `partial` stays quarantined (`is_published = false`). |
| `ingest.extract` | `"extract:" + documentVersionId + ":gen:" + jobGeneration` | `{ orgId, documentId, documentVersionId, jobGeneration, parseAttemptId, initialAttemptId, changedSectionIds?: string[] }` | Requires `payload.jobGeneration === dvs.extract_generation` AND `payload.parseAttemptId === dvs.active_parse_attempt_id`. `upstream_attempt_id = parseAttemptId`. Claim/evidence/edge unique keys protect inserts. | 3 retries on 429/5xx (`15s, 1m, 5m`); DLQ on schema error | `partial` persists succeeded claims as `proposed`, keeps `is_published = false`, records failed sections in `error_details`, and sets `completeness_status = 'partial_inputs'`. |
| `analyze.impact` | `"analyze:" + documentVersionId + ":gen:" + jobGeneration` | `{ orgId, documentId, documentVersionId, jobGeneration, extractAttemptId, initialAttemptId, allowPartialInput: boolean, claimVersionIds: string[] }` | Requires `payload.jobGeneration === dvs.analyze_generation` AND valid `extractAttemptId` (`active_extract_attempt_id` when `!allowPartialInput`, or current-gen `partial` extract on active parse when `allowPartialInput`). `upstream_attempt_id = extractAttemptId`. | 3 retries (`15s, 1m, 5m`) | `allowPartialInput` or partial failure sets `completeness_status = 'partial_inputs'` & `is_published = false`; complete capped graph sets `truncated = true` & `truncated_frontier`. |

### 2.2 Stage-Generic Claim & Publish Fencing Protocol `[Finalized]`

Every worker (`ingest.parse`, `ingest.extract`, `analyze.impact`) executes the same parameterized 3-phase protocol (`STAGE_CONFIG[stage]`):

| Parameter | `ingest.parse` (`"parse"`) | `ingest.extract` (`"extract"`) | `analyze.impact` (`"analyze"`) |
| :--- | :--- | :--- | :--- |
| **`generationCol`** | `dvs.parse_generation` | `dvs.extract_generation` | `dvs.analyze_generation` |
| **`statusCol`** | `dvs.parse_status` | `dvs.extract_status` | `dvs.analyze_status` |
| **`activeAttemptCol`** | `dvs.active_parse_attempt_id` | `dvs.active_extract_attempt_id` | `dvs.active_analyze_attempt_id` |
| **Upstream Requirement (`verifyUpstream`)** | None (`null`). | `payload.parseAttemptId !== null && payload.parseAttemptId === dvs.active_parse_attempt_id` | If `!payload.allowPartialInput`: `payload.extractAttemptId === dvs.active_extract_attempt_id`. If `payload.allowPartialInput`: `E = getAttempt(payload.extractAttemptId)` must satisfy `E.stage === 'extract'`, `E.execution_status === 'partial'`, `E.job_generation === dvs.extract_generation`, and `E.upstream_attempt_id === dvs.active_parse_attempt_id`. |
| **Publish Conditions** | `status === 'completed'` (never `'partial'`). | `status === 'completed'` (partial saves claims as `proposed` without publishing `active_extract_attempt_id`). | `status === 'completed' && !payload.allowPartialInput` (`partial` / `partial_inputs` saves flagged findings with `is_published = false`). |
| **On Complete Publish** | `active_parse_attempt_id = id`; `documents.current_version_id = verId`; `extract_generation += 1`; `analyze_generation += 1`; enqueue `ingest.extract`. | `active_extract_attempt_id = id`; `analyze_generation += 1`; enqueue `analyze.impact` (`allowPartialInput: false`). | `active_analyze_attempt_id = id`; set `dvs.completeness_status` (`complete` or `truncated_frontier`). |

```typescript
async function runStageWithFencing<S extends "parse" | "extract" | "analyze">(
  stage: S,
  payload: StagePayload<S>,
  bossJobId: string,
  executeExternalWork: (effectiveAttemptId: string) => Promise<StageResult<S>>,
) {
  const cfg = STAGE_CONFIG[stage];

  // Phase 1: Stage-Generic Claim TX1
  const claim = await withOrgContext(payload.orgId, async (tx) => {
    const dvs = await lockDocumentVersionStateForUpdate(tx, payload.orgId, payload.documentVersionId);

    // 1. Authoritative generation check
    if (payload.jobGeneration !== dvs[cfg.generationCol]) {
      return { action: "reject_noop" as const, reason: "superseded_generation" };
    }
    // 2. Stage-specific upstream lineage check
    if (!(await verifyUpstream(tx, dvs, stage, payload))) {
      return { action: "reject_noop" as const, reason: "stale_upstream_pointer" };
    }

    const genAttempts = await getAttemptsForGenerationDesc(tx, payload.orgId, payload.documentVersionId, stage, payload.jobGeneration);
    const latest = genAttempts[0];

    // 3a. Duplicate delivery after generation already completed
    if (latest?.execution_status === "completed" || latest?.is_published) {
      return { action: "reject_noop" as const, reason: "already_completed" };
    }
    // 3b. Pre-claim crash (Scenario D): reuse initialAttemptId strictly while still 'queued'
    if (latest && latest.id === payload.initialAttemptId && latest.execution_status === "queued") {
      await markAttemptRunning(tx, latest.id, { pgBossJobId: bossJobId, leaseSeconds: cfg.leaseSeconds });
      await updateStageStatus(tx, dvs.document_version_id, stage, "running");
      return { action: "run" as const, effectiveAttemptId: latest.id };
    }
    // 3c. Concurrent duplicate while lease is still active (Scenario E)
    if (latest?.execution_status === "running" && latest.lease_expires_at > (await dbClockTimestamp(tx))) {
      return { action: "reject_noop" as const, reason: "active_execution_in_flight" };
    }
    // 3d. Repeated redelivery or lease expiration (Scenario A / E): fence stranded 'running', allocate new attempt
    if (latest?.execution_status === "running") {
      await markAttemptFailed(tx, latest.id, "error", { code: "LEASE_EXPIRED_SUPERSEDED" });
    }
    const maxAttemptNum = await getMaxAttemptNumberForStage(tx, payload.orgId, payload.documentVersionId, stage);
    const created = await insertRunningAttempt(tx, {
      orgId: payload.orgId,
      documentVersionId: payload.documentVersionId,
      stage,
      jobGeneration: payload.jobGeneration,
      attemptNumber: maxAttemptNum + 1,
      parentAttemptId: latest?.id ?? payload.initialAttemptId,
      upstreamAttemptId: cfg.getUpstreamAttemptId(payload),
      pgBossJobId: bossJobId,
      leaseSeconds: cfg.leaseSeconds,
    });
    await updateStageStatus(tx, dvs.document_version_id, stage, "running");
    return { action: "run" as const, effectiveAttemptId: created.id };
  });

  if (claim.action === "reject_noop") return;

  // Phase 2: External HTTP (Docling / Gemini) & pre-write preparation — strictly OUTSIDE DB transactions
  const result = await executeExternalWork(claim.effectiveAttemptId);

  // Phase 3: Stage-Generic Publish TX3
  await withOrgContext(payload.orgId, async (tx) => {
    const dvs = await lockDocumentVersionStateForUpdate(tx, payload.orgId, payload.documentVersionId);
    const currentAttempt = await getAttemptById(tx, payload.orgId, claim.effectiveAttemptId);
    const latestInGen = await getLatestAttemptForGeneration(tx, payload.orgId, payload.documentVersionId, stage, payload.jobGeneration);

    // Fence superseded generation, rotated upstream pointer (5A/5B), or superseded slow worker (C/E)
    const validUpstream = await verifyUpstream(tx, dvs, stage, payload);
    if (
      payload.jobGeneration !== dvs[cfg.generationCol] ||
      !validUpstream ||
      currentAttempt.execution_status !== "running" ||
      currentAttempt.id !== latestInGen.id
    ) {
      await markAttemptSupersededIfRunning(tx, claim.effectiveAttemptId);
      return; // Never write staged outputs or mutate active_<stage>_attempt_id
    }

    await persistStageOutputs(tx, stage, claim.effectiveAttemptId, result);
    const canPublish = cfg.canPublish(result, payload);
    await finalizeAttempt(tx, claim.effectiveAttemptId, result.executionStatus, {
      isPublished: canPublish,
      completenessStatus: result.completenessStatus,
      errorDetails: result.errorDetails,
    });
    if (canPublish) {
      await advancePointersAndDownstreamGenerations(tx, dvs, stage, claim.effectiveAttemptId, result);
    } else {
      await updateStageStatus(tx, dvs.document_version_id, stage, result.executionStatus); // Preserves prior active pointer!
    }
  });
}
```

### 2.3 Upstream Publication & Downstream Invalidation Semantics `[Finalized]`

| Event | Active Pointer & Downstream Generation Changes | Stale Work Invalidation | Prior Downstream Visibility & Partial/Failed Handling |
| :--- | :--- | :--- | :--- |
| **`parse` publishes `P2`** | `active_parse_attempt_id = P2`; **`extract_generation += 1`**; **`analyze_generation += 1`**; creates queued `extract` attempt (`upstream_attempt_id = P2`) and enqueues `ingest.extract`. | Any queued or running `ingest.extract` targeting `P1` fails `payload.jobGeneration !== dvs.extract_generation` AND `payload.parseAttemptId !== dvs.active_parse_attempt_id`. Any queued/running `analyze.impact` built on pre-`P2` extracts fails `payload.jobGeneration !== dvs.analyze_generation` AND `E.upstream_attempt_id !== dvs.active_parse_attempt_id`. | Prior `active_extract_attempt_id` (`E1`) and `active_analyze_attempt_id` (`A1`) are **not wiped** immediately; instead, `upstream_attempt_id <> active_parse_attempt_id` marks them noticeably `"Stale Relative to Newer Parse P2"` in UI/MCP until `E2` & `A2` publish. If `P2` later fails/stops partial, `P1` never changed (see 5D). |
| **`extract` publishes `E2`** | `active_extract_attempt_id = E2`; **`analyze_generation += 1`**; creates queued `analyze` attempt (`upstream_attempt_id = E2`) and enqueues `analyze.impact` (`allowPartialInput: false`). | Any queued or running `analyze.impact` built on `E1` fails `payload.jobGeneration !== dvs.analyze_generation` AND `payload.extractAttemptId !== dvs.active_extract_attempt_id`. | Prior `active_analyze_attempt_id` remains visible with a `"Stale Relative to Newer Extraction E2"` badge until `A2` completes; human resolutions (`conflicts`, `kg_edges`, `impact_assessments`) are never dropped. |
| **`analyze` publishes `A2`** | `active_analyze_attempt_id = A2`; updates `dvs.completeness_status` (`complete` or `truncated_frontier`). | Any superseded/slower `analyze` attempt fails `latestInGen.id` / `analyze_generation` fence in TX3. | Authoritative impact state now reflects `A2` (`truncated = true` disables clean clearance). |
| **Upstream fails or stops `partial`** | `active_<stage>_attempt_id` stays pinned to the prior good attempt (`P1`, `E1`, or `NULL`); downstream generations do **not** advance (except degraded optional `analyze` on partial extract tagged `allowPartialInput: true`). | Unaffected (`P1`/`E1` stays valid). | Existing good `P1`/`E1`/`A1` results remain intact and usable. Partial extraction (`E_partial`, `is_published = false`) allows a degraded `analyze` (`allowPartialInput: true`, `completeness_status = 'partial_inputs'`, `is_published = false`) that surfaces early conflict/impact warnings while blocking `"complete"` status. |

### 2.4 Verified Retry & Upstream Concurrency Scenarios `[Finalized]`

| Scenario | Execution Trace Under Stage-Generic Fencing | Verified Outcome |
| :--- | :--- | :--- |
| **A. Repeated queue redelivery (`J1`, gen `1`)** | `J1` (`jobGeneration = 1, initialAttemptId = A1`) fails (`A1 = 'unavailable'`) → redelivery #1 passes `1 === dvs.parse_generation`, allocates `A2` (`attempt_number = 2, parent_attempt_id = A1, pg_boss_job_id = J1`), fails → redelivery #2 carries unchanged `jobGeneration = 1`, allocates `A3` (`attempt_number = 3, parent_attempt_id = A2, pg_boss_job_id = J1`), succeeds and publishes. | Three+ successive redeliveries within a generation work without false stale rejection. |
| **B. Manual re-parse supersedes old work** | `J1` (gen `1`) running → operator triggers manual re-parse → `dvs.parse_generation` increments `1 → 2`, `J2` enqueued with `"parse:" + verId + ":gen:2"`. Redelivered `J1` fails `1 !== 2` at TX1; `J2` passes `2 === 2` and publishes. | Newer manual generation invalidates all older deliveries without queue-key blockage. |
| **C. Old worker finishes late** | `A1` (gen `1`) finishes HTTP after `parse_generation = 2` (gen `2` running or completed). TX3 locks `dvs FOR UPDATE`, detects `1 !== 2`, marks `A1` `superseded_before_publish`, and exits. | Slow old worker cannot publish or mutate `active_parse_attempt_id`. |
| **D. Worker crashes before claiming** | `A1` remains `'queued'`. Redelivery locks `dvs FOR UPDATE`, matches `latest.id === payload.initialAttemptId && latest.execution_status === 'queued'`, claims `A1` in-place. | Pre-claim crash stays idempotent with no duplicate attempt rows. |
| **E. Concurrent redeliveries (same gen)** | `dvs FOR UPDATE` serializes concurrent TX1 claims: completed → `already_completed`; active lease → `active_execution_in_flight`; expired lease → second marks `A1` `'error'` (`LEASE_EXPIRED_SUPERSEDED`), allocates `A2`, and blocks late `A1` at TX3 (`execution_status !== 'running'`, `id !== latestInGen.id`). | Conflicting active allocations and stale overwrites are impossible. |
| **5A. Parse `P2` publishes mid-`extract` (gen `1` on `P1`)** | Extraction worker ran Gemini against `P1` (`parseAttemptId = P1, jobGeneration = 1`). Before its TX3 commits, parse gen `2` publishes `P2`, setting `active_parse_attempt_id = P2`, `extract_generation = 2`, `analyze_generation = 2`. Old extract enters TX3, locks `dvs FOR UPDATE`, fails BOTH `jobGeneration (1 !== 2)` and `parseAttemptId (P1 !== P2)`, marks attempt `superseded_before_publish`, and aborts without writing `P1`-based claims. | Old extraction worker cannot publish against superseded parse `P1`. |
| **5B. Extract `E2` publishes mid-`analyze` (gen `1` on `E1`)** | Impact worker computed analysis from `E1` (`extractAttemptId = E1, jobGeneration = 1`). Before TX3 commits, extract gen `2` publishes `E2`, setting `active_extract_attempt_id = E2` and `analyze_generation = 2`. Old impact enters TX3, fails `jobGeneration (1 !== 2)` and `extractAttemptId (E1 !== E2)`, marks attempt `superseded_before_publish`, and aborts. | Old impact worker cannot publish against superseded extraction `E1`. |
| **5C. Parse gen `2` queued while gen `1` retries** | Canonical keys `"parse:" + verId + ":gen:1"` and `":gen:2"` both coexist in `pg-boss`; Express incremented `dvs.parse_generation = 2` on enqueue. When gen `1` redelivers, TX1 sees `1 !== 2` and drops it as `superseded_generation`; gen `2` executes and publishes (`2 === 2`). | Manual re-parse starts cleanly while gen `1` retries are neutralized by DB fencing. |
| **5D. New upstream gen `2` fails before publish** | `P1` is active (`active_parse_attempt_id = P1`). Manual re-parse (`parse_generation = 2`) creates `P2_bad`, which fails (`unavailable` / `partial`). `active_parse_attempt_id` **remains `P1`** (`parse_status = 'error'|'partial'`). Downstream extract/analyze reading `P1` (`E1` / `A1`) continues valid because `P1` remained `active_parse_attempt_id` and `extract_generation` was not bumped by an unpublished failure! *(Note: to ensure extract gen `1` on `P1` isn't blocked if `reparse` was manually started and abandoned failed, operator can either keep downstream pinned to `P1` until `P2` actually publishes, or explicitly retry parse gen `2`.)* | Prior good published `P1`/`E1` stays live and usable when new attempts fail. |
| **5E. Degraded `analyze` on `partial` extraction** | Extract `E1` (`extract_generation = 1, upstream_attempt_id = P1`) parses 9/10 sections (`execution_status = 'partial'`, `is_published = false`), persisting validated claims as `proposed` with `extract_attempt_id = E1`. Subsequent degraded `analyze.impact` runs with `allowPartialInput: true, extractAttemptId: E1` after verifying `E1.job_generation === dvs.extract_generation` and `E1.upstream_attempt_id === dvs.active_parse_attempt_id`. TX3 writes flagged warnings (`completeness_status = 'partial_inputs'`, `is_published = false`, `analyze_status = 'partial'`, `active_analyze_attempt_id` unchanged) so users see early risks with a mandatory `"Partial Extraction Input — Not Complete Coverage"` warning until full `extract` succeeds. | Early conflict/impact signals surface without ever representing partial analysis as complete or authoritative. |

### 2.5 Stage Publication & Completeness Matrix (`partial` & `unavailable`) `[Finalized]`

| Stage | Outcome | Publishes `active_*_attempt_id`? | Downstream Stage Consumes It? | Authority, Anchor Safety & UI/MCP Warnings |
| :--- | :--- | :--- | :--- | :--- |
| `ingest.parse` | `completed` | **Yes (`is_published = true`)** | **Yes** (`ingest.extract`) | Full structural coverage; safe for revision diffing & anchor revalidation. |
| `ingest.parse` | `partial` | **No (`is_published = false`, quarantined)** | **Blocked by default** | Auto-publishing partial pages would trick `v1 → v2` diffing into falsely marking unparsed pages' valid anchors as `lost`. Staged rows stay previewable; requires retry/re-parse or explicit human `"Accept Partial Parse"` (`completeness_status = 'partial_inputs'`). |
| `ingest.parse` | `unavailable` / `error` | **No** (prior `active_parse_attempt_id` preserved) | **Blocked** | Triggers `pg-boss` retries then surfaces failed parse banner. |
| `ingest.extract` | `completed` | **Yes (`is_published = true`)** | **Yes** (`analyze.impact`) | Full rule extraction; normal baseline. |
| `ingest.extract` | `partial` | **No full publish (`is_published = false`, `extract_status = 'partial'`)** | Allowed **strictly tagged** `completeness_status = 'partial_inputs'` | Succeeded sections' validated claims persist as `proposed`; UI/MCP blocks `"no-contradiction"` clearance and warns `"Extraction Incomplete — failed sections remain unexamined"`. |
| `ingest.extract` | `unavailable` / `error` | **No** | **Blocked** | Retries 3x via `pg-boss`; prior `active_extract_attempt_id` preserved. |
| `analyze.impact` | `completed` (`truncated = false`) | **Yes (`is_published = true`)** | Terminal (`completeness_status = 'complete'`) | Authoritative impact & contradiction coverage across confirmed graph. |
| `analyze.impact` | `completed` (`truncated = true`) | **Yes, explicitly flagged (`truncated = true`, `truncated_frontier`)** | Terminal (`incomplete`) | Findings are valid, but automated clean sign-off is disabled; UI/MCP shows `"Graph Fan-Out Capped — downstream impacts beyond top 50/2,000 cap not guaranteed complete"`. |
| `analyze.impact` | `partial` / `unavailable` / `error` | **No full publish (`is_published = false`)** | Terminal (`partial_inputs` if partial results exist) | Cannot establish clean compliance posture; UI surfaces warning + retry trigger. |

> **Important Concurrency Rule:** External HTTP calls (Docling sidecar, Gemini LLM, Gemini Embeddings) **always execute outside PostgreSQL transactions**. Workers follow Lockstep's 3-phase pattern: short read-tx → external HTTP → short write-tx (with RLS `org_id`).

---

## 3. Docling Python Sidecar Internal HTTP Contract

Because `docling` (`2.156.0`) is a Python library/CLI rather than an HTTP server (`docling-technical-analysis.md#L112`), Tessivra runs a minimal internal **FastAPI + Uvicorn** wrapper holding a single initialized `DocumentConverter` cache in memory (with `--limit-max-requests 200` worker recycling to guard against thread/memory leaks on timed-out PDFs).

### 3.1 Endpoint: `POST /internal/parse`
- **Auth:** `Authorization: Bearer <DOCLING_INTERNAL_TOKEN>` (constant-time comparison).
- **Request:** `multipart/form-data`
  - `file`: binary document stream
  - `options`: JSON string:
    ```json
    {
      "filename": "refund-policy-v2.pdf",
      "mimeType": "application/pdf",
      "maxFileSizeBytes": 52428800,
      "maxNumPages": 500,
      "documentTimeoutSeconds": 120.0,
      "enableHeadingHierarchy": true,
      "replaceBrokenTextLayer": true,
      "tableMode": "accurate",
      "ocrMode": "default"
    }
    ```
    *(`ocrMode` maps directly to Docling `OcrMode`: `"default" | "full_page" | "layout_regions" | "pdf_aware_layout_regions"` — verified in `docling-technical-analysis.md`.)*
- **Sidecar Configuration Enforced on Server (`[Finalized]`):**
  - `enable_remote_services = False`
  - `allow_external_plugins = False`
  - `artifacts_path = os.environ["DOCLING_ARTIFACTS_PATH"]` (models pre-downloaded in Docker build)
  - `heading_hierarchy_options.enabled = True` (overrides Docling's `False` default so policy section trees are preserved)
  - `ocr_options.replace_broken_text_layer = True` (overrides `False` default)
  - `DocumentLimits(max_file_size=..., max_num_pages=...)` (overrides Docling's `sys.maxsize` default)
- **FastAPI Wrapper Field Mapping & Response (`200 OK`, Zod-validated by Node.js):** `[Proposed]`
  Docling's Python `ConversionResult` object exposes metadata on nested attributes rather than the flat HTTP schema below; the FastAPI wrapper performs explicit extraction:
  - `status` ← `conv_res.status.value` (`"success" | "partial_success" | "failure" | "skipped"`)
  - `documentHash` ← `conv_res.input.document_hash`
  - `pageCount` ← `conv_res.input.page_count`
  - `confidence` ← serialized `conv_res.confidence` (`ConfidenceReport`: `mean_score`, `low_score`, `ocr_score`, `table_score`, `mean_grade`, `low_grade`) `[Verify at Implementation]`
  - `doclingDocument` ← `conv_res.document.export_to_dict()`
  - `markdown` ← `conv_res.document.export_to_markdown()`
  - `timingsMs` ← `{ k: float(v.total_elapsed_time * 1000) }` summed from `conv_res.timings` (`ProfilingItem` map) `[Verify at Implementation]`

  ```typescript
  const DoclingParseResponseSchema = z.object({
    status: z.enum(["success", "partial_success", "failure", "skipped"]),
    execution: z.enum(["completed", "partial", "error"]),
    documentHash: z.string(),
    pageCount: z.number().int().nonnegative(),
    confidence: z.object({
      meanScore: z.number().nullable(),
      lowScore: z.number().nullable(),
      ocrScore: z.number().nullable(),
      tableScore: z.number().nullable(),
      meanGrade: z.string(),
      lowGrade: z.string(),
    }),
    errors: z.array(z.object({
      componentType: z.string(),
      moduleName: z.string(),
      message: z.string(),
      category: z.string(),
      pageNo: z.number().int().nullable(),
    })),
    doclingDocument: z.record(z.unknown()), // DoclingDocument JSON (export_to_dict)
    markdown: z.string(),
    timingsMs: z.record(z.number()),
  });
  ```

---

## 4. Technical Uncertainties Resolved (Ingestion & Storage)

1. **Claim Granularity & Section-Level Version Matching (`[Proposed]`):**
   - **Decision:** Normalize documents into logical **sections** (each heading + its owned paragraphs, lists, and tables) and extract **atomic policy claims** (one verifiable rule/requirement/definition per `claim` row, typically 1–3 sentences or 1 table row rule).
   - **Section matching across revisions:** When `v2` is uploaded, `change-detection` aligns `v2` sections (`active_parse_attempt_id`) to `v1` sections using: (a) exact normalized `sectionPath` + `contentHash` match (unchanged → skip re-extraction, carry forward `claim_evidence` by appending a `valid` revalidation event to `evidence_anchor_events`), (b) `sectionPath` or heading-title match with changed `contentHash` (modified → re-extract and diff claims), and (c) unmatched sections (added/removed → extract new claims or append `reverify`/`lost` events to `evidence_anchor_events`).
2. **Evidence Anchor Stability After Document Edits (`[Finalized]`):**
   - **Decision:** Anchors (`claim_evidence`) bind immutably to a specific `document_version_id` and `section_id`. A new document version creates new `document_sections` and new `claim_evidence` links rather than mutating old anchors in place. Unchanged sections record carry-forward verification via `evidence_anchor_events`; modified/deleted sections append `reverify` or `lost` events so historical audit trails stay exact.
3. **Document Storage Strategy for Initial Deployment:**
   - **Decision:** Use a **local-disk BlobStore adapter** backed by a dedicated Docker volume (`/var/lib/tessivra/blobs/{orgId}/{sha256}`) behind a clean `BlobStore` interface (`put`, `getStream`, `exists`, `delete`), ready to swap to S3/MinIO/R2 without touching domain services. Raw files are *never* stored as `bytea` in PostgreSQL to keep DB backups fast and lean.
   - **Legacy `.doc` / `.rtf` Policy:** Exclude LibreOffice (`soffice`) from the MVP Docling container to minimize image size and avoid LibreOffice DDE/OLE attack surface; accept `.pdf`, `.docx`, `.md`, `.html`, `.txt`, and images (`png`/`jpg`/`tiff`) at MVP.
