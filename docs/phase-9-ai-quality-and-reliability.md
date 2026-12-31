# Phase 9 — AI Quality, Knowledge Accuracy & Reliability

**Branch:** `feature/foundation`  
**Base HEAD:** `b913fc8920ae3eb3625a1dd7e51873bbfcf0ecb9` (no commits or pushes performed)  
**Evaluator Version:** `2026-12-19.v1`  
**Dataset Version:** `2026-12-19.v1`  
**Extraction Prompt Version:** `2026-12-19.v2`

## 1. Existing Capabilities Reused

- **Validation & Evidence Grounding:** `apps/api/src/extraction/evidence-validator.ts` and `apps/api/src/extraction/claim-quality-validator.ts` (verbatim quote matching, offset verification, fragment/classification checks, duplicate fingerprinting).
- **Gemini Provider & Cost Telemetry:** `apps/api/src/ai/gemini-extractor.ts`, `apps/api/src/ai/gemini-pricing.ts`, and PostgreSQL `ai_usage_records` (`provider_reported | estimated | unavailable`, `actual_tokens | estimated_tokens | not_available`, `estimatedCostUsd`, `requestStatus`, `errorCategory`, `errorMessage`, without logging raw document content).
- **Knowledge, Change & Impact Engines:** `document-classifier.ts`, `entity-resolution.ts`, `contradiction-detector.ts`, `change-detector.ts`, `dependency-engine.ts`, `impact-analyzer.ts`.

No new databases, LLM providers, agent frameworks, or database migrations were introduced.

## 2. Targeted Hardening Implemented

1. **Prompt Injection Delimiter Hardening** (`apps/api/src/ai/gemini-extractor.ts`):
   - Exported `EXTRACTION_PROMPT_VERSION = "2026-12-19.v2"`.
   - Added `sanitizeUntrustedPromptContent()` to neutralize opening/closing `<UNTRUSTED_DOCUMENT_SECTION>` and `<UNTRUSTED_PARENT_CONTEXT>` tags inside untrusted document text and parent context before prompt interpolation.
   - Stripped `<`, `>`, and `"` from section `heading` and `path` XML attributes.
2. **Bounded Exponential Backoff with Jitter** (`apps/api/src/ai/gemini-extractor.ts`):
   - Replaced linear retry delay (`batchRetryDelayMs * (attempt + 1)`) with `computeRetryBackoffMs()` (exponential backoff capped at `10_000ms` with `0.75–1.25x` jitter).
3. **Conservative Abbreviation Normalization** (`apps/api/src/knowledge/entity-resolution.ts`):
   - Normalized `\bops\b` → `operations` and `\beng\b` → `engineering` inside `normalizeOrgEntityName()`, raising evaluation recall from `0.6667` to `1.0000` with `0` false positives.
4. **Reproducible Evaluation Framework** (`apps/api/src/eval/`):
   - `metrics.ts`: pure binary (`precision`, `recall`, `f1`, `accuracy`, `falsePositiveRate`, `falseNegativeRate`) and multiclass exact-match metrics.
   - `datasets.ts`: version-controlled synthetic/sanitized datasets (`EVAL_DATASET_VERSION = "2026-12-19.v1"`), kept separate from ordinary unit-test fixtures, including positive, negative, ambiguous, and adversarial examples.
   - `runner.ts`: deterministic evaluator executing all 8 suites against real Tessivra modules.

## 3. Executed Baseline Metrics (2026-12-19T04:05:23Z)

Executed via `npx vitest run src/__tests__/phase9-ai-quality.test.ts --project api` (**4/4 tests passed**, deterministic mode):

| Capability | Result |
| --- | --- |
| Document Classification | 5/5 correct (**exactMatchAccuracy: 1.00**) |
| Evidence Grounding | TP=1, FP=0, TN=4, FN=0 (**precision: 1.00, recall: 1.00, F1: 1.00, unsupportedClaimRate: 0.00, evidenceCoverage: 1.00**) |
| Entity Resolution | TP=3, FP=0, TN=5, FN=0 (**precision: 1.00, recall: 1.00, F1: 1.00**; improved from recall 0.6667 / F1 0.80 pre-normalization) |
| Semantic Change Detection | TP=2, FP=0, TN=1, FN=0 (**precision: 1.00, recall: 1.00, F1: 1.00**) |
| Contradiction Detection | TP=1, FP=0, TN=1, FN=0 (**precision: 1.00, recall: 1.00, F1: 1.00**) |
| Impact Classification | 3/3 correct (**exactMatchAccuracy: 1.00**) |
| Dependency Traversal | `verifiedMultiHopReached: true`, `cycleSafe: true`, `depthBoundRespected: true`, `unverifiedFlagged: true`, `temporalFilterCorrect: true` |
| Prompt Injection Sanitization | 3/3 passed (**passRate: 1.00**) |

### Genuine Evaluation Findings Surfacing Real Behavior
- On first run, `entityResolution` missed `"Billing Operations"` ↔ `"Billing Ops Team"` (F1 `0.80`). Fixed cleanly via conservative abbreviation normalization.
- On first run, `evidenceGrounding` flagged `ev-01` because the eval fixture paired permissive wording (`"may request"`) with category `"requirement"` — confirming `claim-quality-validator.ts` actively catches modal/category misclassifications (`INCORRECT_CLASSIFICATION`).

## 4. Security, Failure Handling & Cost Accounting

- **Untrusted Input Boundary:** All document sections and parent context are wrapped in sanitized XML delimiters; closing-tag breakout attempts are neutralized.
- **No Unverified Auto-Execution:** AI outputs are always Zod-validated; no AI-generated SQL or code is ever executed.
- **Tenant Isolation:** PostgreSQL RLS + `organizationId` scoping remain enforced across all knowledge, extraction, dependency, and usage paths.
- **Cost & Token Integrity:** `computeEstimatedCostUsd()` returns `null` when tokens are missing or model pricing is unconfigured — never invents usage or billed cost.

## 5. Remaining Limitations & Unverified Items

- These evaluation metrics are measured on compact, curated **deterministic** synthetic datasets (`2026-12-19.v1`), not large-scale live Gemini production runs.
- Live Gemini evaluation requires explicit credentials/budget opt-in and was not executed during this deterministic pass.
- Expand `datasets.ts` over time whenever reproducible real-world defects are discovered.
