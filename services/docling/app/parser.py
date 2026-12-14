from __future__ import annotations

from dataclasses import dataclass, field
from io import BytesIO, StringIO
from pathlib import Path
from typing import Any
import csv
import hashlib
import re

from docling.datamodel.base_models import ConversionStatus, DocumentStream, InputFormat
from docling.datamodel.pipeline_options import PdfPipelineOptions
from docling.document_converter import DocumentConverter, PdfFormatOption

from .config import SidecarSettings

# Split continuous single-heading runs across page boundaries once accumulated text reaches
# this threshold so multi-page chapters/rules keep granular page-level provenance.
PAGE_SPLIT_CHAR_THRESHOLD = 1200

ALLOWED_MIME_TO_EXT: dict[str, str] = {
    "application/pdf": ".pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/msword": ".doc",
    "text/plain": ".txt",
    "text/csv": ".csv",
    "text/markdown": ".md",
}

ALLOWED_EXT_TO_MIME: dict[str, str] = {v: k for k, v in ALLOWED_MIME_TO_EXT.items()}


class SidecarParseException(Exception):
    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


@dataclass
class ParsedSection:
    ordinal: int
    heading: str
    heading_level: int
    section_path: list[str]
    content: str
    page_no: int | None
    anchor: dict[str, Any]
    page_end: int | None = None

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "ordinal": self.ordinal,
            "heading": self.heading,
            "headingLevel": self.heading_level,
            "sectionPath": self.section_path,
            "content": self.content,
            "pageNo": self.page_no,
            "anchor": self.anchor,
        }
        if self.page_end is not None:
            payload["pageEnd"] = self.page_end
        return payload


@dataclass
class ParseResultPayload:
    parser_version: str
    docling_status: str
    page_count: int | None
    warnings: list[str]
    sections: list[ParsedSection]
    page_coverage: dict[str, Any] | None = field(default=None)

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "parserVersion": self.parser_version,
            "doclingStatus": self.docling_status,
            "pageCount": self.page_count,
            "warnings": self.warnings,
            "sections": [section.to_dict() for section in self.sections],
        }
        if self.page_coverage is not None:
            payload["pageCoverage"] = self.page_coverage
        return payload


def build_document_converter(
    settings: SidecarSettings, *, do_ocr: bool = False
) -> DocumentConverter:
    pdf_options = PdfPipelineOptions()
    # Digital-first PDF pipeline avoids spurious OCR downloads/failures on vector & multilingual pages.
    pdf_options.do_ocr = do_ocr
    pdf_options.generate_page_images = False
    pdf_options.enable_remote_services = False
    pdf_options.allow_external_plugins = False
    pdf_options.document_timeout = settings.document_timeout_seconds

    heading_opts = getattr(pdf_options, "heading_hierarchy_options", None)
    if heading_opts is not None and hasattr(heading_opts, "enabled"):
        heading_opts.enabled = True

    ocr_opts = getattr(pdf_options, "ocr_options", None)
    if ocr_opts is not None and hasattr(ocr_opts, "replace_broken_text_layer"):
        ocr_opts.replace_broken_text_layer = False

    return DocumentConverter(
        allowed_formats=[InputFormat.PDF, InputFormat.DOCX, InputFormat.MD, InputFormat.CSV],
        format_options={
            InputFormat.PDF: PdfFormatOption(pipeline_options=pdf_options),
        },
    )


def resolve_effective_mime(filename: str, declared_mime: str | None) -> str:
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXT_TO_MIME:
        raise SidecarParseException(
            400,
            "UNSUPPORTED_FORMAT",
            f"Unsupported file extension '{ext or '<none>'}'; only PDF, DOCX, DOC, TXT, CSV, and MD are allowed",
        )
    expected_mime = ALLOWED_EXT_TO_MIME[ext]
    if declared_mime and declared_mime.strip() and declared_mime.strip() != expected_mime:
        raise SidecarParseException(
            400,
            "MIME_MISMATCH",
            f"Declared MIME type '{declared_mime}' does not match extension '{ext}'",
        )
    return expected_mime


def _parse_txt_content(raw_bytes: bytes, settings: SidecarSettings) -> ParseResultPayload:
    if b"\x00" in raw_bytes:
        raise SidecarParseException(400, "INVALID_DOCUMENT", "TXT document contains binary NUL bytes")
    try:
        text = raw_bytes.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise SidecarParseException(400, "INVALID_DOCUMENT", "TXT document is not valid UTF-8") from exc

    normalized_text = text.replace("\r\n", "\n").strip()
    if not normalized_text:
        raise SidecarParseException(422, "EMPTY_DOCUMENT", "Document contains no readable text")

    sections: list[ParsedSection] = []
    heading_stack: list[str] = ["Document Body"]
    current_heading = "Document Body"
    current_level = 1
    paragraphs: list[str] = []

    def flush_section() -> None:
        nonlocal paragraphs
        body = "\n\n".join(part for part in paragraphs if part).strip()
        if body:
            ordinal = len(sections)
            path = list(heading_stack)
            sections.append(
                ParsedSection(
                    ordinal=ordinal,
                    heading=current_heading,
                    heading_level=current_level,
                    section_path=path,
                    content=body,
                    page_no=None,
                    anchor={
                        "kind": "structured_node",
                        "sectionPath": path,
                        "itemType": "text_section",
                        "doclingItemRef": f"#/txt/sections/{ordinal}",
                    },
                )
            )
        paragraphs = []

    for block in normalized_text.split("\n\n"):
        lines = [line.rstrip() for line in block.split("\n")]
        first = lines[0].strip()
        rest = "\n".join(lines[1:]).strip()
        if first.startswith("#"):
            marks = len(first) - len(first.lstrip("#"))
            title = first[marks:].strip()
            if 1 <= marks <= 6 and title:
                flush_section()
                heading_stack = heading_stack[: marks - 1]
                heading_stack.append(title)
                current_heading = title
                current_level = marks
                if rest:
                    paragraphs.append(rest)
                continue
        paragraphs.append("\n".join(lines).strip())

    flush_section()
    if not sections:
        raise SidecarParseException(422, "EMPTY_DOCUMENT", "Document contains no readable text")

    return ParseResultPayload(
        parser_version=settings.parser_version,
        docling_status="success",
        page_count=None,
        warnings=[],
        sections=sections,
    )


def _extract_anchor(item: Any, section_path: list[str]) -> tuple[int | None, dict[str, Any]]:
    prov_list = getattr(item, "prov", None) or []
    item_ref = getattr(item, "self_ref", None)
    if prov_list:
        first_prov = prov_list[0]
        page_no = int(getattr(first_prov, "page_no", 1))
        raw_bbox = getattr(first_prov, "bbox", None)
        bbox_dict: dict[str, Any] | None = None
        if raw_bbox is not None:
            coord_origin = getattr(raw_bbox, "coord_origin", "BOTTOMLEFT")
            coord_str = str(getattr(coord_origin, "value", coord_origin))
            bbox_dict = {
                "l": float(raw_bbox.l),
                "t": float(raw_bbox.t),
                "r": float(raw_bbox.r),
                "b": float(raw_bbox.b),
                "coordOrigin": coord_str,
            }
        raw_span = getattr(first_prov, "charspan", None)
        charspan = (
            [int(raw_span[0]), int(raw_span[1])]
            if isinstance(raw_span, (tuple, list)) and len(raw_span) == 2
            else None
        )
        return page_no, {
            "kind": "pdf_bbox",
            "pageNo": page_no,
            "bbox": bbox_dict,
            "charspan": charspan,
            "doclingItemRef": str(item_ref) if item_ref else None,
            "sectionPath": list(section_path),
        }

    label = getattr(item, "label", "node")
    item_type = str(getattr(label, "value", label))
    return None, {
        "kind": "structured_node",
        "sectionPath": list(section_path),
        "itemType": item_type,
        "doclingItemRef": str(item_ref) if item_ref else None,
    }


def _extract_sections_from_doc(
    doc: Any,
    *,
    effective_mime: str,
    forced_page_no: int | None = None,
) -> tuple[list[ParsedSection], set[int]]:
    sections: list[ParsedSection] = []
    parsed_pages: set[int] = set()
    heading_stack: list[str] = ["Document Body"]
    current_heading = "Document Body"
    current_level = 1
    buffer_texts: list[str] = []
    buffer_chars = 0
    first_page_no: int | None = None
    last_page_no: int | None = None
    first_anchor: dict[str, Any] | None = None
    pending_header_page: int | None = None
    pending_header_anchor: dict[str, Any] | None = None

    def flush_current() -> None:
        nonlocal buffer_texts, buffer_chars, first_page_no, last_page_no, first_anchor
        nonlocal pending_header_page, pending_header_anchor
        joined = "\n\n".join(t for t in buffer_texts if t).strip()
        if joined and first_anchor is not None:
            resolved_page_no = first_page_no if first_page_no is not None else forced_page_no
            resolved_page_end = (
                last_page_no
                if last_page_no is not None
                else (resolved_page_no if resolved_page_no is not None else None)
            )
            sections.append(
                ParsedSection(
                    ordinal=len(sections),
                    heading=current_heading,
                    heading_level=current_level,
                    section_path=list(heading_stack),
                    content=joined,
                    page_no=resolved_page_no,
                    page_end=resolved_page_end,
                    anchor=first_anchor,
                )
            )
        elif (
            not joined
            and pending_header_anchor is not None
            and pending_header_page is not None
            and pending_header_page not in parsed_pages
            and current_heading != "Document Body"
        ):
            if effective_mime == "application/pdf":
                parsed_pages.add(pending_header_page)
            sections.append(
                ParsedSection(
                    ordinal=len(sections),
                    heading=current_heading,
                    heading_level=current_level,
                    section_path=list(heading_stack),
                    content=current_heading,
                    page_no=pending_header_page,
                    page_end=pending_header_page,
                    anchor=pending_header_anchor,
                )
            )
        buffer_texts = []
        buffer_chars = 0
        first_page_no = None
        last_page_no = None
        first_anchor = None
        pending_header_page = None
        pending_header_anchor = None

    for item, _level in doc.iterate_items():
        # Skip headers/footers marked as furniture when content_layer is exposed
        content_layer = getattr(item, "content_layer", None)
        layer_val = str(getattr(content_layer, "value", content_layer or "")).lower()
        if layer_val == "furniture":
            continue

        label = getattr(item, "label", None)
        label_val = str(getattr(label, "value", label or "")).lower()

        if label_val in {"section_header", "title"}:
            header_text = str(getattr(item, "text", "")).strip()
            if not header_text:
                continue
            flush_current()
            raw_hdr_level = getattr(item, "level", 1)
            hdr_level = max(1, min(6, int(raw_hdr_level) if isinstance(raw_hdr_level, int) else 1))
            if heading_stack == ["Document Body"]:
                heading_stack = [header_text]
            else:
                heading_stack = heading_stack[: max(0, hdr_level - 1)]
                heading_stack.append(header_text)
            current_heading = header_text
            current_level = hdr_level
            hdr_page, hdr_anchor = _extract_anchor(item, heading_stack)
            pending_header_page = hdr_page if hdr_page is not None else forced_page_no
            pending_header_anchor = hdr_anchor
            continue

        item_text = ""
        if label_val == "table" and hasattr(item, "export_to_markdown"):
            item_text = str(item.export_to_markdown(doc=doc)).strip()
        elif hasattr(item, "text"):
            item_text = str(getattr(item, "text", "")).strip()

        if not item_text:
            continue

        item_page, item_anchor = _extract_anchor(item, heading_stack)
        if item_page is None and forced_page_no is not None:
            item_page = forced_page_no

        if (
            buffer_texts
            and item_page is not None
            and last_page_no is not None
            and item_page > last_page_no
            and buffer_chars >= PAGE_SPLIT_CHAR_THRESHOLD
        ):
            flush_current()

        if item_page is not None and effective_mime == "application/pdf":
            parsed_pages.add(item_page)

        if first_anchor is None:
            first_page_no = item_page
            first_anchor = item_anchor
        last_page_no = item_page if item_page is not None else last_page_no
        buffer_texts.append(item_text)
        buffer_chars += len(item_text)

    flush_current()
    return sections, parsed_pages


def _parse_csv_content(raw_bytes: bytes, settings: SidecarSettings) -> ParseResultPayload:
    if b"\x00" in raw_bytes:
        raise SidecarParseException(400, "INVALID_DOCUMENT", "CSV document contains binary NUL bytes")
    try:
        text = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise SidecarParseException(400, "INVALID_DOCUMENT", "CSV document is not valid UTF-8") from exc

    rows = [row for row in csv.reader(StringIO(text)) if any(cell.strip() for cell in row)]
    if not rows:
        raise SidecarParseException(422, "EMPTY_DOCUMENT", "CSV document contains no readable rows")

    sections: list[ParsedSection] = []
    headers = [cell.strip() or f"Column {idx + 1}" for idx, cell in enumerate(rows[0])]
    data_rows = rows[1:] if len(rows) > 1 else rows
    chunk_size = 50
    for chunk_idx in range(0, max(1, len(data_rows)), chunk_size):
        chunk = data_rows[chunk_idx : chunk_idx + chunk_size]
        lines = [
            " | ".join(headers),
            " | ".join("---" for _ in headers),
        ]
        for row in chunk:
            padded = [row[i].strip() if i < len(row) else "" for i in range(len(headers))]
            lines.append(" | ".join(padded))
        ordinal = len(sections)
        heading = "Tabular Data" if ordinal == 0 else f"Tabular Data (Part {ordinal + 1})"
        sections.append(
            ParsedSection(
                ordinal=ordinal,
                heading=heading,
                heading_level=1,
                section_path=[heading],
                content="\n".join(lines),
                page_no=None,
                anchor={
                    "kind": "structured_node",
                    "sectionPath": [heading],
                    "itemType": "csv_table",
                    "doclingItemRef": f"#/csv/sections/{ordinal}",
                },
            )
        )

    return ParseResultPayload(
        parser_version=settings.parser_version,
        docling_status="success",
        page_count=None,
        warnings=[],
        sections=sections,
    )


def _parse_doc_content(raw_bytes: bytes, settings: SidecarSettings) -> ParseResultPayload:
    if len(raw_bytes) < 8 or raw_bytes[:8] != b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        raise SidecarParseException(400, "INVALID_DOCUMENT", "Legacy DOC does not have OLE2 signature")

    # Extract readable text runs without invoking LibreOffice/OLE macros
    ascii_runs = re.findall(rb"[A-Za-z0-9][A-Za-z0-9 ,.;:!?()'\"/\-%$]{14,}", raw_bytes)
    utf16_raw = raw_bytes[8:].decode("utf-16le", errors="ignore")
    utf16_runs = re.findall(r"[A-Za-z0-9][A-Za-z0-9 ,.;:!?()'\"/\-%$\n]{14,}", utf16_raw)

    cleaned_chunks: list[str] = []
    seen: set[str] = set()
    for candidate in [*[b.decode("ascii", errors="ignore") for b in ascii_runs], *utf16_runs]:
        normalized = " ".join(candidate.split()).strip()
        if (
            len(normalized) >= 16
            and "Root Entry" not in normalized
            and "WordDocument" not in normalized
            and "Microsoft" not in normalized
            and normalized not in seen
        ):
            seen.add(normalized)
            cleaned_chunks.append(normalized)

    if not cleaned_chunks:
        raise SidecarParseException(
            422,
            "DOC_PARSE_UNSUPPORTED",
            "Legacy binary DOC contains no extractable text or requires conversion to DOCX/PDF",
        )

    content = "\n\n".join(cleaned_chunks)
    return ParseResultPayload(
        parser_version=settings.parser_version,
        docling_status="success",
        page_count=None,
        warnings=[
            "Legacy .doc extracted via sandboxed text extraction without macro/LibreOffice execution"
        ],
        sections=[
            ParsedSection(
                ordinal=0,
                heading="Document Body",
                heading_level=1,
                section_path=["Document Body"],
                content=content,
                page_no=None,
                anchor={
                    "kind": "structured_node",
                    "sectionPath": ["Document Body"],
                    "itemType": "doc_text_fallback",
                    "doclingItemRef": "#/doc/sections/0",
                },
            )
        ],
    )


def parse_document_bytes(
    *,
    converter: DocumentConverter,
    settings: SidecarSettings,
    filename: str,
    declared_mime: str | None,
    raw_bytes: bytes,
    ocr_converter: DocumentConverter | None = None,
) -> ParseResultPayload:
    if len(raw_bytes) == 0:
        raise SidecarParseException(400, "INVALID_DOCUMENT", "Uploaded document is empty")

    if len(raw_bytes) > settings.max_file_bytes:
        raise SidecarParseException(
            413,
            "FILE_TOO_LARGE",
            f"Document exceeds sidecar max_file_bytes limit ({settings.max_file_bytes})",
        )

    effective_mime = resolve_effective_mime(filename, declared_mime)

    if effective_mime in ("text/plain", "text/markdown"):
        return _parse_txt_content(raw_bytes, settings)

    if effective_mime == "text/csv":
        return _parse_csv_content(raw_bytes, settings)

    if effective_mime == "application/msword":
        return _parse_doc_content(raw_bytes, settings)

    # Normalize safe synthetic filename matching detected extension (ignore arbitrary user paths)
    ext = ALLOWED_MIME_TO_EXT[effective_mime]
    safe_stem = hashlib.sha256(filename.encode("utf-8", errors="ignore")).hexdigest()[:16]
    stream_name = f"doc-{safe_stem}{ext}"

    conv_res = converter.convert(
        DocumentStream(name=stream_name, stream=BytesIO(raw_bytes)),
        max_num_pages=settings.max_pages,
        max_file_size=settings.max_file_bytes,
        raises_on_error=False,
    )

    if conv_res.status == ConversionStatus.SKIPPED:
        raise SidecarParseException(
            422,
            "PAGE_LIMIT_EXCEEDED",
            f"Document exceeds sidecar limits (max_pages={settings.max_pages}, max_bytes={settings.max_file_bytes})",
        )

    if conv_res.status == ConversionStatus.FAILURE:
        err_msgs = [
            getattr(err, "error_message", str(err))
            for err in (getattr(conv_res, "errors", None) or [])
        ]
        detail = "; ".join(msg for msg in err_msgs if msg) or "Docling failed to convert document"
        raise SidecarParseException(422, "DOCLING_PARSE_FAILED", detail)

    doc = conv_res.document
    sections, parsed_pages = _extract_sections_from_doc(doc, effective_mime=effective_mime)

    raw_page_count = getattr(conv_res.input, "page_count", None)
    page_count = (
        int(raw_page_count)
        if effective_mime == "application/pdf" and isinstance(raw_page_count, int) and raw_page_count > 0
        else None
    )

    warnings: list[str] = [
        getattr(err, "error_message", str(err))
        for err in (getattr(conv_res, "errors", None) or [])
        if getattr(err, "error_message", None)
    ]

    # Targeted OCR fallback only for PDF pages missing from the digital parse
    if effective_mime == "application/pdf" and page_count is not None and ocr_converter is not None:
        missing_pages = [p for p in range(1, page_count + 1) if p not in parsed_pages]
        for page_no in missing_pages:
            try:
                ocr_res = ocr_converter.convert(
                    DocumentStream(name=stream_name, stream=BytesIO(raw_bytes)),
                    page_range=(page_no, page_no),
                    max_num_pages=settings.max_pages,
                    max_file_size=settings.max_file_bytes,
                    raises_on_error=False,
                )
                if ocr_res.status in (ConversionStatus.SUCCESS, ConversionStatus.PARTIAL_SUCCESS):
                    ocr_sections, ocr_pages = _extract_sections_from_doc(
                        ocr_res.document,
                        effective_mime=effective_mime,
                        forced_page_no=page_no,
                    )
                    if not ocr_sections:
                        md_page = ocr_res.document.export_to_markdown().strip()
                        if md_page:
                            ocr_sections = [
                                ParsedSection(
                                    ordinal=len(sections),
                                    heading=f"Page {page_no}",
                                    heading_level=1,
                                    section_path=[f"Page {page_no}"],
                                    content=md_page,
                                    page_no=page_no,
                                    page_end=page_no,
                                    anchor={
                                        "kind": "pdf_bbox",
                                        "pageNo": page_no,
                                        "bbox": None,
                                        "charspan": None,
                                        "doclingItemRef": None,
                                        "sectionPath": [f"Page {page_no}"],
                                    },
                                )
                            ]
                            ocr_pages = {page_no}
                    if ocr_sections:
                        sections.extend(ocr_sections)
                        parsed_pages.update(ocr_pages or {page_no})
                for err in getattr(ocr_res, "errors", None) or []:
                    msg = getattr(err, "error_message", None)
                    if msg and msg not in warnings:
                        warnings.append(f"OCR page {page_no}: {msg}")
            except Exception as exc:
                warnings.append(f"OCR fallback failed on page {page_no}: {exc}")

    # Fallback: if Docling extracted markdown overall but no iterated sections matched
    if not sections:
        md_fallback = doc.export_to_markdown().strip()
        if not md_fallback:
            raise SidecarParseException(
                422,
                "EMPTY_DOCUMENT",
                "Docling extracted no readable text sections from this document",
            )
        page_fallback = 1 if effective_mime == "application/pdf" else None
        if page_fallback is not None:
            parsed_pages.add(1)
        anchor_fallback: dict[str, Any] = (
            {
                "kind": "pdf_bbox",
                "pageNo": 1,
                "bbox": None,
                "charspan": None,
                "doclingItemRef": None,
                "sectionPath": ["Document Body"],
            }
            if effective_mime == "application/pdf"
            else {
                "kind": "structured_node",
                "sectionPath": ["Document Body"],
                "itemType": "markdown_fallback",
                "doclingItemRef": None,
            }
        )
        sections.append(
            ParsedSection(
                ordinal=0,
                heading="Document Body",
                heading_level=1,
                section_path=["Document Body"],
                content=md_fallback,
                page_no=page_fallback,
                page_end=page_fallback,
                anchor=anchor_fallback,
            )
        )

    # Preserve natural reading order across any OCR-recovered middle pages
    if effective_mime == "application/pdf" and len(sections) > 1:
        sections.sort(key=lambda s: (s.page_no if s.page_no is not None else 10**9, s.ordinal))
    for idx, section in enumerate(sections):
        section.ordinal = idx

    failed_pages: list[int] = (
        [p for p in range(1, page_count + 1) if p not in parsed_pages]
        if effective_mime == "application/pdf" and page_count is not None
        else []
    )

    page_coverage: dict[str, Any] | None = (
        {
            "totalPages": page_count,
            "parsedPages": sorted(parsed_pages),
            "failedPages": failed_pages,
            "coverageRatio": round(len(parsed_pages) / page_count, 4) if page_count > 0 else 1.0,
        }
        if effective_mime == "application/pdf" and page_count is not None
        else None
    )

    if failed_pages:
        missing_warning = (
            f"Missing or unparsed PDF page(s): {', '.join(str(p) for p in failed_pages)}"
        )
        if missing_warning not in warnings:
            warnings.append(missing_warning)

    status_str = (
        "partial_success"
        if conv_res.status == ConversionStatus.PARTIAL_SUCCESS or len(failed_pages) > 0
        else "success"
    )

    return ParseResultPayload(
        parser_version=settings.parser_version,
        docling_status=status_str,
        page_count=page_count,
        warnings=warnings,
        sections=sections,
        page_coverage=page_coverage,
    )
