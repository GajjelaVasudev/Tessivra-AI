from __future__ import annotations

import hmac
from functools import lru_cache
from typing import Annotated

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import JSONResponse

from .config import SidecarSettings
from .parser import SidecarParseException, build_document_converter, parse_document_bytes

app = FastAPI(
    title="Tessivra Internal Docling Sidecar",
    version="0.1.0",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)


@lru_cache(maxsize=1)
def get_settings() -> SidecarSettings:
    return SidecarSettings.from_env()


@lru_cache(maxsize=1)
def get_converter():
    return build_document_converter(get_settings(), do_ocr=False)


@lru_cache(maxsize=1)
def get_ocr_converter():
    return build_document_converter(get_settings(), do_ocr=True)


def verify_internal_token(
    authorization: Annotated[str | None, Header()] = None,
    settings: SidecarSettings = Depends(get_settings),
) -> None:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=401,
            detail={"code": "UNAUTHORIZED", "message": "Missing internal bearer token"},
        )
    token = authorization.removeprefix("Bearer ").strip()
    if not hmac.compare_digest(token, settings.internal_token):
        raise HTTPException(
            status_code=401,
            detail={"code": "UNAUTHORIZED", "message": "Invalid internal bearer token"},
        )


@app.get("/healthz")
def healthz() -> dict[str, str]:
    return {"status": "ok", "service": "tessivra-docling"}


@app.post("/internal/parse", dependencies=[Depends(verify_internal_token)])
async def internal_parse(
    file: UploadFile = File(...),
    mime_type: str | None = Form(default=None),
    settings: SidecarSettings = Depends(get_settings),
):
    raw_bytes = await file.read(settings.max_file_bytes + 1)
    if len(raw_bytes) > settings.max_file_bytes:
        return JSONResponse(
            status_code=413,
            content={
                "code": "FILE_TOO_LARGE",
                "message": f"Uploaded file exceeds sidecar limit ({settings.max_file_bytes} bytes)",
            },
        )

    converter = get_converter()
    ocr_converter = get_ocr_converter()
    try:
        result = parse_document_bytes(
            converter=converter,
            ocr_converter=ocr_converter,
            settings=settings,
            filename=file.filename or "document",
            declared_mime=mime_type,
            raw_bytes=raw_bytes,
        )
        return result.to_dict()
    except SidecarParseException as exc:
        return JSONResponse(
            status_code=exc.status_code,
            content={"code": exc.code, "message": exc.message},
        )
