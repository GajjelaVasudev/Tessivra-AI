import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { AppError } from "../middleware/error-handler.js";
import type { NormalizedDocumentSection } from "../parsing/normalize-sections.js";
import type { AppDatabase } from "./client.js";
import {
  documentSections,
  documents,
  logicalDocuments,
  parseAttempts,
  type DocumentMimeType,
  type DocumentRow,
  type DocumentSectionRow,
  type DocumentStatus,
  type LogicalDocumentRow,
  type ParseAttemptRow,
} from "./schema.js";

export interface CreateDocumentRecordInput {
  organizationId: string;
  filename: string;
  mimeType: DocumentMimeType;
  sizeBytes: number;
  storageKey: string;
  contentHash: string;
  status?: DocumentStatus;
  previousDocumentId?: string;
  logicalTitle?: string;
}

export interface DocumentWithLatestAttempt {
  document: DocumentRow;
  latestAttempt: ParseAttemptRow | null;
}

export interface DocumentDetailRecord {
  document: DocumentRow;
  latestAttempt: ParseAttemptRow | null;
  publishedAttempt: ParseAttemptRow | null;
  sections: DocumentSectionRow[];
  versions?: DocumentRow[];
}

export interface LogicalDocumentGroup {
  logicalDocument: LogicalDocumentRow;
  versions: DocumentRow[];
}

export type ClaimParseAttemptResult =
  | {
      claimed: true;
      storageKey: string;
      filename: string;
      mimeType: DocumentMimeType;
      attemptNumber: number;
    }
  | {
      claimed: false;
      reason: string;
    };

export interface DocumentRepository {
  findIdByContentHash(contentHash: string, organizationId?: string): Promise<string | null>;
  createAndQueueParse(input: CreateDocumentRecordInput): Promise<{
    document: DocumentRow;
    parseAttempt: ParseAttemptRow;
  }>;
  requestReparse(id: string): Promise<{
    document: DocumentRow;
    parseAttempt: ParseAttemptRow;
  } | null>;
  recordBossJobId(attemptId: string, pgBossJobId: string): Promise<void>;
  markAttemptEnqueueFailed(input: {
    documentId: string;
    attemptId: string;
    jobGeneration: number;
    errorCode: string;
    errorMessage: string;
  }): Promise<void>;
  claimParseAttempt(input: {
    documentId: string;
    attemptId: string;
    jobGeneration: number;
    pgBossJobId: string | null;
  }): Promise<ClaimParseAttemptResult>;
  completeParseSuccess(input: {
    documentId: string;
    attemptId: string;
    jobGeneration: number;
    parserVersion: string;
    doclingStatus: "success" | "partial_success";
    pageCount: number | null;
    pageCoverage?: import("./schema.js").PageCoverageReport | null;
    sections: NormalizedDocumentSection[];
  }): Promise<{ published: boolean }>;
  completeParseRetryWait(input: {
    documentId: string;
    attemptId: string;
    jobGeneration: number;
    errorCode: string;
    errorMessage: string;
  }): Promise<void>;
  completeParseFailure(input: {
    documentId: string;
    attemptId: string;
    jobGeneration: number;
    errorCode: string;
    errorMessage: string;
  }): Promise<void>;
  findAll(filter?: {
    status?: DocumentStatus;
    organizationId?: string;
  }): Promise<DocumentWithLatestAttempt[]>;
  findById(id: string): Promise<DocumentDetailRecord | null>;
  linkAsNewVersion(input: {
    organizationId?: string;
    documentId: string;
    previousDocumentId: string;
    logicalTitle?: string;
  }): Promise<DocumentDetailRecord | null>;
  listLogicalDocuments(organizationId?: string): Promise<LogicalDocumentGroup[]>;
  deleteWithStorageRollback(
    id: string,
    removeBlob: (storageKey: string) => Promise<void>,
  ): Promise<string | null>;
}

export class DrizzleDocumentRepository implements DocumentRepository {
  private readonly db: AppDatabase;

  constructor(db: AppDatabase) {
    this.db = db;
  }

  async findIdByContentHash(contentHash: string, organizationId?: string): Promise<string | null> {
    const conditions = [eq(documents.contentHash, contentHash)];
    if (organizationId) {
      conditions.push(eq(documents.organizationId, organizationId));
    }
    const rows = await this.db
      .select({ id: documents.id })
      .from(documents)
      .where(and(...conditions))
      .limit(1);
    return rows[0]?.id ?? null;
  }

  async createAndQueueParse(input: CreateDocumentRecordInput): Promise<{
    document: DocumentRow;
    parseAttempt: ParseAttemptRow;
  }> {
    return this.db.transaction(async (tx) => {
      let logicalDocumentId: string | null = null;
      let versionNumber = 1;
      let previousVersionId: string | null = null;

      if (input.previousDocumentId) {
        const prevRows = await tx
          .select()
          .from(documents)
          .where(eq(documents.id, input.previousDocumentId))
          .for("update")
          .limit(1);

        const prevDoc = prevRows[0];
        if (!prevDoc || prevDoc.organizationId !== input.organizationId) {
          throw new AppError(
            404,
            "PREVIOUS_VERSION_NOT_FOUND",
            "Previous document version not found",
          );
        }
        if (prevDoc.status === "archived") {
          throw new AppError(
            409,
            "DOCUMENT_ARCHIVED",
            "Cannot create a new version from an archived document",
          );
        }

        const existingNext = await tx
          .select({ id: documents.id })
          .from(documents)
          .where(eq(documents.previousVersionId, prevDoc.id))
          .limit(1);
        if (existingNext.length > 0) {
          throw new AppError(
            409,
            "VERSION_BRANCH_CONFLICT",
            "Previous document already has a newer linked version",
          );
        }

        if (prevDoc.logicalDocumentId) {
          logicalDocumentId = prevDoc.logicalDocumentId;
        } else {
          const title = input.logicalTitle?.trim() || deriveLogicalTitle(prevDoc.filename);
          const insertedLogical = await tx
            .insert(logicalDocuments)
            .values({ organizationId: input.organizationId, title })
            .returning();
          logicalDocumentId = insertedLogical[0]?.id ?? null;
          if (!logicalDocumentId) {
            throw new Error("Failed to create logical document");
          }
          await tx
            .update(documents)
            .set({ logicalDocumentId, versionNumber: 1, updatedAt: new Date() })
            .where(eq(documents.id, prevDoc.id));
        }

        versionNumber = prevDoc.versionNumber + 1;
        previousVersionId = prevDoc.id;
      }

      const insertedDocs = await tx
        .insert(documents)
        .values({
          organizationId: input.organizationId,
          logicalDocumentId,
          versionNumber,
          previousVersionId,
          filename: input.filename,
          mimeType: input.mimeType,
          sizeBytes: input.sizeBytes,
          storageKey: input.storageKey,
          contentHash: input.contentHash,
          status: input.status ?? "queued",
          parseGeneration: 1,
        })
        .returning();

      const doc = insertedDocs[0];
      if (!doc) {
        throw new Error("Database document insert returned no row");
      }

      if (logicalDocumentId) {
        await tx
          .update(logicalDocuments)
          .set({ currentDocumentId: doc.id, updatedAt: new Date() })
          .where(eq(logicalDocuments.id, logicalDocumentId));
      }

      const insertedAttempts = await tx
        .insert(parseAttempts)
        .values({
          documentId: doc.id,
          jobGeneration: 1,
          attemptNumber: 1,
          executionStatus: "queued",
          isPublished: false,
        })
        .returning();

      const parseAttempt = insertedAttempts[0];
      if (!parseAttempt) {
        throw new Error("Database parse attempt insert returned no row");
      }

      return { document: doc, parseAttempt };
    });
  }

  async requestReparse(id: string): Promise<{
    document: DocumentRow;
    parseAttempt: ParseAttemptRow;
  } | null> {
    return this.db.transaction(async (tx) => {
      const docRows = await tx
        .select()
        .from(documents)
        .where(eq(documents.id, id))
        .for("update")
        .limit(1);

      const existingDoc = docRows[0];
      if (!existingDoc) {
        return null;
      }

      if (existingDoc.status === "archived") {
        throw new AppError(409, "DOCUMENT_ARCHIVED", "Archived documents cannot be re-parsed");
      }

      const activeAttempts = await tx
        .select({ id: parseAttempts.id })
        .from(parseAttempts)
        .where(
          and(
            eq(parseAttempts.documentId, id),
            inArray(parseAttempts.executionStatus, ["queued", "processing"]),
          ),
        )
        .limit(1);

      if (activeAttempts.length > 0) {
        throw new AppError(
          409,
          "PARSE_ALREADY_IN_PROGRESS",
          "A parsing job is already queued or running for this document",
        );
      }

      const nextGeneration = existingDoc.parseGeneration + 1;
      const updatedDocs = await tx
        .update(documents)
        .set({
          status: "queued",
          parseGeneration: nextGeneration,
          updatedAt: new Date(),
        })
        .where(eq(documents.id, id))
        .returning();

      const updatedDoc = updatedDocs[0];
      if (!updatedDoc) {
        throw new Error("Failed to update document parse generation");
      }

      const insertedAttempts = await tx
        .insert(parseAttempts)
        .values({
          documentId: id,
          jobGeneration: nextGeneration,
          attemptNumber: 1,
          executionStatus: "queued",
          isPublished: false,
        })
        .returning();

      const parseAttempt = insertedAttempts[0];
      if (!parseAttempt) {
        throw new Error("Failed to insert re-parse attempt");
      }

      return { document: updatedDoc, parseAttempt };
    });
  }

  async recordBossJobId(attemptId: string, pgBossJobId: string): Promise<void> {
    await this.db.update(parseAttempts).set({ pgBossJobId }).where(eq(parseAttempts.id, attemptId));
  }

  async markAttemptEnqueueFailed(input: {
    documentId: string;
    attemptId: string;
    jobGeneration: number;
    errorCode: string;
    errorMessage: string;
  }): Promise<void> {
    await this.completeParseFailure(input);
  }

  async claimParseAttempt(input: {
    documentId: string;
    attemptId: string;
    jobGeneration: number;
    pgBossJobId: string | null;
  }): Promise<ClaimParseAttemptResult> {
    return this.db.transaction(async (tx) => {
      const docRows = await tx
        .select()
        .from(documents)
        .where(eq(documents.id, input.documentId))
        .for("update")
        .limit(1);

      const doc = docRows[0];
      if (!doc || doc.status === "archived") {
        return { claimed: false, reason: "missing_or_archived" };
      }

      const attemptRows = await tx
        .select()
        .from(parseAttempts)
        .where(
          and(
            eq(parseAttempts.id, input.attemptId),
            eq(parseAttempts.documentId, input.documentId),
          ),
        )
        .for("update")
        .limit(1);

      const attempt = attemptRows[0];
      if (!attempt) {
        return { claimed: false, reason: "attempt_not_found" };
      }

      if (doc.parseGeneration !== input.jobGeneration) {
        if (attempt.executionStatus === "queued" || attempt.executionStatus === "processing") {
          await tx
            .update(parseAttempts)
            .set({
              executionStatus: "superseded",
              completedAt: new Date(),
            })
            .where(eq(parseAttempts.id, attempt.id));
        }
        return { claimed: false, reason: "stale_generation" };
      }

      if (
        attempt.executionStatus === "succeeded" ||
        attempt.executionStatus === "superseded" ||
        attempt.executionStatus === "failed"
      ) {
        return { claimed: false, reason: `terminal_${attempt.executionStatus}` };
      }

      const nextAttemptNumber =
        attempt.startedAt !== null ? attempt.attemptNumber + 1 : attempt.attemptNumber;
      const now = new Date();

      await tx
        .update(parseAttempts)
        .set({
          attemptNumber: nextAttemptNumber,
          pgBossJobId: input.pgBossJobId ?? attempt.pgBossJobId,
          executionStatus: "processing",
          startedAt: attempt.startedAt ?? now,
          errorCode: null,
          errorMessage: null,
        })
        .where(eq(parseAttempts.id, attempt.id));

      await tx
        .update(documents)
        .set({
          status: "processing",
          updatedAt: now,
        })
        .where(eq(documents.id, doc.id));

      return {
        claimed: true,
        storageKey: doc.storageKey,
        filename: doc.filename,
        mimeType: doc.mimeType as DocumentMimeType,
        attemptNumber: nextAttemptNumber,
      };
    });
  }

  async completeParseSuccess(input: {
    documentId: string;
    attemptId: string;
    jobGeneration: number;
    parserVersion: string;
    doclingStatus: "success" | "partial_success";
    pageCount: number | null;
    pageCoverage?: import("./schema.js").PageCoverageReport | null;
    sections: NormalizedDocumentSection[];
  }): Promise<{ published: boolean }> {
    return this.db.transaction(async (tx) => {
      const docRows = await tx
        .select()
        .from(documents)
        .where(eq(documents.id, input.documentId))
        .for("update")
        .limit(1);

      const doc = docRows[0];
      if (!doc || doc.status === "archived") {
        return { published: false };
      }

      const attemptRows = await tx
        .select()
        .from(parseAttempts)
        .where(
          and(
            eq(parseAttempts.id, input.attemptId),
            eq(parseAttempts.documentId, input.documentId),
          ),
        )
        .for("update")
        .limit(1);

      const attempt = attemptRows[0];
      if (!attempt) {
        return { published: false };
      }

      if (doc.parseGeneration !== input.jobGeneration || attempt.executionStatus !== "processing") {
        if (attempt.executionStatus === "queued" || attempt.executionStatus === "processing") {
          await tx
            .update(parseAttempts)
            .set({
              executionStatus: "superseded",
              completedAt: new Date(),
            })
            .where(eq(parseAttempts.id, attempt.id));
        }
        return { published: false };
      }

      await tx
        .update(parseAttempts)
        .set({ isPublished: false })
        .where(
          and(
            eq(parseAttempts.documentId, input.documentId),
            eq(parseAttempts.isPublished, true),
            ne(parseAttempts.id, attempt.id),
          ),
        );

      if (input.sections.length > 0) {
        await tx
          .insert(documentSections)
          .values(
            input.sections.map((section) => ({
              documentId: input.documentId,
              parseAttemptId: attempt.id,
              ordinal: section.ordinal,
              heading: section.heading,
              headingLevel: section.headingLevel,
              sectionPath: section.sectionPath,
              content: section.content,
              contentHash: section.contentHash,
              pageNo: section.pageNo,
              pageEnd: section.pageEnd ?? null,
              anchor: section.anchor,
            })),
          )
          .onConflictDoNothing({
            target: [documentSections.parseAttemptId, documentSections.ordinal],
          });
      }

      const now = new Date();
      const pageCoverage = input.pageCoverage ?? null;
      const effectiveDoclingStatus =
        input.doclingStatus === "partial_success" ||
        (pageCoverage !== null &&
          (pageCoverage.failedPages.length > 0 ||
            pageCoverage.parsedPages.length < pageCoverage.totalPages))
          ? "partial_success"
          : "success";

      await tx
        .update(parseAttempts)
        .set({
          executionStatus: "succeeded",
          isPublished: true,
          parserVersion: input.parserVersion,
          doclingStatus: effectiveDoclingStatus,
          pageCount: input.pageCount,
          parsedPagesCount: pageCoverage ? pageCoverage.parsedPages.length : null,
          failedPagesCount: pageCoverage ? pageCoverage.failedPages.length : null,
          pageCoverage,
          sectionCount: input.sections.length,
          errorCode: null,
          errorMessage: null,
          completedAt: now,
        })
        .where(eq(parseAttempts.id, attempt.id));

      await tx
        .update(documents)
        .set({
          status: "parsed",
          activeParseAttemptId: attempt.id,
          updatedAt: now,
        })
        .where(eq(documents.id, doc.id));

      return { published: true };
    });
  }

  async completeParseRetryWait(input: {
    documentId: string;
    attemptId: string;
    jobGeneration: number;
    errorCode: string;
    errorMessage: string;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const docRows = await tx
        .select()
        .from(documents)
        .where(eq(documents.id, input.documentId))
        .for("update")
        .limit(1);

      const doc = docRows[0];
      if (!doc || doc.parseGeneration !== input.jobGeneration) {
        return;
      }

      const now = new Date();
      await tx
        .update(parseAttempts)
        .set({
          executionStatus: "queued",
          errorCode: input.errorCode,
          errorMessage: input.errorMessage,
        })
        .where(
          and(
            eq(parseAttempts.id, input.attemptId),
            eq(parseAttempts.documentId, input.documentId),
            inArray(parseAttempts.executionStatus, ["queued", "processing"]),
          ),
        );

      await tx
        .update(documents)
        .set({
          status: "queued",
          updatedAt: now,
        })
        .where(eq(documents.id, doc.id));
    });
  }

  async completeParseFailure(input: {
    documentId: string;
    attemptId: string;
    jobGeneration: number;
    errorCode: string;
    errorMessage: string;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const docRows = await tx
        .select()
        .from(documents)
        .where(eq(documents.id, input.documentId))
        .for("update")
        .limit(1);

      const doc = docRows[0];
      if (!doc || doc.parseGeneration !== input.jobGeneration) {
        return;
      }

      const now = new Date();
      await tx
        .update(parseAttempts)
        .set({
          executionStatus: "failed",
          isPublished: false,
          errorCode: input.errorCode,
          errorMessage: input.errorMessage,
          completedAt: now,
        })
        .where(
          and(
            eq(parseAttempts.id, input.attemptId),
            eq(parseAttempts.documentId, input.documentId),
            inArray(parseAttempts.executionStatus, ["queued", "processing"]),
          ),
        );

      // Explicitly preserve `activeParseAttemptId` so any prior successful parse stays intact
      await tx
        .update(documents)
        .set({
          status: "failed",
          updatedAt: now,
        })
        .where(eq(documents.id, doc.id));
    });
  }

  async findAll(filter?: {
    status?: DocumentStatus;
    organizationId?: string;
  }): Promise<DocumentWithLatestAttempt[]> {
    const conditions = [];
    if (filter?.organizationId) {
      conditions.push(eq(documents.organizationId, filter.organizationId));
    }
    if (filter?.status) {
      conditions.push(eq(documents.status, filter.status));
    }
    const query = this.db.select().from(documents);
    const docs =
      conditions.length > 0
        ? await query.where(and(...conditions)).orderBy(desc(documents.createdAt))
        : await query.orderBy(desc(documents.createdAt));

    if (docs.length === 0) {
      return [];
    }

    const docIds = docs.map((doc) => doc.id);
    const attempts = await this.db
      .select()
      .from(parseAttempts)
      .where(inArray(parseAttempts.documentId, docIds))
      .orderBy(desc(parseAttempts.jobGeneration), desc(parseAttempts.createdAt));

    const latestByDoc = new Map<string, ParseAttemptRow>();
    for (const attempt of attempts) {
      if (!latestByDoc.has(attempt.documentId)) {
        latestByDoc.set(attempt.documentId, attempt);
      }
    }

    return docs.map((doc) => ({
      document: doc,
      latestAttempt: latestByDoc.get(doc.id) ?? null,
    }));
  }

  async findById(id: string): Promise<DocumentDetailRecord | null> {
    const docRows = await this.db.select().from(documents).where(eq(documents.id, id)).limit(1);
    const doc = docRows[0];
    if (!doc) {
      return null;
    }

    const attempts = await this.db
      .select()
      .from(parseAttempts)
      .where(eq(parseAttempts.documentId, id))
      .orderBy(desc(parseAttempts.jobGeneration), desc(parseAttempts.createdAt));

    const latestAttempt = attempts[0] ?? null;
    const publishedAttempt = doc.activeParseAttemptId
      ? (attempts.find((a) => a.id === doc.activeParseAttemptId) ?? null)
      : null;

    const sections = doc.activeParseAttemptId
      ? await this.db
          .select()
          .from(documentSections)
          .where(
            and(
              eq(documentSections.documentId, id),
              eq(documentSections.parseAttemptId, doc.activeParseAttemptId),
            ),
          )
          .orderBy(asc(documentSections.ordinal))
      : [];

    const versions = doc.logicalDocumentId
      ? await this.db
          .select()
          .from(documents)
          .where(eq(documents.logicalDocumentId, doc.logicalDocumentId))
          .orderBy(asc(documents.versionNumber))
      : [doc];

    return {
      document: doc,
      latestAttempt,
      publishedAttempt,
      sections,
      versions,
    };
  }

  async linkAsNewVersion(input: {
    organizationId?: string;
    documentId: string;
    previousDocumentId: string;
    logicalTitle?: string;
  }): Promise<DocumentDetailRecord | null> {
    if (input.documentId === input.previousDocumentId) {
      throw new AppError(
        400,
        "INVALID_VERSION_LINK",
        "A document cannot be linked as a version of itself",
      );
    }

    await this.db.transaction(async (tx) => {
      const sortedIds = [input.documentId, input.previousDocumentId].sort();
      const lockedDocs = await tx
        .select()
        .from(documents)
        .where(inArray(documents.id, sortedIds))
        .for("update");

      const docMap = new Map(lockedDocs.map((d) => [d.id, d]));
      const newDoc = docMap.get(input.documentId);
      const prevDoc = docMap.get(input.previousDocumentId);

      if (!newDoc || (input.organizationId && newDoc.organizationId !== input.organizationId)) {
        throw new AppError(404, "DOCUMENT_NOT_FOUND", "Target document not found");
      }
      if (!prevDoc || (input.organizationId && prevDoc.organizationId !== input.organizationId)) {
        throw new AppError(
          404,
          "PREVIOUS_VERSION_NOT_FOUND",
          "Previous document version not found",
        );
      }
      if (newDoc.organizationId !== prevDoc.organizationId) {
        throw new AppError(
          403,
          "ORGANIZATION_MISMATCH",
          "Cannot link document versions across organizations",
        );
      }
      if (newDoc.status === "archived" || prevDoc.status === "archived") {
        throw new AppError(409, "DOCUMENT_ARCHIVED", "Cannot link archived documents");
      }
      if (newDoc.previousVersionId || newDoc.logicalDocumentId) {
        throw new AppError(
          409,
          "VERSION_ALREADY_LINKED",
          "Target document is already linked into a version chain",
        );
      }

      const existingSuccessor = await tx
        .select({ id: documents.id })
        .from(documents)
        .where(eq(documents.previousVersionId, prevDoc.id))
        .limit(1);
      if (existingSuccessor.length > 0) {
        throw new AppError(
          409,
          "VERSION_BRANCH_CONFLICT",
          "Previous document already has a newer linked version",
        );
      }

      const now = new Date();
      let logicalDocumentId = prevDoc.logicalDocumentId;

      if (!logicalDocumentId) {
        const title = input.logicalTitle?.trim() || deriveLogicalTitle(prevDoc.filename);
        const insertedLogical = await tx
          .insert(logicalDocuments)
          .values({
            organizationId: prevDoc.organizationId,
            title,
            currentDocumentId: newDoc.id,
          })
          .returning();
        logicalDocumentId = insertedLogical[0]?.id ?? null;
        if (!logicalDocumentId) {
          throw new Error("Failed to create logical document record");
        }

        await tx
          .update(documents)
          .set({ logicalDocumentId, versionNumber: 1, updatedAt: now })
          .where(eq(documents.id, prevDoc.id));
      } else {
        await tx
          .update(logicalDocuments)
          .set({ currentDocumentId: newDoc.id, updatedAt: now })
          .where(eq(logicalDocuments.id, logicalDocumentId));
      }

      await tx
        .update(documents)
        .set({
          logicalDocumentId,
          versionNumber: prevDoc.versionNumber + 1,
          previousVersionId: prevDoc.id,
          updatedAt: now,
        })
        .where(eq(documents.id, newDoc.id));
    });

    return this.findById(input.documentId);
  }

  async listLogicalDocuments(organizationId?: string): Promise<LogicalDocumentGroup[]> {
    const baseQuery = this.db.select().from(logicalDocuments);
    const logicalRows = organizationId
      ? await baseQuery
          .where(eq(logicalDocuments.organizationId, organizationId))
          .orderBy(desc(logicalDocuments.updatedAt))
      : await baseQuery.orderBy(desc(logicalDocuments.updatedAt));

    if (logicalRows.length === 0) {
      return [];
    }

    const logicalIds = logicalRows.map((l) => l.id);
    const versionRows = await this.db
      .select()
      .from(documents)
      .where(inArray(documents.logicalDocumentId, logicalIds))
      .orderBy(asc(documents.versionNumber));

    const versionsByLogical = new Map<string, DocumentRow[]>();
    for (const v of versionRows) {
      if (!v.logicalDocumentId) continue;
      const list = versionsByLogical.get(v.logicalDocumentId) ?? [];
      list.push(v);
      versionsByLogical.set(v.logicalDocumentId, list);
    }

    return logicalRows.map((logicalDocument) => ({
      logicalDocument,
      versions: versionsByLogical.get(logicalDocument.id) ?? [],
    }));
  }

  async deleteWithStorageRollback(
    id: string,
    removeBlob: (storageKey: string) => Promise<void>,
  ): Promise<string | null> {
    return this.db.transaction(async (tx) => {
      // Clear active pointers before cascading document delete
      await tx
        .update(documents)
        .set({ activeParseAttemptId: null, activeExtractionRunId: null })
        .where(eq(documents.id, id));

      await tx
        .update(logicalDocuments)
        .set({ currentDocumentId: null, updatedAt: new Date() })
        .where(eq(logicalDocuments.currentDocumentId, id));

      const deletedRows = await tx
        .delete(documents)
        .where(eq(documents.id, id))
        .returning({ id: documents.id, storageKey: documents.storageKey });

      const deleted = deletedRows[0];
      if (!deleted) {
        return null;
      }

      // If filesystem deletion fails, throwing inside transaction rolls back the DB DELETE cleanly
      await removeBlob(deleted.storageKey);
      return deleted.id;
    });
  }
}

function deriveLogicalTitle(filename: string): string {
  const withoutExt = filename.replace(/\.(pdf|docx|doc|txt|csv|md)$/i, "").trim();
  return withoutExt.slice(0, 255) || filename.slice(0, 255);
}
