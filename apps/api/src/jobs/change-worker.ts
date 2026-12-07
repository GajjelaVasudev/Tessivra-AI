import type { PgBoss } from "pg-boss";
import { z } from "zod";
import { AiExtractionError, type AiErrorCategory } from "../ai/gemini-extractor.js";
import type { ChangeAnalysisRepository } from "../db/change-repository.js";
import type { PolicyChangeDetector } from "../impact/change-detector.js";
import { analyzeOrganizationalImpact } from "../impact/impact-analyzer.js";
import {
  ANALYZE_JOB_RETRY_LIMIT,
  ANALYZE_QUEUE_NAME,
  type ChangeAnalysisJobPayload,
} from "./change-queue.js";

const ChangeAnalysisJobPayloadSchema = z.object({
  analysisId: z.uuid(),
  previousDocumentId: z.uuid(),
  newDocumentId: z.uuid(),
  analysisGeneration: z.number().int().min(1),
});

export interface ChangeAnalysisWorkerDependencies {
  repository: ChangeAnalysisRepository;
  changeDetector: PolicyChangeDetector;
  retryLimit?: number;
}

export class PolicyChangeAnalysisWorker {
  private readonly repository: ChangeAnalysisRepository;
  private readonly changeDetector: PolicyChangeDetector;
  private readonly retryLimit: number;

  constructor({
    repository,
    changeDetector,
    retryLimit = ANALYZE_JOB_RETRY_LIMIT,
  }: ChangeAnalysisWorkerDependencies) {
    this.repository = repository;
    this.changeDetector = changeDetector;
    this.retryLimit = retryLimit;
  }

  async processJob(input: {
    jobId: string | null;
    rawPayload: unknown;
    retryCount: number;
  }): Promise<void> {
    const parsed = ChangeAnalysisJobPayloadSchema.safeParse(input.rawPayload);
    if (!parsed.success) {
      throw new Error("Invalid policy change analysis job payload received from queue");
    }
    const payload: ChangeAnalysisJobPayload = parsed.data;

    const claim = await this.repository.claimAnalysisRun({
      analysisId: payload.analysisId,
      analysisGeneration: payload.analysisGeneration,
      pgBossJobId: input.jobId,
    });

    if (!claim.claimed) {
      return;
    }

    try {
      const detected = await this.changeDetector.detectChanges({
        previousClaims: claim.previousClaims,
        newClaims: claim.newClaims,
      });

      const findings = analyzeOrganizationalImpact({
        changes: detected.changes,
        candidateDocuments: claim.candidateDocuments,
      });

      await this.repository.completeAnalysisSuccess({
        analysisId: payload.analysisId,
        analysisGeneration: payload.analysisGeneration,
        changes: detected.changes,
        findings,
        usageRecords: detected.usageRecords,
      });
    } catch (err: unknown) {
      const failure = classifyFailure(err);

      if (failure.retryable && input.retryCount < this.retryLimit) {
        await this.repository.completeAnalysisRetryWait({
          analysisId: payload.analysisId,
          analysisGeneration: payload.analysisGeneration,
          errorCode: failure.code,
          errorCategory: failure.category,
          errorMessage: failure.message,
          usageRecords: [],
        });
        throw err;
      }

      await this.repository.completeAnalysisFailure({
        analysisId: payload.analysisId,
        analysisGeneration: payload.analysisGeneration,
        errorCode: failure.code,
        errorCategory: failure.category,
        errorMessage: failure.message,
        usageRecords: [],
      });
    }
  }

  async registerWithBoss(boss: PgBoss): Promise<string> {
    return boss.work<ChangeAnalysisJobPayload>(
      ANALYZE_QUEUE_NAME,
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

function classifyFailure(err: unknown): {
  code: string;
  category: AiErrorCategory;
  message: string;
  retryable: boolean;
} {
  if (err instanceof AiExtractionError) {
    return {
      code: err.code,
      category: err.category,
      message: err.message,
      retryable: err.retryable,
    };
  }
  return {
    code: "CHANGE_ANALYSIS_ERROR",
    category: "internal",
    message: err instanceof Error ? err.message : "Unexpected change analysis failure",
    retryable: false,
  };
}
