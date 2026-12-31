import type { PgBoss } from "pg-boss";
import { z } from "zod";
import {
  AiExtractionError,
  FailedExtractionWithUsageError,
  type AiErrorCategory,
  type KnowledgeExtractor,
  type SectionExtractionOutcomeDraft,
  type UsageTelemetryDraft,
} from "../ai/gemini-extractor.js";
import type { ExtractionRepository } from "../db/extraction-repository.js";
import { verifyAndGroundClaims } from "../extraction/evidence-validator.js";
import { AppError } from "../middleware/error-handler.js";
import { computeSectionCoverageBreakdown } from "../services/extraction-service.js";
import {
  EXTRACT_JOB_RETRY_LIMIT,
  getExtractQueueName,
  type ExtractJobPayload,
} from "./extract-queue.js";

const ExtractJobPayloadSchema = z.object({
  documentId: z.uuid(),
  organizationId: z.string().trim().min(1).optional(),
  runId: z.uuid(),
  jobGeneration: z.number().int().min(1),
  aiMode: z.enum(["mock", "disabled", "live"]).optional(),
});

export function summarizeSectionCoverageCounts(
  totalSectionsCount: number,
  outcomes: SectionExtractionOutcomeDraft[],
): {
  totalSectionsCount: number;
  evaluatedSectionsCount: number;
  failedSectionsCount: number;
  skippedSectionsCount: number;
} {
  const breakdown = computeSectionCoverageBreakdown(outcomes, totalSectionsCount);
  return {
    totalSectionsCount: breakdown.totalSectionsCount,
    evaluatedSectionsCount: breakdown.evaluatedSectionsCount,
    failedSectionsCount: breakdown.failedSectionsCount,
    skippedSectionsCount: breakdown.skippedSectionsCount,
  };
}

export interface ExtractWorkerDependencies {
  repository: ExtractionRepository;
  extractor: KnowledgeExtractor;
  retryLimit?: number;
  runInOrgScope?: (
    input: { documentId: string; organizationId?: string },
    fn: () => Promise<void>,
  ) => Promise<void>;
  onExtractionPublished?: (input: { documentId: string; runId: string }) => Promise<unknown>;
}

export class DocumentExtractionWorker {
  private readonly repository: ExtractionRepository;
  private readonly extractor: KnowledgeExtractor;
  private readonly retryLimit: number;
  private readonly runInOrgScope:
    | ((
        input: { documentId: string; organizationId?: string },
        fn: () => Promise<void>,
      ) => Promise<void>)
    | undefined;
  private readonly onExtractionPublished?: (input: {
    documentId: string;
    runId: string;
  }) => Promise<unknown>;

  constructor({
    repository,
    extractor,
    retryLimit = EXTRACT_JOB_RETRY_LIMIT,
    runInOrgScope,
    onExtractionPublished,
  }: ExtractWorkerDependencies) {
    this.repository = repository;
    this.extractor = extractor;
    this.retryLimit = retryLimit;
    this.runInOrgScope = runInOrgScope;
    this.onExtractionPublished = onExtractionPublished;
  }

  async processJob(input: {
    jobId: string | null;
    rawPayload: unknown;
    retryCount: number;
  }): Promise<void> {
    const parsedPayload = ExtractJobPayloadSchema.safeParse(input.rawPayload);
    if (!parsedPayload.success) {
      throw new Error("Invalid extraction job payload received from queue");
    }
    const payload: ExtractJobPayload = parsedPayload.data;

    const execute = async (): Promise<void> => {
      const claimResult = await this.repository.claimExtractionRun({
        documentId: payload.documentId,
        runId: payload.runId,
        jobGeneration: payload.jobGeneration,
        pgBossJobId: input.jobId,
        expectedAiMode: this.extractor.mode,
      });

      if (!claimResult.claimed) {
        return;
      }

      try {
        const batchResult = await this.extractor.extractClaims({
          documentId: claimResult.documentId,
          filename: claimResult.filename,
          sections: claimResult.sections,
        });

        const validation = verifyAndGroundClaims(batchResult.candidates, claimResult.sections, {
          documentCategory: batchResult.classification.documentCategory,
        });

        const sectionCounts = summarizeSectionCoverageCounts(
          claimResult.sections.length,
          batchResult.sectionOutcomes,
        );

        const completion = await this.repository.completeExtractionSuccess({
          documentId: payload.documentId,
          runId: payload.runId,
          jobGeneration: payload.jobGeneration,
          classification: batchResult.classification,
          verifiedClaims: validation.verifiedClaims,
          flaggedCount: validation.flaggedCount,
          rejectedCount: validation.rejectedClaims.length,
          rejectedCandidates: validation.rejectedClaims,
          usageRecords: batchResult.usageRecords,
          sectionOutcomes: batchResult.sectionOutcomes,
          sectionCounts,
        });

        if (completion.published && this.onExtractionPublished) {
          try {
            await this.onExtractionPublished({
              documentId: payload.documentId,
              runId: payload.runId,
            });
          } catch (syncErr: unknown) {
            const msg =
              syncErr instanceof Error ? syncErr.message : "Post-extraction knowledge sync error";
            console.warn(`[tessivra-api] Post-extraction knowledge sync note: ${msg}`);
          }
        }
      } catch (err: unknown) {
        const failure = classifyExtractionFailure(err, this.extractor);
        const failureCounts =
          failure.sectionOutcomes.length > 0
            ? summarizeSectionCoverageCounts(claimResult.sections.length, failure.sectionOutcomes)
            : undefined;

        if (failure.retryable && input.retryCount < this.retryLimit) {
          await this.repository.completeExtractionRetryWait({
            documentId: payload.documentId,
            runId: payload.runId,
            jobGeneration: payload.jobGeneration,
            errorCode: failure.code,
            errorCategory: failure.category,
            errorMessage: failure.message,
            usageRecords: failure.usageRecords,
          });
          throw err;
        }

        await this.repository.completeExtractionFailure({
          documentId: payload.documentId,
          runId: payload.runId,
          jobGeneration: payload.jobGeneration,
          errorCode: failure.code,
          errorCategory: failure.category,
          errorMessage: failure.message,
          usageRecords: failure.usageRecords,
          sectionOutcomes: failure.sectionOutcomes,
          sectionCounts: failureCounts,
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
    const queueName = getExtractQueueName(this.extractor.mode);
    return boss.work<ExtractJobPayload>(
      queueName,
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

function classifyExtractionFailure(
  err: unknown,
  extractor: KnowledgeExtractor,
): {
  code: string;
  category: AiErrorCategory;
  message: string;
  retryable: boolean;
  usageRecords: UsageTelemetryDraft[];
  sectionOutcomes: SectionExtractionOutcomeDraft[];
} {
  if (err instanceof FailedExtractionWithUsageError) {
    return {
      code: err.code,
      category: err.category,
      message: err.message,
      retryable: err.retryable,
      usageRecords: err.usageRecords,
      sectionOutcomes: err.sectionOutcomes,
    };
  }

  if (err instanceof AiExtractionError) {
    const blockedRecord: UsageTelemetryDraft[] =
      err.category === "disabled"
        ? [
            {
              provider: extractor.mode === "live" ? "google-gemini" : "gemini-mock",
              aiMode: extractor.mode,
              modelName: extractor.modelName,
              sectionBatchIndex: 0,
              inputTokens: null,
              outputTokens: null,
              totalTokens: null,
              estimatedInputTokens: null,
              estimatedOutputTokens: null,
              usageSource: "unavailable",
              estimatedCostUsd: null,
              costBasis: "not_available",
              requestStatus: "blocked",
              errorCategory: "disabled",
              errorMessage: err.message,
            },
          ]
        : [];
    return {
      code: err.code,
      category: err.category,
      message: err.message,
      retryable: err.retryable,
      usageRecords: blockedRecord,
      sectionOutcomes: [],
    };
  }

  if (err instanceof AppError) {
    return {
      code: err.code,
      category: "validation",
      message: err.message,
      retryable: false,
      usageRecords: [],
      sectionOutcomes: [],
    };
  }

  return {
    code: "EXTRACTION_WORKER_ERROR",
    category: "internal",
    message: err instanceof Error ? err.message : "Unexpected extraction error",
    retryable: false,
    usageRecords: [],
    sectionOutcomes: [],
  };
}
