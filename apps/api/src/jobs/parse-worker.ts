import type { PgBoss } from "pg-boss";
import { z } from "zod";
import type { DocumentRepository } from "../db/document-repository.js";
import { AppError } from "../middleware/error-handler.js";
import { DoclingParseError, type DoclingParserClient } from "../parsing/docling-client.js";
import { normalizeParsedSections } from "../parsing/normalize-sections.js";
import type { DocumentStorage } from "../storage/local-storage.js";
import { PARSE_JOB_RETRY_LIMIT, PARSE_QUEUE_NAME, type ParseJobPayload } from "./parse-queue.js";

const ParseJobPayloadSchema = z.object({
  documentId: z.uuid(),
  organizationId: z.string().trim().min(1).optional(),
  attemptId: z.uuid(),
  jobGeneration: z.number().int().min(1),
});

export interface ParseWorkerDependencies {
  repository: DocumentRepository;
  storage: DocumentStorage;
  doclingClient: DoclingParserClient;
  retryLimit?: number;
  runInOrgScope?: (
    input: { documentId: string; organizationId?: string },
    fn: () => Promise<void>,
  ) => Promise<void>;
  onParsePublished?: (documentId: string) => Promise<void>;
}

export class DocumentParseWorker {
  private readonly repository: DocumentRepository;
  private readonly storage: DocumentStorage;
  private readonly doclingClient: DoclingParserClient;
  private readonly retryLimit: number;
  private readonly runInOrgScope:
    | ((
        input: { documentId: string; organizationId?: string },
        fn: () => Promise<void>,
      ) => Promise<void>)
    | undefined;
  private readonly onParsePublished: ((documentId: string) => Promise<void>) | undefined;

  constructor({
    repository,
    storage,
    doclingClient,
    retryLimit = PARSE_JOB_RETRY_LIMIT,
    runInOrgScope,
    onParsePublished,
  }: ParseWorkerDependencies) {
    this.repository = repository;
    this.storage = storage;
    this.doclingClient = doclingClient;
    this.retryLimit = retryLimit;
    this.runInOrgScope = runInOrgScope;
    this.onParsePublished = onParsePublished;
  }

  async processJob(input: {
    jobId: string | null;
    rawPayload: unknown;
    retryCount: number;
  }): Promise<void> {
    const parsedPayload = ParseJobPayloadSchema.safeParse(input.rawPayload);
    if (!parsedPayload.success) {
      throw new Error("Invalid parse job payload received from queue");
    }
    const payload: ParseJobPayload = parsedPayload.data;

    const execute = async (): Promise<void> => {
      const claim = await this.repository.claimParseAttempt({
        documentId: payload.documentId,
        attemptId: payload.attemptId,
        jobGeneration: payload.jobGeneration,
        pgBossJobId: input.jobId,
      });

      if (!claim.claimed) {
        return;
      }

      try {
        const fileBuffer = await this.storage.get(claim.storageKey);
        const parsed = await this.doclingClient.parseDocument({
          filename: claim.filename,
          mimeType: claim.mimeType,
          buffer: fileBuffer,
        });

        const sections = normalizeParsedSections(parsed.sections);
        if (sections.length === 0) {
          throw new DoclingParseError({
            code: "EMPTY_DOCUMENT",
            message: "Docling produced no readable text sections for this document",
            retryable: false,
          });
        }

        const derivedPageCoverage =
          parsed.pageCoverage ??
          (parsed.pageCount !== null && parsed.pageCount > 0
            ? (() => {
                const covered = new Set<number>();
                const totalPageCount = parsed.pageCount;
                for (const sec of sections) {
                  if (sec.pageNo !== null) {
                    const rawEnd = sec.pageEnd ?? sec.pageNo;
                    const end = rawEnd >= sec.pageNo ? rawEnd : sec.pageNo;
                    for (let p = sec.pageNo; p <= end && p <= totalPageCount; p += 1) {
                      covered.add(p);
                    }
                  }
                }
                const parsedPages = Array.from(covered).sort((a, b) => a - b);
                const failedPages: number[] = [];
                for (let p = 1; p <= parsed.pageCount; p += 1) {
                  if (!covered.has(p)) {
                    failedPages.push(p);
                  }
                }
                return {
                  totalPages: parsed.pageCount,
                  parsedPages,
                  failedPages,
                  coverageRatio: Number((parsedPages.length / parsed.pageCount).toFixed(4)),
                };
              })()
            : null);

        const effectiveDoclingStatus: "success" | "partial_success" =
          parsed.doclingStatus === "partial_success" ||
          (derivedPageCoverage !== null &&
            (derivedPageCoverage.failedPages.length > 0 ||
              derivedPageCoverage.parsedPages.length < derivedPageCoverage.totalPages))
            ? "partial_success"
            : "success";

        const completed = await this.repository.completeParseSuccess({
          documentId: payload.documentId,
          attemptId: payload.attemptId,
          jobGeneration: payload.jobGeneration,
          parserVersion: parsed.parserVersion,
          doclingStatus: effectiveDoclingStatus,
          pageCount: parsed.pageCount,
          pageCoverage: derivedPageCoverage,
          sections,
        });

        if (completed.published && this.onParsePublished) {
          await this.onParsePublished(payload.documentId);
        }
      } catch (err: unknown) {
        const failure = classifyParseFailure(err);

        if (failure.retryable && input.retryCount < this.retryLimit) {
          await this.repository.completeParseRetryWait({
            documentId: payload.documentId,
            attemptId: payload.attemptId,
            jobGeneration: payload.jobGeneration,
            errorCode: failure.code,
            errorMessage: failure.message,
          });
          throw err;
        }

        await this.repository.completeParseFailure({
          documentId: payload.documentId,
          attemptId: payload.attemptId,
          jobGeneration: payload.jobGeneration,
          errorCode: failure.code,
          errorMessage: failure.message,
        });
      }
    };

    if (this.runInOrgScope) {
      await this.runInOrgScope(
        {
          documentId: payload.documentId,
          ...(payload.organizationId ? { organizationId: payload.organizationId } : {}),
        },
        execute,
      );
      return;
    }
    await execute();
  }

  async registerWithBoss(boss: PgBoss): Promise<string> {
    return boss.work<ParseJobPayload>(
      PARSE_QUEUE_NAME,
      { batchSize: 1, pollingIntervalSeconds: 1 },
      async (jobs) => {
        for (const job of jobs) {
          await this.processJob({
            jobId: job.id,
            rawPayload: job.data,
            retryCount: job.retryCount,
          });
        }
      },
    );
  }
}

function classifyParseFailure(err: unknown): {
  code: string;
  message: string;
  retryable: boolean;
} {
  if (err instanceof DoclingParseError) {
    return {
      code: err.code,
      message: err.message,
      retryable: err.retryable,
    };
  }
  if (err instanceof AppError) {
    return {
      code: err.code,
      message: err.message,
      retryable: false,
    };
  }
  const message = err instanceof Error ? err.message : "Unexpected parsing error";
  return {
    code: "PARSE_WORKER_ERROR",
    message,
    retryable: false,
  };
}
