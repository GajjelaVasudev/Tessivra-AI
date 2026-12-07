# Docling — Technical Investigation & Suitability Analysis for Tessivra AI

> **Research Scope:** Source-code reverse-engineering of `docling-project/docling` for **Tessivra AI** (Task 02). All technical claims below are grounded in inspected source files, distinguishing verified implementation behavior from docstrings/documentation notes.

- **Repository:** `https://github.com/docling-project/docling`
- **Inspected Commit:** `9fff49337485017edf8d135bfeb1541d26a1c06d` (`2026-12-03 18:38:48 +0100`, `"fix(csv): accept any separator named by the sep= hint (#5285)"`)
- **Package Version / License:** `2.156.0` (`pyproject.toml`, `packages/docling/pyproject.toml`), MIT (`LICENSE`)

---

## 1. Architecture

Docling is organized as a layered Python (`>=3.10,<4.0`) package (`docling/`), paired with workspace meta-packages (`packages/docling`, `packages/docling-client`) and an external schema/chunking foundation (`docling-core>=2.109.0,<3.0.0`).

### 1.1 Enforced Layer Boundaries (`tach.toml`)
`tach.toml` enforces six architectural layers (highest to lowest):
1. `entrypoints` — CLI (`docling/cli/main.py`, `docling/cli/tools.py`).
2. `clients` — Remote `docling-serve` client (`docling/service_client/client.py`, `_async_client.py`, `datamodel/service/*`).
3. `pipeline` — Execution orchestrators (`StandardPdfPipeline`, `NativePdfPipeline`, `SimplePipeline`, `VlmPipeline`, `AsrPipeline`, `VideoPipeline`).
4. `models` — Stage models (`ocr/`, `layout/`, `table_structure/`, `reading_order/`, `heading_hierarchy/`, `page_assemble/`, `page_preprocessing/`, `form_field/`, `script_position/`, `vlm_convert/`).
5. `core` — `docling/backend/*` and `docling/datamodel/*` (with an explicit note in `tach.toml#L13-L15` that `datamodel<->backend` and `utils<->stages` still contain cyclic dependencies).
6. `foundation` — `docling.exceptions`, `docling.chunking`, `docling.datamodel.backend_options`, `docling.utils.ocr_language`, `docling.utils.image_utils`.

### 1.2 Entrypoint & Conversion Dispatch (`docling/document_converter.py`)
- `DocumentConverter` maps each `InputFormat` to a `FormatOption` pairing a `BasePipeline` subclass with an `AbstractDocumentBackend` subclass.
- **Two main conversion archetypes:**
  - **Paginated visual/AI pipelines (`StandardPdfPipeline`, `NativePdfPipeline`, `VlmPipeline`):** Used for `PDF`, `IMAGE`, and `METS_GBS`. Pages are decoded via `PdfDocumentBackend` (`ThreadedDoclingParseDocumentBackend` by default, or `PyPdfiumDocumentBackend`), processed page-by-page, assembled, and ordered into a `DoclingDocument`.
  - **Declarative pipeline (`SimplePipeline` in `docling/pipeline/simple_pipeline.py`):** Used for `DOCX`, `DOC`, `RTF`, `PPTX`, `XLSX`, `HTML`, `MD`, `CSV`, `LATEX`, `EMAIL`, `EPUB`, `ODT/ODS/ODP`, XML, iWork, etc. The backend implements `DeclarativeDocumentBackend.convert()` and produces a `DoclingDocument` directly without running layout/OCR/table AI models.

---

## 2. Parsing Pipeline

### 2.1 Threaded Standard PDF Pipeline (`docling/pipeline/standard_pdf_pipeline.py`)
`StandardPdfPipeline` (threaded, bounded-queue producer-consumer architecture) is the default for PDFs and images:
1. **Page Production (`_produce_pages`):** Streams pages via `iter_pdf_page_backends()`, capturing `page.size` and (when enabled) the PDF outline (`backend.get_document_outline()` -> `conv_res._pdf_outline`).
2. **Stage Execution (`ThreadedPipelineStage` + `ThreadedQueue`):** Each run gets an isolated monotonic `run_id` and bounded queues (`queue_max_size = 100`) for backpressure. Reused thread pools (`_idle_model_threads`) avoid PyTorch per-thread memory leaks (`standard_pdf_pipeline.py#L625`).
   - **Preprocessing (`PagePreprocessingModel`):** Extracts native PDF text cells (unless skipped), detects `use_reading_order_separators` vector lines, and flags `_broken_text_layer` when `replace_broken_text_layer=True`.
   - **OCR (`OcrAutoModel` / configured engine):** Runs conditionally on bitmap regions, broken text layers, or full pages (`OcrMode`).
   - **Layout Analysis (`LayoutObjectDetectionModel`):** Predicts bounding-box `Cluster` objects with `DocItemLabel` labels (`SECTION_HEADER`, `TEXT`, `LIST_ITEM`, `TABLE`, `PICTURE`, `PAGE_HEADER`, `PAGE_FOOTER`, `FOOTNOTE`, etc.) using Heron (`layout_heron_default`) by default.
   - **Layout Post-processing (`LayoutPostprocessingModel`):** Assigns text cells to layout clusters, handles orphans, and computes `page.layout_score`.
   - **Table Structure (`TableStructureModel`):** Predicts row/column grids and spans for `TABLE` / `DOCUMENT_INDEX` clusters.
   - **Page Assembly (`PageAssembleModel`):** Merges page predictions into `AssembledUnit`.
3. **Document-Level Post-Assembly Stages (`_assemble_document`):**
   - **Reading Order (`ReadingOrderModel` in `docling/models/stages/reading_order/readingorder_model.py`):** Orders `AssembledUnit.elements` across pages using `ReadingOrderPredictor`, attaches `ProvenanceItem(page_no, charspan, bbox)`, normalizes text (`normalize_extracted_text`), marks headers/footers as `ContentLayer.FURNITURE`, and builds `ListGroup`/`ListItem` markers (`ListItemMarkerProcessor`).
   - **Heading Hierarchy (`HeadingHierarchyModel` in `docling/models/stages/heading_hierarchy/heading_hierarchy_model.py`):** **Disabled by default** (`HeadingHierarchyOptions.enabled = False` in `pipeline_options.py#L2196`). When enabled, assigns `SectionHeaderItem.level` using (in order): (1) PDF bookmarks/outline fuzzy match (also promoting misclassified list items), (2) legal/outline numbering (`PART I -> 1. -> 1.1 -> (a) -> (i)`), and (3) visual font size/weight/slant/case.
   - **Optional Enrichments:** `ScriptPositionModel` (superscript/subscript, default off), `CodeFormulaVlmModel` (code/formula VLM, default off), picture classification/description, chart extraction.

### 2.2 Declarative DOCX Pipeline (`docling/backend/msword_backend.py`)
- `MsWordDocumentBackend` uses `python-docx` + `lxml` (`_SAFE_XML_PARSER`) to walk OOXML paragraphs, tables, runs, hyperlinks, OMML equations (`oMath2Latex`), and DrawingML charts (`build_chart_table`).
- Reconstructs heading levels (`_add_heading`), multi-level OOXML list numbering (`numId`/`ilevel` counters via `_build_heading_marker` and `_add_formatted_list_item`), and merged table cells (`row_span`, `col_span`).
- **Legacy `.doc` and `.rtf`:** Mapped to `WordFormatOption` (`document_converter.py#L511-L513`), which invokes `convert_to_modern_format()` (`docling/backend/docx/drawingml/utils.py`) using an external **LibreOffice (`soffice`)** binary to convert to `.docx` before parsing.

---

## 3. Supported Formats

Verified from `InputFormat` (`docling/datamodel/base_models.py#L98-L138`) and `FormatToExtensions` (`#L155-L193`):
- **Office & Rich Text:** `DOCX` (`.docx/.dotx/.docm/.dotm`), `DOC` (`.doc/.dot` via LibreOffice), `RTF` (`.rtf` via LibreOffice), `PPTX`/`PPT`, `XLSX`/`XLS`, `ODT`/`ODS`/`ODP`, Apple iWork (`pages`, `key`, `numbers` via pure-Python Snappy/protobuf + XML), `BOXNOTE`.
- **PDF & Images:** `PDF` (`.pdf`), `IMAGE` (`.jpg/.jpeg/.png/.tif/.tiff/.bmp/.webp/.gif`).
- **Web, Text & Markup:** `HTML`/`MHTML`, `MD`/plain text (`.md/.markdown/.txt`), `ASCIIDOC`, `CSV`, `LATEX` (`.tex/.latex`).
- **Structured XML / Publishing / Comms:** `EPUB`, `EMAIL` (`.eml/.msg`), `CALENDAR` (`.ics`), `XML_JATS`, `XML_USPTO`, `XML_XBRL`, `METS_GBS`, `XML_DOCLANG`, `DCLX`, `JSON_DOCLING`, `EBCDIC`, `AFP`.
- **Media:** `AUDIO` (`wav/mp3/m4a/aac/ogg/flac`), `VIDEO` (`mp4/avi/mov/mkv/webm`), `VTT`.

**Format Detection (`_DocumentConversionInput._guess_format` in `docling/datamodel/document.py#L989-L1070`):**
Uses `filetype.guess_mime` over the first `_CONTENT_SNIFF_BYTES = 8192` bytes plus extension fallback, ZIP internal manifest inspection (`_detect_office_mime_from_zip`), and OLE2 resolution.

---

## 4. Document Structure & Evidence Preservation

### 4.1 Unified Intermediate Representation (`DoclingDocument`)
All backends emit `docling_core.types.doc.DoclingDocument`, exporting to (`OutputFormat` in `base_models.py#L140-L153` and `ExportDocumentResponse` in `service/responses.py#L70-L78`):
- **JSON** (`export_to_dict()` / lossless `DoclingDocument` tree with `texts`, `tables`, `pictures`, `groups`, `pages`, `furniture`, and `$ref` parent/child hierarchy)
- **Markdown**, **HTML** (`HTMLDocSerializer`, including `HTML_SPLIT_PAGE`), **Plain Text**, **YAML**, **LaTeX**, **DocTags**, **DocLang/DCLX**, and **Chunks**.

### 4.2 Critical Evidence Gap Between PDF and DOCX
Inspected source reveals an important behavioral asymmetry for Tessivra's evidence verification:
- **PDF / Images (`ReadingOrderModel`):** Every `TextItem`, `SectionHeaderItem`, `ListItem`, and `TableItem` receives `ProvenanceItem(page_no=..., charspan=(0, len(text)), bbox=BoundingBox(...))` (`readingorder_model.py#L128-L164`). Both `page_no` (1-indexed) and bottom-left bounding box coordinates are preserved, along with `ContentLayer.BODY` vs `ContentLayer.FURNITURE` (headers/footers).
- **DOCX / Declarative Formats (`MsWordDocumentBackend`):** Searching across all 5,525 lines of `msword_backend.py` confirms **0 occurrences of `ProvenanceItem` or `prov=`**. Declarative formats preserve exact structural hierarchy (heading levels, nested lists, table cells, parent refs) and exact text, **but have no page numbers or bounding boxes** (OOXML is reflowable).
- **Text Normalization:** `ReadingOrderModel` applies `normalize_extracted_text()` and hyphenation/unicode handling, and `ThreadedDoclingParsePageBackend` replaces unmappable PDF `\x00` glyphs with `\ufffd` (`docling_parse_backend.py#L178-L179`). Thus, extracted text is clean for NLP/LLM use, while exact byte-offset mapping back to raw PDF streams is not guaranteed—evidence verification must anchor against `DoclingDocument` item refs + normalized text + `page_no`/`bbox` (PDF) or `section_path` (DOCX).

### 4.3 Chunking (`docling/chunking/__init__.py` & `datamodel/service/chunking.py`)
Docling delegates chunking to `docling-core`:
- `HierarchicalChunker`: Splits along the `DoclingDocument` tree, preserving heading ancestry (`DocMeta`) and provenance.
- `HybridChunker`: Token-aware (`sentence-transformers/all-MiniLM-L6-v2` default tokenizer, configurable `max_tokens`, `merge_peers=True`, `use_markdown_tables` vs triplets).
- **Important for Tessivra:** Because `HeadingHierarchyOptions.enabled` is `False` by default on PDFs, `HierarchicalChunker`/`HybridChunker` on PDFs will treat all headings as sibling level-1 sections unless `heading_hierarchy_options.enabled = True` is explicitly configured!

---

## 5. Tables & Optical Character Recognition (OCR)

### 5.1 Table Extraction (`TableStructureModel`)
- Uses **TableFormer** (`docling-project/docling-models` rev `v2.3.0`, modes `ACCURATE` [default] and `FAST`, rendered at `scale=2.0` / 144 DPI; optional `TableStructureV2Options` and `GraniteVisionTableStructureOptions`).
- Aligns predicted row/column cells and spans (`TableCell` with `row_span`, `col_span`, `column_header`, `row_header`) against native PDF word cells + surviving OCR cells (`_words_and_ocr_cells`, `table_structure_model.py#L57-L82`).
- **Safety fallback:** `degenerate_structure_reason()` catches runaway OTSL predictions and degrades gracefully by keeping the table's text as a single cell (`table_structure_model.py#L365-L381`) rather than crashing.
- **Limitation:** Multi-page tables spanning page breaks are detected per-page as separate `TableItem`s on each page; cross-page table stitching is not handled automatically in `TableStructureModel`.

### 5.2 OCR Architecture (`docling/models/base_ocr_model.py`, `auto_ocr_model.py`)
- **Supported Engines:** `OcrAutoOptions` (default, probes `ocrmac` [macOS] → `nemotron` [Linux CUDA] → `rapidocr` [`onnxruntime`] → `easyocr` → `rapidocr` [`torch`]), plus explicit `TesseractOcrOptions` (`tesserocr`), `TesseractCliOcrOptions`, and remote `KserveV2OcrOptions`.
- **Execution Modes (`OcrMode` in `pipeline_options.py#L109-L125`, `#L229-L290`):**
  - `OcrMode.DEFAULT` (runs on bitmap/image regions exceeding `bitmap_area_threshold` / default layout coverage).
  - `OcrMode.FULL_PAGE` (formerly `force_full_page_ocr=True`, renders entire page at `scale=3.0` / 216 DPI).
  - `replace_broken_text_layer=True` (default `False`!): Checks each PDF page's embedded text layer (e.g., corrupted font encodings/toUnicode maps) and falls back to full-page OCR *only* on broken pages. **Enabling this is strongly recommended for enterprise policy PDFs.**
- **Gotcha in `pyproject.toml` (`standard` bundle):** `standard` includes `feat-ocr-rapidocr` (`rapidocr`), **not** `feat-ocr-rapidocr-onnx` (`onnxruntime` is only in `all` or `rapidocr` extra on `docling`, or `models-onnxruntime`). For CPU containers running RapidOCR, explicitly install `rapidocr` + `onnxruntime` (or `docling[rapidocr]`).

---

## 6. API & Integration Options

### 6.1 Native Python SDK vs. Remote Service Client
- **`docling` itself is a library and CLI (`docling`, `docling-tools`), NOT an HTTP server.**
  - `docling/service_client/` (`DoclingServiceClient`, `AsyncDoclingServiceClient`) is a client SDK for the separate `docling-serve` project (`docling/service_client/client.py#L4`).
  - Therefore, to expose Docling to Tessivra's Node.js/Express backend as a Python sidecar, we either:
    1. Wrap `DocumentConverter` in a thin **FastAPI + Uvicorn** internal sidecar service (ideal for keeping models warm in memory and integrating cleanly with Node.js/pg-boss), **or**
    2. Deploy `docling-serve` directly as the sidecar and talk to it over HTTP from Node.js.
- **Node.js Integration Shape:** `ConversionResult` serializes deterministically via `doc.export_to_dict()` (Pydantic v2 JSON) and `ConversionAssets.confidence` / `errors` (`ErrorItem` with `FailureCategory` + `page_no`), which validates cleanly in Node.js with **Zod**.

---

## 7. Performance & Deployment

- **Package Footprint (`pyproject.toml#L48-L343`):**
  - `docling-slim` base is ~50 MB (8 packages), but `standard` pulls in `torch`, `torchvision`, `docling-ibm-models`, `docling-parse`, `pypdfium2`, `scipy`, `numpy`, `pillow`, `rapidocr`, etc. (multi-GB image if GPU CUDA torch is pulled).
  - `Dockerfile` shows the recommended production pattern: `python:3.11-slim-bookworm`, CPU-only PyTorch (`--extra-index-url https://download.pytorch.org/whl/cpu`), `libgl1` + `libglib2.0-0`, pre-baked weights via `docling-tools models download` + `DOCLING_ARTIFACTS_PATH`, and `OMP_NUM_THREADS=4`.
- **Runtime Characteristics:**
  - `StandardPdfPipeline` caches heavyweight models per `DocumentConverter` / pipeline-options hash (`_PIPELINE_CACHE_LOCK` in `document_converter.py#L138`)—essential to keep alive in a long-running worker/sidecar rather than spawning a fresh Python CLI process per file.
  - `BatchConcurrencySettings` (`settings.py#L44-L53`) notes `doc_batch_concurrency > 1` is experimental under the Python GIL; page-level pipeline parallelism (`ocr_batch_size=4`, `layout_batch_size=4`, `table_batch_size=4`) is the primary concurrency mechanism.
  - **Timeout & Backpressure:** `document_timeout` (`pipeline_options.py#L1521`) aborts stalled conversions and returns `ConversionStatus.PARTIAL_SUCCESS` with `FailureCategory.TIMEOUT` errors (note `standard_pdf_pipeline.py#L908-L912`: stuck native/model worker threads are abandoned after `stage_shutdown_timeout_seconds=15.0`, which can leak resources on pathological files—process-level isolation/recycling in a worker helps).
  - **Non-OCR / Text-PDF Fast Path:** `NativePdfPipeline` (`ProcessingPipeline.NATIVE`) skips ML models entirely and uses `docling-parse` directly, though without TableFormer or layout ML classification.

---

## 8. Security Considerations

Verified security controls in Docling's codebase:
1. **Remote & Plugin Defaults (`pipeline_options.py#L1543-L1562`):** `enable_remote_services = False` and `allow_external_plugins = False` by default.
2. **SSRF & Redirect Protection (`docling/backend/utils/image_resource_loader.py`):** `resolve_public_addresses()` and `validate_url_safety()` block private, loopback, link-local, reserved, multicast, unspecified, IPv4-mapped IPv6, 6to4, and NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`) addresses before connecting.
3. **ZIP Bomb / Archive Limits (`docling/backend/utils/archive_limits.py`, `settings.py#L28-L41`):** `check_archive_limits()` and streaming `read_member()` enforce `max_file_bytes` (256 MiB), `max_total_bytes` (1 GiB), and `max_member_count` (10,000) before decompressing DOCX/EPUB/ZIP containers.
4. **XXE Prevention (`msword_backend.py#L118-L128`):** Uses `lxml.etree.XMLParser(resolve_entities=False, load_dtd=False, no_network=True, dtd_validation=False)` (`defusedxml` also used for iWork/models/USPTO).
5. **LibreOffice Sandboxing (`docling/backend/docx/drawingml/utils.py#L52-L120`):** Throwaway profile with `MacroSecurityLevel=3`, `DisableMacrosExecution=true`, `BlockUntrustedRefererLinks=true`, `Update/Link=0`, and a 60s timeout (`LIBREOFFICE_TIMEOUT_S`). **Caveat explicitly documented in source (`#L95-L97`):** DDE and OLE-object resolution registry keys are *not* set because no single cross-version LibreOffice key covers them.
6. **File Size & Page Caps (`DocumentLimits` in `settings.py#L33-L41`):** Defaults to `sys.maxsize`! **Tessivra MUST explicitly pass `max_file_size` and `max_num_pages` to `DocumentConverter.convert()`.**

---

## 9. Limitations

1. **No Page Numbers / Bounding Boxes on DOCX/HTML/MD:** Declarative formats omit `ProvenanceItem` (`page_no`, `bbox`), requiring structural anchors (`section_path`, item indices, verbatim text) rather than page coordinates.
2. **Heading Hierarchy Disabled by Default on PDFs:** `HeadingHierarchyOptions.enabled` defaults to `False`, flattening all PDF headings to `level=1` unless explicitly enabled.
3. **Multi-Page Tables Not Auto-Stitched:** Tables split across PDF page boundaries remain separate `TableItem` nodes per page.
4. **Legacy `.doc` / `.rtf` Requires LibreOffice:** Without `soffice` in the container, `.doc` and `.rtf` conversions fail (and enabling `soffice` expands attack surface/image size).
5. **Memory & Thread Leaks on Timeout:** Timed-out PDF/model threads abandoned after `stage_shutdown_timeout_seconds` continue until their C++/PyTorch call finishes (`standard_pdf_pipeline.py#L908-L912`).
6. **No Native Semantic Policy/Rule Extraction or Diffing:** Docling produces structural layout and text/tables, *not* policy-rule extraction, document version diffing, or contradiction detection.
7. **RapidOCR Read-Only FS Note:** `PdfPipelineOptions` docstring (`pipeline_options.py#L2403`) notes RapidOCR has known issues on read-only filesystems unless cache/artifact paths are writable.

---

## 10. License & Dependency Review

- **Core License:** MIT (`LICENSE`, `pyproject.toml#L9`).
- **Core Runtime Dependencies (`pyproject.toml`):**
  - Base: `pydantic`, `docling-core`, `pydantic-settings`, `filetype`, `requests`, `certifi`, `pluggy`, `tqdm`, `langcodes`.
  - Standard PDF/Office bundle: `pypdfium2`, `docling-parse`, `docling-ibm-models`, `torch`, `torchvision`, `accelerate`, `huggingface_hub`, `python-docx`, `python-pptx`, `openpyxl`, `beautifulsoup4`, `marko`, `rapidocr` (+ `onnxruntime` recommended), `numpy`, `pillow`, `rtree`, `scipy`, `defusedxml`, `lxml`.
- **Operational Caution:** Model weights (e.g., `docling-project/docling-models`, `docling-project/docling-layout-heron`) are downloaded from HuggingFace at runtime unless pre-fetched into `DOCLING_ARTIFACTS_PATH` during container build; optional system binaries like `libreoffice` (`soffice`) or `tesseract` must be reviewed and pinned in the container image if enabled.

---

## 11. Recommendation for Tessivra AI

### Verdict: **Suitable and Recommended as Tessivra's Primary Document Parsing Engine**

Docling cleanly covers Tessivra's hardest ingestion requirements—multi-format office/PDF parsing, layout-aware reading order, TableFormer table reconstruction, broken-text-layer + scanned PDF OCR, heading hierarchy inference, and structured JSON output—with strong security hardening and an MIT license.

### Responsibility Split (Finalized Stack)

| Capability | Handled Natively by Docling | Implemented by Tessivra (Node.js + Gemini + Postgres/pgvector + pg-boss) |
| :--- | :--- | :--- |
| **PDF & Scanned OCR Ingestion** | `StandardPdfPipeline` (`docling-parse` + `Heron` layout + `TableFormer` + `RapidOCR` + `replace_broken_text_layer=True`) | Job orchestration (`pg-boss`), file upload validation, size/page limits (`DocumentLimits`), status tracking |
| **DOCX / HTML / MD Parsing** | `MsWordDocumentBackend`, `HTMLDocumentBackend`, `MarkdownDocumentBackend` -> unified `DoclingDocument` | Legacy `.doc`/`.rtf` policy decision (install hardened `soffice` in sidecar or reject/pre-convert) |
| **Headings, Lists, Tables & Reading Order** | `ReadingOrderModel`, `HeadingHierarchyModel` (**must set `enabled=True`**), `TableStructureModel` (`TableData` + spans) | Multi-page table stitching heuristic (if needed) and semantic table summarization via Gemini |
| **Evidence & Location Preservation** | `ProvenanceItem` (`page_no`, `bbox`, `charspan`) on PDF; structural tree/heading path on DOCX; verbatim cell/text strings | Canonical `EvidenceAnchor` model normalizing PDF (`page_no` + `bbox` + `section_path` + `quote`) and DOCX (`section_path` + `item_ref` + `quote`) |
| **Policy Section & Rule Extraction** | Section/heading/list/table tree + `HierarchicalChunker` / `HybridChunker` | **Gemini API** structured extraction (Zod-validated) turning parsed sections/tables into atomic policy rules with verbatim quote verification |
| **Document Version Comparison** | `document_hash` (file-level) | Section-level & rule-level structural/semantic diffing in TypeScript + Postgres/Drizzle across document revisions |
| **Contradiction & Impact Intelligence** | *(Out of scope)* | **pgvector** candidate retrieval + entity/scope graph + **Gemini API** evidence-grounded contradiction analysis |

### Recommended Python Sidecar Architecture (Node.js + pg-boss + Python Sidecar)
1. **Run Docling as an internal HTTP microservice (FastAPI + Uvicorn, or `docling-serve`)** rather than spawning CLI subprocesses per document:
   - Keeps PyTorch / Heron / TableFormer / RapidOCR weights warm in memory across jobs.
   - Pre-bake models at Docker build time (`docling-tools models download`, `DOCLING_ARTIFACTS_PATH`, CPU `torch`, `onnxruntime`, `DOCLING_OMP_NUM_THREADS=4`).
   - Run **not** as public internet-facing API: only accessible from the Node.js `pg-boss` worker over private network/localhost.
2. **Async Job Flow via `pg-boss`:**
   - Node.js/Express receives document upload → stores raw object + creates `documents` / `document_versions` row in PostgreSQL (Drizzle) → enqueues `ingest.parse` job in `pg-boss`.
   - `pg-boss` worker calls the Docling sidecar with strict `DocumentLimits` (`max_file_size`, `max_num_pages`), `document_timeout` (e.g., `120.0`s), `heading_hierarchy_options.enabled=True`, `ocr_options.replace_broken_text_layer=True`, and `enable_remote_services=False`.
   - Sidecar returns `{ status, errors, confidence, document (DoclingDocument JSON), markdown }` → Node.js validates payload with **Zod** → stores normalized sections/tables/anchors in PostgreSQL → enqueues downstream **Gemini API** rule extraction & **pgvector** embedding/contradiction jobs in `pg-boss`.
3. **Resilience Guardrails:**
   - Configure worker container memory limits + max-requests recycling (`--limit-max-requests` or periodic worker restart) to mitigate potential thread leaks if `document_timeout` triggers on pathological PDFs.
   - Treat `ConversionStatus.PARTIAL_SUCCESS` and `ConfidenceScores` (`low_grade`, `ocr_score`, `table_score`) as first-class quality signals surfaced to users rather than silent passes.
