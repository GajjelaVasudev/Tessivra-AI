from __future__ import annotations

import os
import zipfile
from io import BytesIO

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("DOCLING_INTERNAL_TOKEN", "test_internal_docling_token_12345")

from app.config import SidecarSettings  # noqa: E402
from app.main import app, get_settings  # noqa: E402


def _make_minimal_pdf(text: str = "Refunds are allowed within 7 calendar days.") -> bytes:
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("latin-1")
    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        (
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n"
        ),
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        b"5 0 obj\n<< /Length "
        + str(len(stream)).encode("ascii")
        + b" >>\nstream\n"
        + stream
        + b"\nendstream\nendobj\n",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode("ascii"))
    for offset in offsets[1:]:
        out.extend(f"{offset:010d} 00000 n \n".encode("ascii"))
    out.extend(
        f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "ascii"
        )
    )
    return bytes(out)


def _make_minimal_docx(heading: str, body: str) -> bytes:
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "[Content_Types].xml",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/word/document.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
            "</Types>",
        )
        zf.writestr(
            "_rels/.rels",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
            'Target="word/document.xml"/>'
            "</Relationships>",
        )
        zf.writestr(
            "word/document.xml",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            "<w:body>"
            f'<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>{heading}</w:t></w:r></w:p>'
            f"<w:p><w:r><w:t>{body}</w:t></w:r></w:p>"
            "</w:body>"
            "</w:document>",
        )
    return buf.getvalue()


@pytest.fixture()
def client() -> TestClient:
    return TestClient(app)


def test_healthz_is_ok(client: TestClient) -> None:
    res = client.get("/healthz")
    assert res.status_code == 200
    assert res.json()["status"] == "ok"


def test_internal_parse_requires_valid_bearer_token(client: TestClient) -> None:
    res = client.post(
        "/internal/parse",
        files={"file": ("policy.txt", b"Refund policy content", "text/plain")},
    )
    assert res.status_code == 401

    bad = client.post(
        "/internal/parse",
        headers={"Authorization": "Bearer wrong-token"},
        files={"file": ("policy.txt", b"Refund policy content", "text/plain")},
    )
    assert bad.status_code == 401


def test_parse_txt_preserves_headings_without_fake_page_numbers(client: TestClient) -> None:
    token = get_settings().internal_token
    txt = b"# Refund Policy\n\nCustomers may request refunds within 7 days.\n\n## Exceptions\n\nDigital downloads are final.\n"
    res = client.post(
        "/internal/parse",
        headers={"Authorization": f"Bearer {token}"},
        files={"file": ("refund-policy.txt", txt, "text/plain")},
        data={"mime_type": "text/plain"},
    )
    assert res.status_code == 200
    payload = res.json()
    assert payload["doclingStatus"] == "success"
    assert payload["pageCount"] is None
    assert len(payload["sections"]) == 2
    assert payload["sections"][0]["heading"] == "Refund Policy"
    assert payload["sections"][0]["pageNo"] is None
    assert payload["sections"][0]["anchor"]["kind"] == "structured_node"
    assert payload["sections"][1]["sectionPath"] == ["Refund Policy", "Exceptions"]


def test_parse_github_markdown_frontmatter_and_headings(client: TestClient) -> None:
    token = get_settings().internal_token
    md = (
        b"---\n"
        b"source: github\n"
        b"resource_type: repository_doc\n"
        b"repository: GajjelaVasudev/Tessivra-AI\n"
        b"trust_boundary: untrusted_external_content\n"
        b"---\n\n"
        b"# Tessivra Architecture\n\n"
        b"PostgreSQL is the single source of truth.\n\n"
        b"## Ingestion Pipeline\n\n"
        b"Docling parses PDF, DOCX, and Markdown files.\n"
    )
    res = client.post(
        "/internal/parse",
        headers={"Authorization": f"Bearer {token}"},
        files={"file": ("Tessivra-AI-README.md", md, "text/markdown")},
        data={"mime_type": "text/markdown"},
    )
    assert res.status_code == 200
    payload = res.json()
    assert payload["doclingStatus"] == "success"
    assert payload["pageCount"] is None
    headings = [section["heading"] for section in payload["sections"]]
    assert "Tessivra Architecture" in headings
    assert "Ingestion Pipeline" in headings
    assert payload["sections"][-1]["anchor"]["kind"] == "structured_node"


def test_parse_oversized_file_returns_413(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    small_settings = SidecarSettings(
        internal_token=get_settings().internal_token,
        max_file_bytes=64,
        max_pages=200,
        document_timeout_seconds=30.0,
    )
    app.dependency_overrides[get_settings] = lambda: small_settings
    try:
        res = client.post(
            "/internal/parse",
            headers={"Authorization": f"Bearer {small_settings.internal_token}"},
            files={"file": ("large.txt", b"a" * 128, "text/plain")},
        )
        assert res.status_code == 413
        assert res.json()["code"] == "FILE_TOO_LARGE"
    finally:
        app.dependency_overrides.clear()


def test_parse_docx_and_pdf_with_real_docling(client: TestClient) -> None:
    token = get_settings().internal_token

    docx_bytes = _make_minimal_docx(
        "Support Refund SOP", "Verify order receipt before issuing 7-day refund."
    )
    docx_res = client.post(
        "/internal/parse",
        headers={"Authorization": f"Bearer {token}"},
        files={
            "file": (
                "support-sop.docx",
                docx_bytes,
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            )
        },
        data={"mime_type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"},
    )
    assert docx_res.status_code == 200, docx_res.text
    docx_payload = docx_res.json()
    assert docx_payload["pageCount"] is None
    assert len(docx_payload["sections"]) >= 1
    assert any("7-day refund" in s["content"] for s in docx_payload["sections"])
    assert all(s["anchor"]["kind"] == "structured_node" for s in docx_payload["sections"])

    pdf_bytes = _make_minimal_pdf("Refunds allowed within 7 days of invoice.")
    pdf_res = client.post(
        "/internal/parse",
        headers={"Authorization": f"Bearer {token}"},
        files={"file": ("refund-policy.pdf", pdf_bytes, "application/pdf")},
        data={"mime_type": "application/pdf"},
    )
    assert pdf_res.status_code == 200, pdf_res.text
    pdf_payload = pdf_res.json()
    assert pdf_payload["pageCount"] == 1
    assert pdf_payload["pageCoverage"] == {
        "totalPages": 1,
        "parsedPages": [1],
        "failedPages": [],
        "coverageRatio": 1.0,
    }
    assert len(pdf_payload["sections"]) >= 1
    assert any("Refunds allowed within 7 days" in s["content"] for s in pdf_payload["sections"])
    assert pdf_payload["sections"][0]["pageNo"] == 1
    assert pdf_payload["sections"][0]["pageEnd"] == 1
    assert pdf_payload["sections"][0]["anchor"]["kind"] == "pdf_bbox"


def _make_two_page_pdf_with_blank_second_page() -> bytes:
    stream1 = b"BT /F1 12 Tf 72 720 Td (Page one policy clause survives digital parsing.) Tj ET"
    stream2 = b""
    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>\nendobj\n",
        (
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n"
        ),
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        b"5 0 obj\n<< /Length "
        + str(len(stream1)).encode("ascii")
        + b" >>\nstream\n"
        + stream1
        + b"\nendstream\nendobj\n",
        (
            b"6 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>\nendobj\n"
        ),
        b"7 0 obj\n<< /Length "
        + str(len(stream2)).encode("ascii")
        + b" >>\nstream\n"
        + stream2
        + b"\nendstream\nendobj\n",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode("ascii"))
    for offset in offsets[1:]:
        out.extend(f"{offset:010d} 00000 n \n".encode("ascii"))
    out.extend(
        f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "ascii"
        )
    )
    return bytes(out)


def test_missing_pdf_page_reports_partial_success_and_coverage(client: TestClient) -> None:
    token = get_settings().internal_token
    pdf_bytes = _make_two_page_pdf_with_blank_second_page()
    res = client.post(
        "/internal/parse",
        headers={"Authorization": f"Bearer {token}"},
        files={"file": ("partial.pdf", pdf_bytes, "application/pdf")},
        data={"mime_type": "application/pdf"},
    )
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["doclingStatus"] == "partial_success"
    assert payload["pageCount"] == 2
    assert payload["pageCoverage"]["parsedPages"] == [1]
    assert payload["pageCoverage"]["failedPages"] == [2]
    assert payload["pageCoverage"]["coverageRatio"] == 0.5
    assert any("Missing or unparsed PDF page(s): 2" in w for w in payload["warnings"])


def test_parse_csv_and_legacy_doc_cleanly(client: TestClient) -> None:
    token = get_settings().internal_token
    csv_bytes = b"Policy,Window,Exception\nRefunds,14 calendar days,Digital goods non-refundable\n"
    csv_res = client.post(
        "/internal/parse",
        headers={"Authorization": f"Bearer {token}"},
        files={"file": ("refund-matrix.csv", csv_bytes, "text/csv")},
        data={"mime_type": "text/csv"},
    )
    assert csv_res.status_code == 200, csv_res.text
    csv_payload = csv_res.json()
    assert csv_payload["doclingStatus"] == "success"
    assert any("14 calendar days" in s["content"] for s in csv_payload["sections"])

    doc_header = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 32
    doc_body = b"Customers receive a full refund within 7 calendar days for unopened goods."
    doc_res = client.post(
        "/internal/parse",
        headers={"Authorization": f"Bearer {token}"},
        files={"file": ("legacy-policy.doc", doc_header + doc_body, "application/msword")},
        data={"mime_type": "application/msword"},
    )
    assert doc_res.status_code == 200, doc_res.text
    doc_payload = doc_res.json()
    assert doc_payload["doclingStatus"] == "success"
    assert any("7 calendar days" in s["content"] for s in doc_payload["sections"])
