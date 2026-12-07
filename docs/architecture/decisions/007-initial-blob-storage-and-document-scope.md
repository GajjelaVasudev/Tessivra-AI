# ADR-007: Initial Blob Storage Strategy & Supported MVP Document Scope

- **Status:** Finalized
- **Date:** 2026-12-04

## Context
Storing raw uploaded PDFs/DOCX inside PostgreSQL `bytea` bloats database size and backups, whereas requiring external S3/R2 adds setup friction for initial solo-developer Docker Compose deployment. Legacy `.doc`/`.rtf` files in Docling require LibreOffice (`soffice`), which adds significant container bloat and DDE/OLE security caveats.

## Decision
1. Implement a `BlobStore` interface (`put`, `getStream`, `exists`, `delete`) starting with a **local Docker volume adapter** (`/var/lib/tessivra/blobs/{orgId}/{sha256}`), swappable to S3-compatible object storage via env config without schema changes.
2. Restrict MVP supported formats to `pdf`, `docx`, `md`, `html`, `txt`, and common images (`png`, `jpg`, `tiff`), deferring LibreOffice-backed `.doc`/`.rtf` support until explicitly required.

## Consequences
- **Positive:** Zero external cloud dependencies for local/MVP deployment, lean PostgreSQL backups, and smaller/safer Docling container image.
- **Negative:** Single-node volume limits horizontal API/worker scaling across separate hosts until switched to the S3/MinIO adapter.
- **Open Question:** Confirm production target storage provider (AWS S3, Cloudflare R2, or self-hosted MinIO) before multi-node deployment.
