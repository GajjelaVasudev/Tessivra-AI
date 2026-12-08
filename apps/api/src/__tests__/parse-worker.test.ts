import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  ParseAttemptRow,
} from "../db/schema.js";
import { DocumentParseWorker } from "../jobs/parse-worker.js";
import { AppError } from "../middleware/error-handler.js";
import {
  DoclingParseError,
  HttpDoclingClient,
  type DoclingParserClient,
} from "../parsing/docling-client.js";
import {
  normalizeParsedSections,
  type NormalizedDocumentSection,
} from "../parsing/normalize-sections.js";
import { LocalFilesystemStorage } from "../storage/local-storage.js";

class InMemoryParseRepo implements DocumentRepository {
  public readonly docs = new Map<string, DocumentRow>();
  public readonly attempts = new Map<string, ParseAttemptRow>();
  public readonly sections = new Map<string, DocumentSectionRow[]>();

  findIdByContentHash(contentHash: string): Promise<string | null> {
    for (const d of this.docs.values()) {
      if (d.contentHash === contentHash) return Promise.resolve(d.id);
    }
    return Promise.resolve(null);
  }

  createAndQueueParse(
    input: CreateDocumentRecordInput,
  ): Promise<{ document: DocumentRow; parseAttempt: ParseAttemptRow }> {
    const now = new Date();
    const document: DocumentRow = {
      id: crypto.randomUUID(),
      organizationId: "default",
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
      documentId: document.id,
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
    this.docs.set(document.id, document);
    this.attempts.set(parseAttempt.id, parseAttempt);
    return Promise.resolve({ document, parseAttempt });
  }

  requestReparse(
    id: string,
  ): Promise<{ document: DocumentRow; parseAttempt: ParseAttemptRow } | null> {
    const doc = this.docs.get(id);
    if (!doc) return Promise.resolve(null);
    const active = [...this.attempts.values()].find(
      (a) =>
        a.documentId === id &&
        (a.executionStatus === "queued" || a.executionStatus === "processing"),
    );
    if (active) {
      return Promise.reject(new AppError(409, "PARSE_ALREADY_IN_PROGRESS", "Already in progress"));
    }
    const nextGen = doc.parseGeneration + 1;
    const now = new Date();
    const updatedDoc: DocumentRow = {
      ...doc,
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
    this.docs.set(id, updatedDoc);
    this.attempts.set(parseAttempt.id, parseAttempt);
    return Promise.resolve({ document: updatedDoc, parseAttempt });
  }

  recordBossJobId(attemptId: string, pgBossJobId: string): Promise<void> {
    const attempt = this.attempts.get(attemptId);
    if (attempt) this.attempts.set(attemptId, { ...attempt, pgBossJobId });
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
    const doc = this.docs.get(input.documentId);
    const attempt = this.attempts.get(input.attemptId);
    if (!doc || !attempt) return Promise.resolve({ claimed: false, reason: "missing" });
    if (doc.parseGeneration !== input.jobGeneration) {
      if (attempt.executionStatus === "queued" || attempt.executionStatus === "processing") {
        this.attempts.set(attempt.id, {
          ...attempt,
          executionStatus: "superseded",
          completedAt: new Date(),
        });
      }
      return Promise.resolve({ claimed: false, reason: "stale_generation" });
    }
    if (attempt.executionStatus !== "queued" && attempt.executionStatus !== "processing") {
      return Promise.resolve({ claimed: false, reason: "terminal" });
    }
    const attemptNumber = attempt.startedAt ? attempt.attemptNumber + 1 : attempt.attemptNumber;
    const now = new Date();
    this.attempts.set(attempt.id, {
      ...attempt,
      attemptNumber,
      executionStatus: "processing",
      startedAt: attempt.startedAt ?? now,
      pgBossJobId: input.pgBossJobId ?? attempt.pgBossJobId,
    });
    this.docs.set(doc.id, { ...doc, status: "processing", updatedAt: now });
    return Promise.resolve({
      claimed: true,
      storageKey: doc.storageKey,
      filename: doc.filename,
      mimeType: doc.mimeType as DocumentMimeType,
      attemptNumber,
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
    const doc = this.docs.get(input.documentId);
    const attempt = this.attempts.get(input.attemptId);
    if (!doc || !attempt || doc.parseGeneration !== input.jobGeneration) {
      return Promise.resolve({ published: false });
    }
    const now = new Date();
    for (const [k, a] of this.attempts.entries()) {
      if (a.documentId === input.documentId && a.isPublished) {
        this.attempts.set(k, { ...a, isPublished: false });
      }
    }
    // Idempotent insert by (attemptId, ordinal)
    const existing = this.sections.get(attempt.id) ?? [];
    if (existing.length === 0) {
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
    }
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
    this.docs.set(doc.id, {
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
    const doc = this.docs.get(input.documentId);
    const attempt = this.attempts.get(input.attemptId);
    if (doc && attempt && doc.parseGeneration === input.jobGeneration) {
      this.attempts.set(attempt.id, {
        ...attempt,
        executionStatus: "queued",
        errorCode: input.errorCode,
        errorMessage: input.errorMessage,
      });
      this.docs.set(doc.id, { ...doc, status: "queued", updatedAt: new Date() });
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
    const doc = this.docs.get(input.documentId);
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
      // Active parse attempt ID intentionally preserved
      this.docs.set(doc.id, { ...doc, status: "failed", updatedAt: now });
    }
    return Promise.resolve();
  }

  findAll(_filter?: { status?: DocumentStatus }): Promise<DocumentWithLatestAttempt[]> {
    return Promise.resolve([]);
  }

  findById(id: string): Promise<DocumentDetailRecord | null> {
    const doc = this.docs.get(id);
    if (!doc) return Promise.resolve(null);
    const attempts = [...this.attempts.values()]
      .filter((a) => a.documentId === id)
      .sort((a, b) => b.jobGeneration - a.jobGeneration);
    return Promise.resolve({
      document: doc,
      latestAttempt: attempts[0] ?? null,
      publishedAttempt: doc.activeParseAttemptId
        ? (attempts.find((a) => a.id === doc.activeParseAttemptId) ?? null)
        : null,
      sections: doc.activeParseAttemptId ? (this.sections.get(doc.activeParseAttemptId) ?? []) : [],
    });
  }

  linkAsNewVersion(): Promise<DocumentDetailRecord | null> {
    return Promise.resolve(null);
  }

  listLogicalDocuments(): Promise<LogicalDocumentGroup[]> {
    return Promise.resolve([]);
  }

  deleteWithStorageRollback(): Promise<string | null> {
    return Promise.resolve(null);
  }
}

describe("Docling normalization, HTTP client, and parse worker invariants", () => {
  let tmpDir: string;
  let storage: LocalFilesystemStorage;
  let repo: InMemoryParseRepo;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tessivra-worker-"));
    storage = new LocalFilesystemStorage(tmpDir);
    repo = new InMemoryParseRepo();
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("normalizes PDF bbox anchors vs DOCX/TXT structured anchors without inventing page numbers", () => {
    const normalized = normalizeParsedSections([
      {
        ordinal: 0,
        heading: "Refund Policy",
        headingLevel: 1,
        sectionPath: ["Refund Policy"],
        content: "  Refunds allowed within 7 days.\r\n",
        pageNo: 1,
        anchor: {
          kind: "pdf_bbox",
          pageNo: 1,
          bbox: { l: 72, t: 720, r: 480, b: 680, coordOrigin: "BOTTOMLEFT" },
          charspan: [0, 30],
          doclingItemRef: "#/texts/1",
          sectionPath: ["Refund Policy"],
        },
      },
      {
        ordinal: 1,
        heading: "Support SOP",
        headingLevel: 2,
        sectionPath: ["Support SOP", "Escalation"],
        content: "Escalate billing issues after day 7.",
        pageNo: null,
        anchor: {
          kind: "structured_node",
          sectionPath: ["Support SOP", "Escalation"],
          itemType: "section",
          doclingItemRef: "#/groups/2",
        },
      },
    ]);

    expect(normalized).toHaveLength(2);
    expect(normalized[0]?.pageNo).toBe(1);
    expect(normalized[0]?.anchor.kind).toBe("pdf_bbox");
    expect(normalized[0]?.content).toBe("Refunds allowed within 7 days.");
    expect(normalized[1]?.pageNo).toBeNull();
    expect(normalized[1]?.anchor).toEqual({
      kind: "structured_node",
      sectionPath: ["Support SOP", "Escalation"],
      itemType: "section",
      doclingItemRef: "#/groups/2",
    });
  });

  it("sends Authorization bearer token and classifies retryable vs non-retryable sidecar errors", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "EMPTY_DOCUMENT", message: "No readable text" }), {
          status: 422,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "OVERLOADED", message: "Busy" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ bad: "payload" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const client = new HttpDoclingClient({
      baseUrl: "http://127.0.0.1:8001",
      internalToken: "super-secret-internal-token",
      timeoutMs: 5000,
      fetchImpl: fetchMock,
    });

    await expect(
      client.parseDocument({
        filename: "empty.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("%PDF-1.4\n%%EOF"),
      }),
    ).rejects.toMatchObject({
      code: "EMPTY_DOCUMENT",
      retryable: false,
      statusCode: 422,
    });

    const authHeader = (fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>)
      .Authorization;
    expect(authHeader).toBe("Bearer super-secret-internal-token");

    await expect(
      client.parseDocument({
        filename: "retry.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("hello"),
      }),
    ).rejects.toMatchObject({
      code: "OVERLOADED",
      retryable: true,
      statusCode: 503,
    });

    await expect(
      client.parseDocument({
        filename: "bad-schema.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("hello"),
      }),
    ).rejects.toMatchObject({
      code: "DOCLING_RESPONSE_SCHEMA_ERROR",
      retryable: false,
    });
  });

  it("handles duplicate deliveries idempotently and preserves prior successful sections on failed re-parse", async () => {
    const storageKey = `${crypto.randomUUID()}.txt`;
    const fileBuf = Buffer.from("Refund Policy\n\nRefunds within 7 days.\n");
    await storage.put(storageKey, fileBuf);

    const { document, parseAttempt: attempt1 } = await repo.createAndQueueParse({
      organizationId: "default",
      filename: "refund.txt",
      mimeType: "text/plain",
      sizeBytes: fileBuf.length,
      storageKey,
      contentHash: crypto.createHash("sha256").update(fileBuf).digest("hex"),
    });

    const parseMock = vi.fn<DoclingParserClient["parseDocument"]>().mockResolvedValue({
      parserVersion: "docling-2.156.0",
      doclingStatus: "success",
      pageCount: null,
      warnings: [],
      sections: [
        {
          ordinal: 0,
          heading: "Refund Policy",
          headingLevel: 1,
          sectionPath: ["Refund Policy"],
          content: "Refunds within 7 days.",
          pageNo: null,
          anchor: {
            kind: "structured_node",
            sectionPath: ["Refund Policy"],
            itemType: "section",
            doclingItemRef: "#/texts/0",
          },
        },
      ],
    });

    const worker = new DocumentParseWorker({
      repository: repo,
      storage,
      doclingClient: { parseDocument: parseMock },
    });

    await worker.processJob({
      jobId: "boss-1",
      rawPayload: { documentId: document.id, attemptId: attempt1.id, jobGeneration: 1 },
      retryCount: 0,
    });

    // Duplicate delivery of identical job must NOT re-call Docling or duplicate sections
    await worker.processJob({
      jobId: "boss-1",
      rawPayload: { documentId: document.id, attemptId: attempt1.id, jobGeneration: 1 },
      retryCount: 1,
    });

    expect(parseMock).toHaveBeenCalledTimes(1);
    const afterFirst = await repo.findById(document.id);
    expect(afterFirst?.document.status).toBe("parsed");
    expect(afterFirst?.sections).toHaveLength(1);

    // Queue re-parse (generation 2), then simulate transient failure -> retryable rethrow
    const reparse = await repo.requestReparse(document.id);
    if (!reparse) {
      throw new Error("Expected re-parse attempt to be created");
    }
    const attempt2 = reparse.parseAttempt;

    parseMock.mockRejectedValueOnce(
      new DoclingParseError({
        code: "DOCLING_TIMEOUT",
        message: "Timed out",
        retryable: true,
      }),
    );

    await expect(
      worker.processJob({
        jobId: "boss-2",
        rawPayload: { documentId: document.id, attemptId: attempt2.id, jobGeneration: 2 },
        retryCount: 0,
      }),
    ).rejects.toThrow("Timed out");

    const duringRetry = await repo.findById(document.id);
    expect(duringRetry?.document.status).toBe("queued");

    // Final non-retryable failure on retry -> marks failed while keeping attempt1 sections and original file
    parseMock.mockRejectedValueOnce(
      new DoclingParseError({
        code: "DOCLING_PARSE_FAILED",
        message: "Corrupt stream",
        retryable: false,
      }),
    );

    await worker.processJob({
      jobId: "boss-2",
      rawPayload: { documentId: document.id, attemptId: attempt2.id, jobGeneration: 2 },
      retryCount: 2,
    });

    const afterFailedReparse = await repo.findById(document.id);
    expect(afterFailedReparse?.document.status).toBe("failed");
    expect(afterFailedReparse?.latestAttempt?.errorCode).toBe("DOCLING_PARSE_FAILED");
    expect(afterFailedReparse?.publishedAttempt?.id).toBe(attempt1.id);
    expect(afterFailedReparse?.sections).toHaveLength(1);
    expect(afterFailedReparse?.sections[0]?.content).toBe("Refunds within 7 days.");
    expect(await storage.exists(storageKey)).toBe(true);
  });
});
