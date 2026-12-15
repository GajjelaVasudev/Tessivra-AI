import crypto from "node:crypto";
import type { DocumentRepository } from "../db/document-repository.js";
import type { IntegrationRepository } from "../db/integration-repository.js";
import type {
  IngestExternalResourceResult,
  RecoverFailedDocumentsResult,
} from "../jobs/integration-worker.js";
import { AppError } from "../middleware/error-handler.js";
import type { DocumentService } from "../services/document-service.js";
import type { DocumentStorage } from "../storage/local-storage.js";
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

/**
 * Safely recovers existing failed documents belonging to an integration connection by verifying
 * tenant ownership and blob presence on disk, then re-queuing parsing through `DocumentService`
 * (`reparseDocument`) without creating duplicate documents, mappings, or claims.
 */
export function createIntegrationFailedDocumentRecoverer(deps: {
  integrationRepository: IntegrationRepository;
  documentRepository: DocumentRepository;
  documentService: DocumentService;
  storage: DocumentStorage;
}): (input: {
  organizationId: string;
  connectionId: string;
}) => Promise<RecoverFailedDocumentsResult> {
  return async ({ organizationId, connectionId }) => {
    const mappings = await deps.integrationRepository.listResourceMappings(
      connectionId,
      organizationId,
      500,
    );

    const uniqueDocIds = Array.from(
      new Set(
        mappings
          .filter((m) => m.syncState === "active" && typeof m.documentId === "string")
          .map((m) => m.documentId as string),
      ),
    );

    let seen = 0;
    let recovered = 0;
    let skipped = 0;
    let failed = 0;
    const warnings: string[] = [];

    for (const docId of uniqueDocIds) {
      const record = await deps.documentRepository.findById(docId);
      if (!record || record.document.organizationId !== organizationId) {
        continue;
      }

      if (record.document.status !== "failed") {
        continue;
      }

      seen += 1;

      const latestExec = record.latestAttempt?.executionStatus;
      if (latestExec === "queued" || latestExec === "processing") {
        skipped += 1;
        continue;
      }

      const hasBlob = await deps.storage.exists(record.document.storageKey);
      if (!hasBlob) {
        failed += 1;
        warnings.push(
          `Stored document file missing for ${record.document.filename} (${record.document.id})`,
        );
        continue;
      }

      try {
        await deps.documentService.reparseDocument(record.document.id, organizationId);
        recovered += 1;
      } catch (err: unknown) {
        if (err instanceof AppError && err.code === "PARSE_ALREADY_IN_PROGRESS") {
          skipped += 1;
          continue;
        }
        failed += 1;
        warnings.push(
          `Failed recovery for ${record.document.filename}: ${err instanceof Error ? err.message : "unknown"}`,
        );
      }
    }

    return { seen, recovered, skipped, failed, warnings };
  };
}
