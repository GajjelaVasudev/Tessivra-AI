import crypto from "node:crypto";
import type { DocumentRepository } from "../db/document-repository.js";
import type { IngestExternalResourceResult } from "../jobs/integration-worker.js";
import { AppError } from "../middleware/error-handler.js";
import type { DocumentService } from "../services/document-service.js";
import type { NormalizedExternalResource } from "./types.js";

/**
 * Shared ingestion bridge connecting normalized integration resources into Tessivra's existing
 * `DocumentService` -> `Docling` -> `Extraction` -> `Knowledge` pipeline without duplicating logic.
 */
export function createIntegrationResourceIngestor(deps: {
  documentService: DocumentService;
  documentRepository: DocumentRepository;
}): (input: {
  organizationId: string;
  connectionId: string;
  resource: NormalizedExternalResource;
  existingDocumentId: string | null;
}) => Promise<IngestExternalResourceResult> {
  return async ({ organizationId, resource, existingDocumentId }) => {
    if (!resource.contentBytes) {
      return { documentId: existingDocumentId, logicalDocumentId: null, skippedUnchanged: true };
    }

    const contentHash = crypto.createHash("sha256").update(resource.contentBytes).digest("hex");
    const existingByHash = await deps.documentRepository.findIdByContentHash(
      contentHash,
      organizationId,
    );
    if (existingByHash) {
      const existingDoc = await deps.documentRepository.findById(existingByHash);
      return {
        documentId: existingByHash,
        logicalDocumentId: existingDoc?.document.logicalDocumentId ?? null,
        skippedUnchanged: true,
      };
    }

    try {
      const logicalTitle =
        typeof resource.metadata.logicalTitle === "string" && resource.metadata.logicalTitle.trim()
          ? resource.metadata.logicalTitle.trim()
          : typeof resource.metadata.driveFileName === "string" &&
              resource.metadata.driveFileName.trim()
            ? resource.metadata.driveFileName.trim()
            : resource.externalResourceId || resource.title;

      const uploaded = await deps.documentService.uploadDocument({
        organizationId,
        originalFilename: resource.title,
        declaredMimeType: resource.mimeType,
        buffer: resource.contentBytes,
        ...(existingDocumentId ? { previousDocumentId: existingDocumentId } : {}),
        logicalTitle,
      });

      return {
        documentId: uploaded.id,
        logicalDocumentId: uploaded.logicalDocumentId,
        skippedUnchanged: false,
      };
    } catch (err: unknown) {
      if (err instanceof AppError && err.code === "DUPLICATE_DOCUMENT") {
        const dupId = await deps.documentRepository.findIdByContentHash(
          contentHash,
          organizationId,
        );
        const dupDoc = dupId ? await deps.documentRepository.findById(dupId) : null;
        return {
          documentId: dupId ?? existingDocumentId,
          logicalDocumentId: dupDoc?.document.logicalDocumentId ?? null,
          skippedUnchanged: true,
        };
      }
      throw err;
    }
  };
}
