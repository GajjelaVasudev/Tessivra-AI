# Onyx Connector & Ingestion Architecture — Source-Code Deep Dive

> **Repository:** `https://github.com/onyx-dot-app/onyx`
> **Inspected Commit:** `133e9590d49917abf0353d5419e333e93dccf0fd` (`2026-12-07 18:07:08 +0000`, `"ci(audit): always scan the backend browser inventory (#19024)"`)
> **Inspection Date:** 2026-12-08
> **License:** MIT Expat outside `ee/` directories (`LICENSE`); Onyx Enterprise License inside `backend/ee`, `web/src/app/ee`, `web/src/ee`.

---

## 1. Repository & Ingestion Execution Topology

Onyx separates connector definitions from asynchronous execution across PostgreSQL (source of truth for connector configs, encrypted credentials, checkpoints, attempts, and event inbox), Redis (coordination, rate-limit budgets, heartbeats, cancellation stop signals), and Celery multi-process workers (`docfetching` -> `docprocessing` -> index).

| Component | Verified Source File | Responsibility |
| :--- | :--- | :--- |
| **Connector Contracts** | `backend/onyx/connectors/interfaces.py` | Abstract base protocols (`BaseConnector`, `CheckpointedConnector`, `SlimConnector`, `OAuthConnector`, `CredentialsConnector`, `Resolver`, `SourceApiLimiter`, `RunScopedCache`) |
| **Canonical Data Models** | `backend/onyx/connectors/models.py` | `Document`, `SlimDocument`, `SlimDocumentStub`, `ListingPayload`, `ResolveTarget`, `HierarchyNode`, `TextSection`/`TabularSection`/`ImageSection` |
| **Connector Runner** | `backend/onyx/connectors/connector_runner.py` | Generator wrapper (`CheckpointOutputWrapper`), batching (`ConnectorRunner`), uniform invocation of `Load` / `Poll` / `Checkpointed` connectors |
| **Event Normalization & Inbox** | `backend/onyx/connectors/event_models.py`, `backend/onyx/db/connector_event_inbox.py`, `backend/onyx/connectors/event_inbox/connector.py` | Webhook payload normalization (`ParsedEvent`), deduplicated PostgreSQL inbox (`connector_event_inbox`), per-pair advisory lock claiming, and stale-event coalescing (`superseded_by_newer_events`) |
| **DB Schema** | `backend/onyx/db/models.py` | `Connector`, `Credential` (`EncryptedJson`), `ConnectorCredentialPair`, `ConnectorEventInbox`, `IndexAttempt`, `IndexAttemptError`, `CredentialCapabilityReportRow` |
| **Worker Task & Watchdogs** | `backend/onyx/background/celery/tasks/docfetching/tasks.py` | Watchdog-fenced execution (`docfetching_task`), `_verify_indexing_attempt` fence checks, memory observer, heartbeat thread |
| **Access Models** | `backend/onyx/access/models.py` | Immutable strict `ExternalAccess` (`external_user_emails`, `external_user_group_ids`, `is_public`), fail-closed `ExternalAccess.empty()` |

---

## 2. Connector Abstractions & Protocol Design

### 2.1 Capability Composition (`backend/onyx/connectors/interfaces.py`)
Rather than a single monolithic interface, Onyx decomposes connector capabilities via Python ABC mix-ins:
1. **`BaseConnector[CT]` (`interfaces.py#L114-L207`):** Credential loading (`load_credentials`), validation (`validate_connector_settings`), optional raw-file persistence (`set_raw_file_callback`), URL normalization (`normalize_url` returning `candidate_document_ids` for resolution), and worker-injected budgets (`set_source_api_limiter`, `set_run_scoped_cache_factory`).
2. **`LoadConnector` & `PollConnector` (`#L210-L223`):** Legacy full-state vs `(start, end)` time-window polling.
3. **`CheckpointedConnector[CT]` & `CheckpointedConnectorWithPermSync[CT]` (`#L364-L411`):** Python generator protocol yielding `Document | HierarchyNode | ConnectorFailure` items and returning an updated typed `ConnectorCheckpoint` (`CT`) via generator `StopIteration` return value (`CheckpointOutputWrapper` in `connector_runner.py#L53-L98`). This guarantees every batch yields a deterministic checkpoint boundary even before full completion.
4. **Split Listing & Resolution (`SlimConnector`, `CheckpointedSlimConnector`, `Resolver` in `#L226-L505`):**
   - **Why it matters:** Full content downloads and conversion dominate API quota and worker memory. `retrieve_slim_docs_from_checkpoint` yields lightweight `SlimDocumentStub` objects (`id`, `doc_updated_at`, `mime_type`, `size_bytes`, `external_access`, and connector-specific `ListingPayload` hints such as `retriever_email`).
   - Pruning (deletion detection), staleness comparison, and permission sync inspect stubs cheaply **before** calling `Resolver.resolve_targets()` (`resolve_targets` / `reindex`) to fetch and convert changed bytes.
5. **Dynamic Credential Locking (`CredentialsConnector`, `CredentialsProviderInterface` `#L293-L350`):** Context-managed `__enter__`/`__exit__` locking around mutable OAuth tokens so parallel workers refreshing an expired token do not overwrite each other or trigger refresh-token revocation.

---

## 3. Google Drive Connector Deep Dive

**Verified files:** `backend/onyx/connectors/google_drive/connector.py` (3,440 lines), `models.py`, `parallel_listing.py`, `file_retrieval.py`, `doc_conversion.py`, `drive_access.py`, `quota.py`, `source_operations.py`.

### 3.1 How Onyx Lists & Synchronizes Drive (Important Architectural Reality)
Unlike typical Google Drive `changes.watch` / `changes.list` designs, **Onyx's Google Drive connector uses parallel, time-windowed shard polling rather than Drive push webhooks or `changes.list`:**
- **`ParallelDriveLister` (`parallel_listing.py#L1-L90`) & `DriveListingState` (`models.py#L135-L350`):** Splits an indexing interval `[window_t0, window_t1)` (in Unix milliseconds) across four partition kinds (`SHARED_DRIVE`, `MY_DRIVE`, `SHARED_WITH_USER`, `FOLDER_SUBTREE`).
- When a shard's first page reveals high file density (`nextPageToken` + density heuristic), the connector **drops that page and bisects the shard's `[t0, t1)` `modifiedTime` range** into non-overlapping sub-shards executed concurrently by an adaptive thread pool (`AdaptiveTaskPool` with `PUSHBACK_OBSERVER`).
- **Bounds against checkpoint bloat (`connector.py#L175-L188`):** `MAX_DEDUP_DRIVE_FILE_IDS = 800_000` and `MAX_LISTED_FOLDER_NAMES = 400_000` bound `DriveListingState` JSON size inside Postgres checkpoints.
- **Why Onyx chose this & Trade-offs for Tessivra:** Onyx optimizes for enterprise domains ingesting hundreds of thousands of historical files under a Google Workspace **Service Account with Domain-Wide Delegation** (impersonating per-user and per-shared-drive organizers to bypass Drive's single-admin visibility gaps, using `UnlistedParent` reader hints in `models.py#L229-L337`).
  - *Strength:* Eliminates serial listing bottlenecks on huge initial backfills and recovers cleanly from per-user `403`/`refresh` failures by falling back to `SHARED_WITH_USER` or hinted readers (`_read_files_for_reindex`, `connector.py#L1908-L1975`).
  - *Limitation for Tessivra:* Time-window `files.list` polling **cannot directly detect file deletions or permanent permission revocations** without running a separate workspace-wide `SlimConnector` diff scan (`retrieve_all_slim_docs`), which is expensive on Drive quotas. For Tessivra's OAuth-first initial integration, Google's native `changes.getStartPageToken` + `changes.list` + `changes.watch` is dramatically simpler, cheaper on quota, and provides native `removed: true` deletion tombstones.

### 3.2 Quota Accounting, Non-Degrading Rate Limits & Permission Fail-Closure
1. **Explicit Quota Unit Budgeting (`google_drive/quota.py#L8-L20`):** Separates `DriveQuotaApi.DRIVE` (`DRIVE_LIST_UNITS = 100`, `DRIVE_READ_UNITS = 5`, `DRIVE_CONTENT_UNITS = 200`) from `DriveQuotaApi.DOCS` (`DOCS_READ_UNITS = 1`), passed into a shared worker `SourceApiLimiter`.
2. **Never Index Degraded Content on Rate Limit (`tests/unit/onyx/connectors/google_drive/test_drive_docs_rate_limit.py#L1-L105`):** When Google Docs structured extraction exhausts retries on `429` or `403 userRateLimitExceeded`, the connector raises `GoogleDriveHttpError` and yields a `ConnectorFailure` so the document is retried on the next run—rather than silently indexing truncated/plain-text fallback content!
3. **Fail-Closed Permission Sync (`connector.py#L1710-L1748` & `access/models.py#L56-L69`):** If a shared drive file's `permissions.list` cannot read complete member ACLs (e.g., partial failure), Onyx refuses to emit a partial ACL (`return None` or `ExternalAccess.empty()` with `is_public = False`), preventing unauthorized users from seeing restricted files during temporary ACL glitches.

---

## 4. GitHub Connector Deep Dive

**Verified files:** `backend/onyx/connectors/github/connector.py` (1,906 lines), `models.py`, `rate_limit_utils.py`, `source_operations.py`, `utils.py`, `tests/unit/onyx/connectors/github/test_github_checkpointing.py`.

1. **Staged Checkpointing (`GithubConnectorCheckpoint`, `#L620-L656`):** Enumerates configured repositories (`cached_repo_ids`) and walks three deterministic stages per repository: `START -> PRS -> ISSUES -> FILES`, storing `curr_page`, cursor fallback (`cursor_url`, `num_retrieved`), and cached branch tree paths (`file_paths`, `file_paths_branch`). If a connector edit changes the target branch mid-run, mismatching `file_paths_branch` invalidates cached tree paths automatically.
2. **Strict Path & Host Security (`#L158-L220`, `#L711-L720`):**
   - Validates Enterprise Server URLs eagerly in `load_credentials()` (`resolve_github_base_url`) to mitigate SSRF before any API call.
   - `is_safe_repo_path()` rejects `.`, `..`, `\`, and ASCII control chars across **both raw and percent-decoded paths** so crafted `%2e%2e` paths cannot traverse into another repository.
3. **File Filtering (`#L85-L155`):** `is_indexable_path()` explicitly ignores source code and structured dumps, indexing only documentation extensions (`{.md, .mdx, .markdown, .rst, .txt}`), standard repo governance files (`README`, `LICENSE`, `CODEOWNERS`, `SECURITY`, `CONTRIBUTING`), paths outside `.git`/`node_modules`/`dist`/`build`, and blobs `<= 1_000_000` bytes.
4. **PR Metadata Detail Enrichment (`_detailed_pull_request`, `#L868-L876` + `test_github_checkpointing.py#L110-L120`):** GitHub's `GET /pulls` list endpoint omits `merged`, `merged_by`, `commits`, and `changed_files`; Onyx fetches individual PR details on demand and caches user profiles up to `_MAX_CACHED_USERS = 10_000`.
5. **Bounded Rate-Limit Sleeps (`rate_limit_utils.py#L11-L24`):** Uses `bound_server_wait()` against `X-RateLimit-Reset` + 1-minute safety buffer rather than unbounded `time.sleep`, avoiding stuck worker locks.
6. **Limitation for Tessivra:** Onyx's GitHub connector models PRs, issues, and markdown files as flat searchable documents overwriting previous state by URL (`https://github.com/org/repo/pull/1`). It does **not** trigger real-time PR-review decision workflows or track policy/code change blast radius.

---

## 5. Slack Connector & Event Inbox (Recent Architectural Shift)

**Verified files:** `backend/onyx/connectors/slack/connector.py`, `backend/onyx/connectors/event_models.py`, `backend/onyx/db/connector_event_inbox.py`, `backend/onyx/connectors/event_inbox/connector.py`.

Onyx recently introduced a shared **PostgreSQL Event Inbox** (`ConnectorEventInbox`, `db/models.py#L9439-L9515`) specifically to unify push/webhook-driven connectors without building custom job pipelines per webhook:
1. **Ingress (`record_events` in `connector_event_inbox.py#L51-L92`):** Webhook receivers validate source signatures, normalize payloads into `ParsedEvent(document_id, event_type, event_key, payload, file_id, occurred_at)`, and compute a deterministic SHA-256 `resolved_event_key()`: `delivery:<sha256([event_key, document_id])>` when the provider supplies a delivery ID (e.g., `X-GitHub-Delivery`), or `derived:<sha256(...)>` otherwise. PostgreSQL `INSERT ... ON CONFLICT (cc_pair_id, event_key) DO NOTHING` drops redeliveries atomically. **Document bodies are never placed inside JSONB `payload` (`file_id` FK points to staged blobs).**
2. **Claiming & Concurrency:** A two-key Postgres advisory lock (`_CLAIM_LOCK_NAMESPACE = 7_310_142` hashed with `cc_pair_id`) serializes claims per connection so two workers never contend on the same queue slice.
3. **Coalescing Out-of-Order / Rapid Bursts (`superseded_by_newer_events`, `#L142-L160`):** When multiple events arrive for the same `document_id` (e.g., rapid sequential edits), earlier pending events are marked superseded using `occurred_at` (or row `id` arrival order when `occurred_at` is absent).
4. **Per-Attempt Fencing (`docfetching/tasks.py#L67-L120`):** `_verify_indexing_attempt` fences execution against `IndexAttempt.status`, `connector_credential_pair_id`, and cooperative cancellation signals before touching external APIs—mirroring Tessivra's existing `jobGeneration` fencing pattern in `extraction_runs` and `parse_attempts`.

---

## 6. Adaptation Blueprint for Tessivra AI

| Onyx Pattern | Adaptation in Tessivra (TypeScript / Drizzle / `pg-boss`) | Avoid / Leave Out |
| :--- | :--- | :--- |
| **`BaseConnector` + `SlimConnector` + `Resolver`** | Define `IntegrationConnector` in TS with distinct `listMetadataChanges()` (cursor-based stubs), `fetchRevisionContent()`, and `handleWebhook()` methods. | Do **not** copy Celery/Redis heartbeats or multi-process GIL workarounds; `pg-boss` handles job leases natively in PostgreSQL. |
| **`ConnectorEventInbox` + `ParsedEvent`** | Create `integration_events` table with unique `(connection_id, idempotency_key)` + event-time/arrival coalescing before queueing extraction/impact jobs. | Do **not** pull in Python SQLAlchemy models or Onyx `ee/` modules (`Onyx Enterprise License`). |
| **`ExternalAccess.empty()` fail-closed ACLs** | Store `external_resource_mappings.access_policy` fail-closed (private/restricted by default if ACL retrieval fails partially). | Do **not** rely on Drive time-windowed shard polling for incremental Drive sync when Drive `changes.list` + `changes.watch` fits Tessivra's OAuth model cleanly. |
| **Attempt-scoped Docs rate-limit error propagation** | Propagate transient 429/quota exhaustion as retryable `pg-boss` failures rather than storing degraded partial text as an authoritative revision. | Do **not** swallow rate-limit truncation as empty/aligned revisions. |
