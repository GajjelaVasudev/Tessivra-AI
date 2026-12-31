import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import type {
  ClaimParseAttemptResult,
  CreateDocumentRecordInput,
  DocumentDetailRecord,
  DocumentRepository,
  DocumentWithLatestAttempt,
  LogicalDocumentGroup,
} from "../db/document-repository.js";
import type {
  DocumentMimeType,
  DocumentRow,
  DocumentSectionRow,
  DocumentStatus,
  LogicalDocumentRow,
  ParseAttemptRow,
} from "../db/schema.js";
import type { ParseJobPayload, ParseQueue } from "../jobs/parse-queue.js";
import { AppError } from "../middleware/error-handler.js";
import type { NormalizedDocumentSection } from "../parsing/normalize-sections.js";
import { DocumentService } from "../services/document-service.js";
import { LocalFilesystemStorage } from "../storage/local-storage.js";
import { sanitizeAndValidateFilename } from "../validation/file-validation.js";

class FakeParseQueue implements ParseQueue {
  public readonly enqueued: ParseJobPayload[] = [];
  public failNextEnqueue: Error | null = null;

  enqueue(payload: ParseJobPayload): Promise<string | null> {
    if (this.failNextEnqueue) {
      const err = this.failNextEnqueue;
      this.failNextEnqueue = null;
      return Promise.reject(err);
    }
    this.enqueued.push(payload);
    return Promise.resolve(`boss-${payload.attemptId}`);
  }
}

class InMemoryDocumentRepository implements DocumentRepository {
  public readonly logicalDocs = new Map<string, LogicalDocumentRow>();
  public readonly rows = new Map<string, DocumentRow>();
  public readonly attempts = new Map<string, ParseAttemptRow>();
  public readonly sections = new Map<string, DocumentSectionRow[]>();
  public failNextInsert: Error | null = null;

  findIdByContentHash(contentHash: string, organizationId?: string): Promise<string | null> {
    for (const row of this.rows.values()) {
      if (
        row.contentHash === contentHash &&
        (!organizationId || row.organizationId === organizationId)
      ) {
        return Promise.resolve(row.id);
      }
    }
    return Promise.resolve(null);
  }

  createAndQueueParse(
    input: CreateDocumentRecordInput,
  ): Promise<{ document: DocumentRow; parseAttempt: ParseAttemptRow }> {
    if (this.failNextInsert) {
      const err = this.failNextInsert;
      this.failNextInsert = null;
      return Promise.reject(err);
    }

    const now = new Date();
    const doc: DocumentRow = {
      id: crypto.randomUUID(),
      organizationId: input.organizationId,
      filename: input.filename,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      storageKey: input.storageKey,
      contentHash: input.contentHash,
      status: input.status ?? "queued",
      parseGeneration: 1,
      activeParseAttemptId: null,
      extractionGeneration: 0,
      activeExtractionRunId: null,
      logicalDocumentId: null,
      versionNumber: 1,
      previousVersionId: null,
      createdAt: now,
      updatedAt: now,
    };
    const parseAttempt: ParseAttemptRow = {
      id: crypto.randomUUID(),
      documentId: doc.id,
      jobGeneration: 1,
      attemptNumber: 1,
      pgBossJobId: null,
      executionStatus: "queued",
      parserVersion: null,
      doclingStatus: null,
      pageCount: null,
      parsedPagesCount: null,
      failedPagesCount: null,
      pageCoverage: null,
      sectionCount: null,
      errorCode: null,
      errorMessage: null,
      isPublished: false,
      startedAt: null,
      completedAt: null,
      createdAt: now,
    };
    this.rows.set(doc.id, doc);
    this.attempts.set(parseAttempt.id, parseAttempt);
    return Promise.resolve({ document: doc, parseAttempt });
  }

  requestReparse(
    id: string,
  ): Promise<{ document: DocumentRow; parseAttempt: ParseAttemptRow } | null> {
    const existing = this.rows.get(id);
    if (!existing) {
      return Promise.resolve(null);
    }
    if (existing.status === "archived") {
      return Promise.reject(
        new AppError(409, "DOCUMENT_ARCHIVED", "Archived documents cannot be re-parsed"),
      );
    }
    const active = [...this.attempts.values()].find(
      (a) =>
        a.documentId === id &&
        (a.executionStatus === "queued" || a.executionStatus === "processing"),
    );
    if (active) {
      return Promise.reject(
        new AppError(
          409,
          "PARSE_ALREADY_IN_PROGRESS",
          "A parsing job is already queued or running for this document",
        ),
      );
    }

    const now = new Date();
    const nextGen = existing.parseGeneration + 1;
    const updatedDoc: DocumentRow = {
      ...existing,
      status: "queued",
      parseGeneration: nextGen,
      updatedAt: now,
    };
    const parseAttempt: ParseAttemptRow = {
      id: crypto.randomUUID(),
      documentId: id,
      jobGeneration: nextGen,
      attemptNumber: 1,
      pgBossJobId: null,
      executionStatus: "queued",
      parserVersion: null,
      doclingStatus: null,
      pageCount: null,
      parsedPagesCount: null,
      failedPagesCount: null,
      pageCoverage: null,
      sectionCount: null,
      errorCode: null,
      errorMessage: null,
      isPublished: false,
      startedAt: null,
      completedAt: null,
      createdAt: now,
    };
    this.rows.set(id, updatedDoc);
    this.attempts.set(parseAttempt.id, parseAttempt);
    return Promise.resolve({ document: updatedDoc, parseAttempt });
  }

  recordBossJobId(attemptId: string, pgBossJobId: string): Promise<void> {
    const attempt = this.attempts.get(attemptId);
    if (attempt) {
      this.attempts.set(attemptId, { ...attempt, pgBossJobId });
    }
    return Promise.resolve();
  }

  markAttemptEnqueueFailed(input: {
    documentId: string;
    attemptId: string;
    jobGeneration: number;
    errorCode: string;
    errorMessage: string;
  }): Promise<void> {
    return this.completeParseFailure(input);
  }

  claimParseAttempt(input: {
    documentId: string;
    attemptId: string;
    jobGeneration: number;
    pgBossJobId: string | null;
  }): Promise<ClaimParseAttemptResult> {
    const doc = this.rows.get(input.documentId);
    const attempt = this.attempts.get(input.attemptId);
    if (!doc || !attempt) {
      return Promise.resolve({ claimed: false, reason: "missing" });
    }
    if (doc.parseGeneration !== input.jobGeneration) {
      return Promise.resolve({ claimed: false, reason: "stale_generation" });
    }
    if (attempt.executionStatus !== "queued" && attempt.executionStatus !== "processing") {
      return Promise.resolve({ claimed: false, reason: "terminal" });
    }
    const nextAttempt = attempt.startedAt ? attempt.attemptNumber + 1 : attempt.attemptNumber;
    const now = new Date();
    this.attempts.set(attempt.id, {
      ...attempt,
      attemptNumber: nextAttempt,
      executionStatus: "processing",
      startedAt: attempt.startedAt ?? now,
      pgBossJobId: input.pgBossJobId ?? attempt.pgBossJobId,
    });
    this.rows.set(doc.id, { ...doc, status: "processing", updatedAt: now });
    return Promise.resolve({
      claimed: true,
      storageKey: doc.storageKey,
      filename: doc.filename,
      mimeType: doc.mimeType as DocumentMimeType,
      attemptNumber: nextAttempt,
    });
  }

  completeParseSuccess(input: {
    documentId: string;
    attemptId: string;
    jobGeneration: number;
    parserVersion: string;
    doclingStatus: "success" | "partial_success";
    pageCount: number | null;
    sections: NormalizedDocumentSection[];
  }): Promise<{ published: boolean }> {
    const doc = this.rows.get(input.documentId);
    const attempt = this.attempts.get(input.attemptId);
    if (!doc || !attempt || doc.parseGeneration !== input.jobGeneration) {
      return Promise.resolve({ published: false });
    }
    const now = new Date();
    for (const [key, item] of this.attempts.entries()) {
      if (item.documentId === input.documentId && item.isPublished) {
        this.attempts.set(key, { ...item, isPublished: false });
      }
    }
    this.sections.set(
      attempt.id,
      input.sections.map((section) => ({
        id: crypto.randomUUID(),
        documentId: input.documentId,
        parseAttemptId: attempt.id,
        ordinal: section.ordinal,
        heading: section.heading,
        headingLevel: section.headingLevel,
        sectionPath: section.sectionPath,
        content: section.content,
        contentHash: section.contentHash,
        pageNo: section.pageNo,
        pageEnd: section.pageEnd ?? section.pageNo,
        anchor: section.anchor,
        createdAt: now,
      })),
    );
    this.attempts.set(attempt.id, {
      ...attempt,
      executionStatus: "succeeded",
      isPublished: true,
      parserVersion: input.parserVersion,
      doclingStatus: input.doclingStatus,
      pageCount: input.pageCount,
      sectionCount: input.sections.length,
      errorCode: null,
      errorMessage: null,
      completedAt: now,
    });
    this.rows.set(doc.id, {
      ...doc,
      status: "parsed",
      activeParseAttemptId: attempt.id,
      updatedAt: now,
    });
    return Promise.resolve({ published: true });
  }

  completeParseRetryWait(input: {
    documentId: string;
    attemptId: string;
    jobGeneration: number;
    errorCode: string;
    errorMessage: string;
  }): Promise<void> {
    const doc = this.rows.get(input.documentId);
    const attempt = this.attempts.get(input.attemptId);
    if (doc && attempt && doc.parseGeneration === input.jobGeneration) {
      this.attempts.set(attempt.id, {
        ...attempt,
        executionStatus: "queued",
        errorCode: input.errorCode,
        errorMessage: input.errorMessage,
      });
      this.rows.set(doc.id, { ...doc, status: "queued", updatedAt: new Date() });
    }
    return Promise.resolve();
  }

  completeParseFailure(input: {
    documentId: string;
    attemptId: string;
    jobGeneration: number;
    errorCode: string;
    errorMessage: string;
  }): Promise<void> {
    const doc = this.rows.get(input.documentId);
    const attempt = this.attempts.get(input.attemptId);
    if (doc && attempt && doc.parseGeneration === input.jobGeneration) {
      const now = new Date();
      this.attempts.set(attempt.id, {
        ...attempt,
        executionStatus: "failed",
        isPublished: false,
        errorCode: input.errorCode,
        errorMessage: input.errorMessage,
        completedAt: now,
      });
      this.rows.set(doc.id, { ...doc, status: "failed", updatedAt: now });
    }
    return Promise.resolve();
  }

  findAll(filter?: { status?: DocumentStatus }): Promise<DocumentWithLatestAttempt[]> {
    const docs = [...this.rows.values()]
      .filter((row) => (filter?.status ? row.status === filter.status : true))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    return Promise.resolve(
      docs.map((doc) => ({
        document: doc,
        latestAttempt:
          [...this.attempts.values()]
            .filter((a) => a.documentId === doc.id)
            .sort((a, b) => b.jobGeneration - a.jobGeneration)[0] ?? null,
      })),
    );
  }

  findById(id: string): Promise<DocumentDetailRecord | null> {
    const doc = this.rows.get(id);
    if (!doc) {
      return Promise.resolve(null);
    }
    const attempts = [...this.attempts.values()]
      .filter((a) => a.documentId === id)
      .sort((a, b) => b.jobGeneration - a.jobGeneration);
    const latestAttempt = attempts[0] ?? null;
    const publishedAttempt = doc.activeParseAttemptId
      ? (attempts.find((a) => a.id === doc.activeParseAttemptId) ?? null)
      : null;
    const sections = doc.activeParseAttemptId
      ? (this.sections.get(doc.activeParseAttemptId) ?? [])
      : [];
    return Promise.resolve({
      document: doc,
      latestAttempt,
      publishedAttempt,
      sections,
    });
  }

  linkAsNewVersion(): Promise<DocumentDetailRecord | null> {
    return Promise.resolve(null);
  }

  listLogicalDocuments(): Promise<LogicalDocumentGroup[]> {
    return Promise.resolve([]);
  }

  async deleteWithStorageRollback(
    id: string,
    removeBlob: (storageKey: string) => Promise<void>,
  ): Promise<string | null> {
    const existing = this.rows.get(id);
    if (!existing) {
      return null;
    }

    // Mirror SQL transaction semantics: only commit delete if removeBlob succeeds
    await removeBlob(existing.storageKey);
    this.rows.delete(id);
    return existing.id;
  }
}

function buildMinimalPdfBuffer(body = "Refund window is 7 calendar days."): Buffer {
  return Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n% ${body}\n%%EOF\n`,
    "utf-8",
  );
}

/**
 * Builds a minimal valid uncompressed OOXML ZIP archive with [Content_Types].xml and word/document.xml
 * so `file-type` inspects and identifies it genuinely as DOCX.
 */
function buildMinimalDocxBuffer(text = "Support SOP Refund Rules"): Buffer {
  const files = [
    {
      name: "[Content_Types].xml",
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
    },
    {
      name: "_rels/.rels",
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
    },
    {
      name: "word/document.xml",
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
      ),
    },
  ];

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf-8");
    const size = file.data.length;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(0, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, file.data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(0, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + size;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

describe("Documents API endpoints & security protections", () => {
  let tmpDir: string;
  let repository: InMemoryDocumentRepository;
  let storage: LocalFilesystemStorage;
  let parseQueue: FakeParseQueue;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tessivra-docs-"));
    repository = new InMemoryDocumentRepository();
    storage = new LocalFilesystemStorage(tmpDir);
    parseQueue = new FakeParseQueue();
    const documentService = new DocumentService({
      repository,
      storage,
      parseQueue,
      maxUploadBytes: 1024 * 64, // 64 KiB cap in test to verify oversized enforcement quickly
    });

    app = createApp({
      env: { CORS_ORIGIN: "http://localhost:5173", MAX_UPLOAD_BYTES: 1024 * 64 },
      checkDatabase: () =>
        Promise.resolve({
          connected: true,
          latencyMs: 1,
          pgvector: { installed: true, version: "0.8.7" },
        }),
      authResolver: () =>
        Promise.resolve({
          userId: "user-docs-test",
          userEmail: "docs@tessivra.local",
          userName: "Docs Tester",
          organizationId: "default",
          organizationName: "Test Org",
          organizationSlug: "test-org",
          role: "owner",
          reviewerIdentity: "Docs Tester <docs@tessivra.local>",
        }),
      documentService,
    });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("uploads PDF, DOCX, and TXT files with UUID storage keys without exposing storage paths", async () => {
    const pdfRes = await request(app)
      .post("/api/documents")
      .attach("file", buildMinimalPdfBuffer(), {
        filename: "refund-policy.pdf",
        contentType: "application/pdf",
      });

    expect(pdfRes.status).toBe(201);
    const pdfDoc = (pdfRes.body as { document: Record<string, unknown> }).document;
    expect(pdfDoc.filename).toBe("refund-policy.pdf");
    expect(pdfDoc.mimeType).toBe("application/pdf");
    expect(pdfDoc).not.toHaveProperty("storageKey");
    expect(JSON.stringify(pdfRes.body)).not.toContain(tmpDir);

    const docxRes = await request(app)
      .post("/api/documents")
      .attach("file", buildMinimalDocxBuffer(), {
        filename: "support-sop.docx",
        contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      });

    expect(docxRes.status).toBe(201);

    const txtRes = await request(app)
      .post("/api/documents")
      .attach("file", Buffer.from("Customer FAQ: Refunds allowed within 7 days.\n", "utf-8"), {
        filename: "customer-faq.txt",
        contentType: "text/plain",
      });

    expect(txtRes.status).toBe(201);

    const storedFiles = await fs.readdir(tmpDir);
    expect(storedFiles).toHaveLength(3);
    for (const storedName of storedFiles) {
      expect(storedName).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|docx|txt)$/i,
      );
      expect(storedName).not.toContain("refund-policy");
    }
  });

  it("rejects unsupported extensions and MIME mismatches", async () => {
    const exeRes = await request(app)
      .post("/api/documents")
      .attach("file", Buffer.from("MZfakebinary"), {
        filename: "installer.exe",
        contentType: "application/octet-stream",
      });

    expect(exeRes.status).toBe(400);
    expect(exeRes.body).toMatchObject({ error: { code: "UNSUPPORTED_FILE_TYPE" } });

    const mismatchRes = await request(app)
      .post("/api/documents")
      .attach("file", buildMinimalPdfBuffer(), {
        filename: "policy.pdf",
        contentType: "text/plain",
      });

    expect(mismatchRes.status).toBe(400);
    expect(mismatchRes.body).toMatchObject({ error: { code: "UNSUPPORTED_FILE_TYPE" } });
    expect(await fs.readdir(tmpDir)).toHaveLength(0);
  });

  it("rejects spoofed PDF, DOCX, and binary TXT signatures", async () => {
    const fakePdf = await request(app)
      .post("/api/documents")
      .attach("file", Buffer.from("<html><script>alert(1)</script></html>", "utf-8"), {
        filename: "spoofed.pdf",
        contentType: "application/pdf",
      });
    expect(fakePdf.status).toBe(400);
    expect(fakePdf.body).toMatchObject({ error: { code: "INVALID_FILE_SIGNATURE" } });

    const fakeDocx = await request(app)
      .post("/api/documents")
      .attach("file", Buffer.from("PK\x03\x04not_real_ooxml", "utf-8"), {
        filename: "spoofed.docx",
        contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      });
    expect(fakeDocx.status).toBe(400);
    expect(fakeDocx.body).toMatchObject({ error: { code: "INVALID_FILE_SIGNATURE" } });

    const binaryTxt = await request(app)
      .post("/api/documents")
      .attach("file", buildMinimalPdfBuffer(), {
        filename: "disguised.txt",
        contentType: "text/plain",
      });
    expect(binaryTxt.status).toBe(400);
    expect(binaryTxt.body).toMatchObject({ error: { code: "INVALID_FILE_SIGNATURE" } });
    expect(await fs.readdir(tmpDir)).toHaveLength(0);
  });

  it("rejects oversized files with 413 FILE_TOO_LARGE", async () => {
    const oversized = Buffer.alloc(1024 * 65, "a");
    const res = await request(app)
      .post("/api/documents")
      .attach("file", oversized, { filename: "large-policy.txt", contentType: "text/plain" });

    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ error: { code: "FILE_TOO_LARGE" } });
    expect(await fs.readdir(tmpDir)).toHaveLength(0);
  });

  it("rejects duplicate document content with 409 DUPLICATE_DOCUMENT and allows re-upload after deletion", async () => {
    const payload = Buffer.from("Identical refund policy text.", "utf-8");

    const first = await request(app)
      .post("/api/documents")
      .attach("file", payload, { filename: "policy-v1.txt", contentType: "text/plain" });
    expect(first.status).toBe(201);
    const firstId = (first.body as { document: { id: string } }).document.id;

    const duplicate = await request(app)
      .post("/api/documents")
      .attach("file", payload, { filename: "policy-copy.txt", contentType: "text/plain" });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toMatchObject({
      error: {
        code: "DUPLICATE_DOCUMENT",
        details: { existingDocumentId: firstId },
      },
    });
    expect(await fs.readdir(tmpDir)).toHaveLength(1);

    const del = await request(app).delete(`/api/documents/${firstId}`);
    expect(del.status).toBe(200);

    const reupload = await request(app)
      .post("/api/documents")
      .attach("file", payload, { filename: "policy-v1.txt", contentType: "text/plain" });
    expect(reupload.status).toBe(201);
  });

  it("supports list, detail, missing document (404), and safe deletion", async () => {
    const created = await request(app)
      .post("/api/documents")
      .attach("file", Buffer.from("SOP text", "utf-8"), {
        filename: "sop.txt",
        contentType: "text/plain",
      });
    const docId = (created.body as { document: { id: string } }).document.id;

    const listRes = await request(app).get("/api/documents");
    expect(listRes.status).toBe(200);
    expect((listRes.body as { items: unknown[] }).items).toHaveLength(1);

    const detailRes = await request(app).get(`/api/documents/${docId}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body).toMatchObject({ document: { id: docId, filename: "sop.txt" } });

    const missingId = crypto.randomUUID();
    const missingRes = await request(app).get(`/api/documents/${missingId}`);
    expect(missingRes.status).toBe(404);
    expect(missingRes.body).toMatchObject({ error: { code: "DOCUMENT_NOT_FOUND" } });

    const invalidIdRes = await request(app).get("/api/documents/not-a-uuid");
    expect(invalidIdRes.status).toBe(400);
    expect(invalidIdRes.body).toMatchObject({ error: { code: "VALIDATION_ERROR" } });

    const deleteRes = await request(app).delete(`/api/documents/${docId}`);
    expect(deleteRes.status).toBe(200);
    expect(deleteRes.body).toMatchObject({ deleted: true, id: docId });
    expect(await fs.readdir(tmpDir)).toHaveLength(0);

    const deletedMissing = await request(app).delete(`/api/documents/${docId}`);
    expect(deletedMissing.status).toBe(404);
  });

  it("cleans up stored blob when database insert fails and blocks writes when storage fails", async () => {
    repository.failNextInsert = new Error("DB connection dropped");

    const dbFailRes = await request(app)
      .post("/api/documents")
      .attach("file", Buffer.from("Rollback test content", "utf-8"), {
        filename: "rollback.txt",
        contentType: "text/plain",
      });

    expect(dbFailRes.status).toBe(500);
    expect(dbFailRes.body).toMatchObject({ error: { code: "DOCUMENT_INSERT_FAILED" } });
    // Orphaned blob must have been unlinked immediately
    expect(await fs.readdir(tmpDir)).toHaveLength(0);
    expect(repository.rows.size).toBe(0);

    // Simulate filesystem write failure when storage target is an invalid path (regular file acting as dir)
    const blockingFile = path.join(tmpDir, "not-a-directory");
    await fs.writeFile(blockingFile, "blocker");
    const brokenApp = createApp({
      env: { CORS_ORIGIN: "http://localhost:5173", MAX_UPLOAD_BYTES: 1024 * 64 },
      checkDatabase: () =>
        Promise.resolve({
          connected: true,
          latencyMs: 1,
          pgvector: { installed: true, version: "0.8.7" },
        }),
      authResolver: () =>
        Promise.resolve({
          userId: "user-docs-test",
          userEmail: "docs@tessivra.local",
          userName: "Docs Tester",
          organizationId: "default",
          organizationName: "Test Org",
          organizationSlug: "test-org",
          role: "owner",
          reviewerIdentity: "Docs Tester <docs@tessivra.local>",
        }),
      documentService: new DocumentService({
        repository,
        storage: new LocalFilesystemStorage(blockingFile),
        parseQueue,
        maxUploadBytes: 1024 * 64,
      }),
    });

    const fsFailRes = await request(brokenApp)
      .post("/api/documents")
      .attach("file", Buffer.from("Storage failure content", "utf-8"), {
        filename: "fs-fail.txt",
        contentType: "text/plain",
      });

    expect(fsFailRes.status).toBe(500);
    expect(fsFailRes.body).toMatchObject({ error: { code: "STORAGE_WRITE_FAILED" } });
    expect(repository.rows.size).toBe(0);
  });

  it("rolls back database deletion when filesystem unlink fails", async () => {
    const created = await request(app)
      .post("/api/documents")
      .attach("file", Buffer.from("Preserve row on unlink error", "utf-8"), {
        filename: "preserve.txt",
        contentType: "text/plain",
      });
    expect(created.status).toBe(201);
    const docId = (created.body as { document: { id: string } }).document.id;

    const failingStorage: LocalFilesystemStorage = Object.assign(
      new LocalFilesystemStorage(tmpDir),
      {
        delete: () => Promise.reject(new Error("EACCES permission denied")),
      },
    );
    const deleteFailApp = createApp({
      env: { CORS_ORIGIN: "http://localhost:5173", MAX_UPLOAD_BYTES: 1024 * 64 },
      checkDatabase: () =>
        Promise.resolve({
          connected: true,
          latencyMs: 1,
          pgvector: { installed: true, version: "0.8.7" },
        }),
      authResolver: () =>
        Promise.resolve({
          userId: "user-docs-test",
          userEmail: "docs@tessivra.local",
          userName: "Docs Tester",
          organizationId: "default",
          organizationName: "Test Org",
          organizationSlug: "test-org",
          role: "owner",
          reviewerIdentity: "Docs Tester <docs@tessivra.local>",
        }),
      documentService: new DocumentService({
        repository,
        storage: failingStorage,
        parseQueue,
        maxUploadBytes: 1024 * 64,
      }),
    });

    const delRes = await request(deleteFailApp).delete(`/api/documents/${docId}`);
    expect(delRes.status).toBe(500);
    // Row remains intact because storage failure threw before delete committed
    expect(repository.rows.has(docId)).toBe(true);
  });

  it("blocks path traversal attempts in uploaded filenames and storage keys", async () => {
    for (const maliciousName of [
      "../../etc/passwd.txt",
      "..\\secret.pdf",
      "nested/evil.txt",
      "bad\0name.txt",
    ]) {
      expect(() => sanitizeAndValidateFilename(maliciousName)).toThrow(/invalid path or control/i);
    }

    // Raw HTTP multipart payload carrying '..' directly in filename without superagent path-stripping
    const boundary = "----TessivraBoundary123";
    const rawBody = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="..passwd.txt"',
      "Content-Type: text/plain",
      "",
      "safe text",
      `--${boundary}--`,
      "",
    ].join("\r\n");

    const rawRes = await request(app)
      .post("/api/documents")
      .set("Content-Type", `multipart/form-data; boundary=${boundary}`)
      .send(rawBody);

    expect(rawRes.status).toBe(400);
    expect(rawRes.body).toMatchObject({ error: { code: "INVALID_FILENAME" } });

    expect(() => storage.resolveSafePath("../../escape.txt")).toThrow(
      /Invalid document storage key/,
    );
    expect(() => storage.resolveSafePath("C:\\Windows\\system32\\test.pdf")).toThrow(
      /Invalid document storage key/,
    );
    expect(await fs.readdir(tmpDir)).toHaveLength(0);
  });

  it("queues parsing on upload, supports manual re-parse, and blocks duplicate active re-parse", async () => {
    const uploaded = await request(app)
      .post("/api/documents")
      .attach("file", buildMinimalPdfBuffer(), {
        filename: "refund-policy.pdf",
        contentType: "application/pdf",
      });

    expect(uploaded.status).toBe(201);
    const createdDoc = (
      uploaded.body as { document: { id: string; status: string; parseGeneration: number } }
    ).document;
    expect(createdDoc.status).toBe("queued");
    expect(createdDoc.parseGeneration).toBe(1);
    expect(parseQueue.enqueued).toHaveLength(1);
    expect(parseQueue.enqueued[0]?.documentId).toBe(createdDoc.id);
    expect(parseQueue.enqueued[0]?.jobGeneration).toBe(1);

    // Concurrent re-parse while still queued must return 409 PARSE_ALREADY_IN_PROGRESS
    const blockedReparse = await request(app).post(`/api/documents/${createdDoc.id}/reparse`);
    expect(blockedReparse.status).toBe(409);
    expect(blockedReparse.body).toMatchObject({ error: { code: "PARSE_ALREADY_IN_PROGRESS" } });

    // Once previous attempt completes, manual re-parse increments generation cleanly
    const firstJob = parseQueue.enqueued[0];
    if (!firstJob) {
      throw new Error("Expected initial parse job to be enqueued");
    }
    const attemptId = firstJob.attemptId;
    await repository.claimParseAttempt({
      documentId: createdDoc.id,
      attemptId,
      jobGeneration: 1,
      pgBossJobId: "boss-1",
    });
    await repository.completeParseSuccess({
      documentId: createdDoc.id,
      attemptId,
      jobGeneration: 1,
      parserVersion: "docling-2.156.0",
      doclingStatus: "success",
      pageCount: 1,
      sections: [],
    });

    const reparseRes = await request(app).post(`/api/documents/${createdDoc.id}/reparse`);
    expect(reparseRes.status).toBe(202);
    const reparsedDoc = (
      reparseRes.body as { document: { status: string; parseGeneration: number } }
    ).document;
    expect(reparsedDoc.status).toBe("queued");
    expect(reparsedDoc.parseGeneration).toBe(2);
    expect(parseQueue.enqueued).toHaveLength(2);
    expect(parseQueue.enqueued[1]?.jobGeneration).toBe(2);
  });
});
