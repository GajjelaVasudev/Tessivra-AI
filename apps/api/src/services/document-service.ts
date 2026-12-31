import crypto from "node:crypto";
import type {
  DocumentDetailRecord,
  DocumentRepository,
  DocumentWithLatestAttempt,
} from "../db/document-repository.js";
import type {
  DocumentRow,
  DocumentSectionRow,
  DocumentStatus,
  EvidenceAnchor,
  PageCoverageReport,
  ParseAttemptRow,
} from "../db/schema.js";
import type { ParseQueue } from "../jobs/parse-queue.js";
import { AppError } from "../middleware/error-handler.js";
import type { DocumentStorage } from "../storage/local-storage.js";
import { validateUploadedFile } from "../validation/file-validation.js";

export interface ParseAttemptDto {
  id: string;
  jobGeneration: number;
  attemptNumber: number;
  executionStatus: string;
  parserVersion: string | null;
  doclingStatus: string | null;
  pageCount: number | null;
  parsedPagesCount: number | null;
  failedPagesCount: number | null;
  pageCoverage: PageCoverageReport | null;
  sectionCount: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  isPublished: boolean;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface DocumentSectionDto {
  id: string;
  ordinal: number;
  heading: string;
  headingLevel: number;
  sectionPath: string[];
  content: string;
  contentHash: string;
  pageNo: number | null;
  pageEnd: number | null;
  anchor: EvidenceAnchor;
  createdAt: string;
}

export interface DocumentVersionSummaryDto {
  id: string;
  filename: string;
  versionNumber: number;
  previousVersionId: string | null;
  status: string;
  activeExtractionRunId: string | null;
  createdAt: string;
}

export interface LogicalDocumentGroupDto {
  id: string;
  organizationId: string;
  title: string;
  currentDocumentId: string | null;
  createdAt: string;
  updatedAt: string;
  versions: DocumentVersionSummaryDto[];
}

export interface DocumentDto {
  id: string;
  organizationId: string;
  logicalDocumentId: string | null;
  versionNumber: number;
  previousVersionId: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  contentHash: string;
  status: string;
  parseGeneration: number;
  activeParseAttemptId: string | null;
  activeExtractionRunId: string | null;
  latestParseAttempt: ParseAttemptDto | null;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentDetailDto extends DocumentDto {
  publishedParseAttempt: ParseAttemptDto | null;
  sections: DocumentSectionDto[];
  versions: DocumentVersionSummaryDto[];
}

export function toParseAttemptDto(row: ParseAttemptRow): ParseAttemptDto {
  return {
    id: row.id,
    jobGeneration: row.jobGeneration,
    attemptNumber: row.attemptNumber,
    executionStatus: row.executionStatus,
    parserVersion: row.parserVersion,
    doclingStatus: row.doclingStatus,
    pageCount: row.pageCount,
    parsedPagesCount: row.parsedPagesCount ?? null,
    failedPagesCount: row.failedPagesCount ?? null,
    pageCoverage: row.pageCoverage ?? null,
    sectionCount: row.sectionCount,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    isPublished: row.isPublished,
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toDocumentSectionDto(row: DocumentSectionRow): DocumentSectionDto {
  return {
    id: row.id,
    ordinal: row.ordinal,
    heading: row.heading,
    headingLevel: row.headingLevel,
    sectionPath: row.sectionPath,
    content: row.content,
    contentHash: row.contentHash,
    pageNo: row.pageNo,
    pageEnd: row.pageEnd ?? null,
    anchor: row.anchor,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toDocumentVersionSummaryDto(row: DocumentRow): DocumentVersionSummaryDto {
  return {
    id: row.id,
    filename: row.filename,
    versionNumber: row.versionNumber,
    previousVersionId: row.previousVersionId,
    status: row.status,
    activeExtractionRunId: row.activeExtractionRunId,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toDocumentDto(
  row: DocumentRow,
  latestAttempt: ParseAttemptRow | null = null,
): DocumentDto {
  // Explicitly omit `storageKey` and filesystem paths from API responses
  return {
    id: row.id,
    organizationId: row.organizationId,
    logicalDocumentId: row.logicalDocumentId,
    versionNumber: row.versionNumber,
    previousVersionId: row.previousVersionId,
    filename: row.filename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    contentHash: row.contentHash,
    status: row.status,
    parseGeneration: row.parseGeneration,
    activeParseAttemptId: row.activeParseAttemptId,
    activeExtractionRunId: row.activeExtractionRunId,
    latestParseAttempt: latestAttempt ? toParseAttemptDto(latestAttempt) : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toDocumentDetailDto(record: DocumentDetailRecord): DocumentDetailDto {
  return {
    ...toDocumentDto(record.document, record.latestAttempt),
    publishedParseAttempt: record.publishedAttempt
      ? toParseAttemptDto(record.publishedAttempt)
      : null,
    sections: record.sections.map(toDocumentSectionDto),
    versions: (record.versions ?? [record.document]).map(toDocumentVersionSummaryDto),
  };
}

export interface DocumentServiceDependencies {
  repository: DocumentRepository;
  storage: DocumentStorage;
  parseQueue: ParseQueue;
  maxUploadBytes: number;
}

export class DocumentService {
  private readonly repository: DocumentRepository;
  private readonly storage: DocumentStorage;
  private readonly parseQueue: ParseQueue;
  private readonly maxUploadBytes: number;

  constructor({ repository, storage, parseQueue, maxUploadBytes }: DocumentServiceDependencies) {
    this.repository = repository;
    this.storage = storage;
    this.parseQueue = parseQueue;
    this.maxUploadBytes = maxUploadBytes;
  }

  async uploadDocument(input: {
    organizationId: string;
    originalFilename: string;
    declaredMimeType: string;
    buffer: Buffer;
    previousDocumentId?: string;
    logicalTitle?: string;
  }): Promise<DocumentDto> {
    const validated = await validateUploadedFile({
      originalFilename: input.originalFilename,
      declaredMimeType: input.declaredMimeType,
      buffer: input.buffer,
      maxUploadBytes: this.maxUploadBytes,
    });

    const existingId = await this.repository.findIdByContentHash(
      validated.contentHash,
      input.organizationId,
    );
    if (existingId) {
      throw new AppError(
        409,
        "DUPLICATE_DOCUMENT",
        "A document with identical content already exists",
        { existingDocumentId: existingId },
      );
    }

    const storageKey = `${crypto.randomUUID()}.${validated.extension}`;
    await this.storage.put(storageKey, input.buffer);

    let created: { document: DocumentRow; parseAttempt: ParseAttemptRow };
    try {
      created = await this.repository.createAndQueueParse({
        organizationId: input.organizationId,
        filename: validated.filename,
        mimeType: validated.mimeType,
        sizeBytes: validated.sizeBytes,
        storageKey,
        contentHash: validated.contentHash,
        status: "queued",
        ...(input.previousDocumentId ? { previousDocumentId: input.previousDocumentId } : {}),
        ...(input.logicalTitle ? { logicalTitle: input.logicalTitle } : {}),
      });
    } catch (err: unknown) {
      // Roll back the stored blob so failed database inserts never leave orphaned files
      try {
        await this.storage.delete(storageKey);
      } catch {
        // Best-effort cleanup; preserve original DB error
      }

      if (isPgUniqueViolation(err)) {
        throw new AppError(
          409,
          "DUPLICATE_DOCUMENT",
          "A document with identical content already exists",
        );
      }

      if (err instanceof AppError) {
        throw err;
      }

      throw new AppError(500, "DOCUMENT_INSERT_FAILED", "Failed to save document metadata");
    }

    await this.dispatchParseJob(
      created.document.id,
      created.document.organizationId,
      created.parseAttempt,
    );
    const refreshed = await this.repository.findById(created.document.id);
    if (refreshed) {
      return toDocumentDto(refreshed.document, refreshed.latestAttempt);
    }
    return toDocumentDto(created.document, created.parseAttempt);
  }

  async reparseDocument(id: string, organizationId?: string): Promise<DocumentDto> {
    if (organizationId) {
      await this.getDocumentById(id, organizationId);
    }
    const queued = await this.repository.requestReparse(id);
    if (!queued) {
      throw new AppError(404, "DOCUMENT_NOT_FOUND", "Document not found");
    }

    await this.dispatchParseJob(
      queued.document.id,
      queued.document.organizationId,
      queued.parseAttempt,
    );
    const refreshed = await this.repository.findById(queued.document.id);
    if (refreshed) {
      return toDocumentDto(refreshed.document, refreshed.latestAttempt);
    }
    return toDocumentDto(queued.document, queued.parseAttempt);
  }

  private async dispatchParseJob(
    documentId: string,
    organizationId: string,
    parseAttempt: ParseAttemptRow,
  ): Promise<void> {
    try {
      const bossJobId = await this.parseQueue.enqueue({
        documentId,
        organizationId,
        attemptId: parseAttempt.id,
        jobGeneration: parseAttempt.jobGeneration,
      });
      if (bossJobId) {
        await this.repository.recordBossJobId(parseAttempt.id, bossJobId);
      }
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to dispatch document parsing job";
      await this.repository.markAttemptEnqueueFailed({
        documentId,
        attemptId: parseAttempt.id,
        jobGeneration: parseAttempt.jobGeneration,
        errorCode: "QUEUE_DISPATCH_FAILED",
        errorMessage: message,
      });
    }
  }

  async listDocuments(filter?: {
    status?: DocumentStatus;
    organizationId?: string;
  }): Promise<DocumentDto[]> {
    const rows: DocumentWithLatestAttempt[] = await this.repository.findAll(filter);
    return rows.map((item) => toDocumentDto(item.document, item.latestAttempt));
  }

  async getDocumentById(id: string, organizationId?: string): Promise<DocumentDetailDto> {
    const record = await this.repository.findById(id);
    if (!record || (organizationId && record.document.organizationId !== organizationId)) {
      throw new AppError(404, "DOCUMENT_NOT_FOUND", "Document not found");
    }
    return toDocumentDetailDto(record);
  }

  async linkDocumentVersion(input: {
    organizationId?: string;
    documentId: string;
    previousDocumentId: string;
    logicalTitle?: string;
  }): Promise<DocumentDetailDto> {
    const record = await this.repository.linkAsNewVersion(input);
    if (!record) {
      throw new AppError(404, "DOCUMENT_NOT_FOUND", "Document not found");
    }
    return toDocumentDetailDto(record);
  }

  async listLogicalDocuments(organizationId?: string): Promise<LogicalDocumentGroupDto[]> {
    const groups = await this.repository.listLogicalDocuments(organizationId);
    return groups.map(({ logicalDocument, versions }) => ({
      id: logicalDocument.id,
      organizationId: logicalDocument.organizationId,
      title: logicalDocument.title,
      currentDocumentId: logicalDocument.currentDocumentId,
      createdAt: logicalDocument.createdAt.toISOString(),
      updatedAt: logicalDocument.updatedAt.toISOString(),
      versions: versions.map(toDocumentVersionSummaryDto),
    }));
  }

  async deleteDocument(id: string, organizationId?: string): Promise<{ deletedId: string }> {
    if (organizationId) {
      await this.getDocumentById(id, organizationId);
    }
    const deletedId = await this.repository.deleteWithStorageRollback(id, (storageKey) =>
      this.storage.delete(storageKey),
    );
    if (!deletedId) {
      throw new AppError(404, "DOCUMENT_NOT_FOUND", "Document not found");
    }
    return { deletedId };
  }
}

function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const directCode = "code" in err ? (err as { code?: unknown }).code : undefined;
  if (directCode === "23505") {
    return true;
  }
  const cause = "cause" in err ? (err as { cause?: unknown }).cause : undefined;
  return (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    (cause as { code?: unknown }).code === "23505"
  );
}
