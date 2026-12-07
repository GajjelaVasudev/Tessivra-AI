# ADR-003: Docling Python Sidecar via Internal FastAPI Wrapper

- **Status:** Finalized
- **Date:** 2026-12-04

## Context
Docling (`2.156.0`) provides strong PDF layout, TableFormer table reconstruction, OCR (`replace_broken_text_layer`), and DOCX parsing, but it is a Python library/CLI (`docling/service_client` targets external `docling-serve`). Also, Docling disables `HeadingHierarchyOptions` and `replace_broken_text_layer` by default, and sets `DocumentLimits` to `sys.maxsize`.

## Decision
Deploy Docling as an **internal-only FastAPI + Uvicorn sidecar** keeping `DocumentConverter` models warm in memory (with pre-baked `DOCLING_ARTIFACTS_PATH`, CPU PyTorch, `onnxruntime`, and `--limit-max-requests` worker recycling), explicitly forcing `heading_hierarchy_options.enabled = True`, `ocr_options.replace_broken_text_layer = True`, `ocr_mode` matching `OcrMode` (`default | full_page | layout_regions | pdf_aware_layout_regions`), `enable_remote_services = False`, `allow_external_plugins = False`, and bounded `DocumentLimits` (`50 MiB`, `500` pages, `120s` timeout). The FastAPI wrapper extracts `conv_res.input.document_hash`, `conv_res.input.page_count`, `conv_res.confidence`, `conv_res.timings` (`ProfilingItem` sum to ms), and `conv_res.document` into a flat Zod-validated JSON response.

## Consequences
- **Positive:** Keeps Node.js backend cleanly typed while leveraging Docling's ML parsing without cold-start per document.
- **Negative:** Adds one Python container to Docker Compose.
- **Open Question:** Evaluate whether `docling-serve` upstream image can replace the thin FastAPI wrapper later without sacrificing our strict Zod response contract and option overrides.
