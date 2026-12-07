from __future__ import annotations

import os
from dataclasses import dataclass

MAX_ALLOWED_FILE_BYTES = 20 * 1024 * 1024  # 20 MiB hard ceiling


@dataclass(frozen=True)
class SidecarSettings:
    internal_token: str
    max_file_bytes: int
    max_pages: int
    document_timeout_seconds: float
    parser_version: str = "docling-2.156.0"

    @classmethod
    def from_env(cls) -> SidecarSettings:
        token = os.environ.get("DOCLING_INTERNAL_TOKEN", "").strip()
        if len(token) < 16:
            raise RuntimeError(
                "DOCLING_INTERNAL_TOKEN must be configured with at least 16 characters"
            )

        raw_max_bytes = int(os.environ.get("DOCLING_MAX_FILE_BYTES", str(MAX_ALLOWED_FILE_BYTES)))
        max_file_bytes = max(1, min(raw_max_bytes, MAX_ALLOWED_FILE_BYTES))

        raw_max_pages = int(os.environ.get("DOCLING_MAX_PAGES", "200"))
        max_pages = max(1, min(raw_max_pages, 1000))

        raw_timeout = float(os.environ.get("DOCLING_DOCUMENT_TIMEOUT_SECONDS", "120"))
        document_timeout_seconds = max(1.0, min(raw_timeout, 300.0))

        return cls(
            internal_token=token,
            max_file_bytes=max_file_bytes,
            max_pages=max_pages,
            document_timeout_seconds=document_timeout_seconds,
        )
