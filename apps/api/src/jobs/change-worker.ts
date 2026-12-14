import type { PgBoss } from "pg-boss";
import { z } from "zod";
import { AiExtractionError, type AiErrorCategory } from "../ai/gemini-extractor.js";
import type { ChangeAnalysisRepository } from "../db/change-repository.js";
import type { DetectedClaimChange, PolicyChangeDetector } from "../impact/change-detector.js";
import { analyzeOrganizationalImpact } from "../impact/impact-analyzer.js";
import {
  detectActiveContradictions,
  type ContradictionPairResult,
} from "../knowledge/contradiction-detector.js";
import {
  ANALYZE_JOB_RETRY_LIMIT,
  ANALYZE_QUEUE_NAME,
  type ChangeAnalysisJobPayload,
} from "./change-queue.js";

const ChangeAnalysisJobPayloadSchema = z.object({
  analysisId: z.uuid(),
  organizationId: z.string().trim().min(1).optional(),
  previousDocumentId: z.uuid(),
  newDocumentId: z.uuid(),
  analysisGeneration: z.number().int().min(1),
});

export interface ChangeAnalysisPublishedEvent {
  analysisId: string;
  organizationId: string;
  previousDocumentId: string;
  previousDocumentVersionNumber: number;
  newDocumentId: string;
  newDocumentVersionNumber: number;
  changes: DetectedClaimChange[];
  contradictions: ContradictionPairResult[];
}

export interface ChangeAnalysisWorkerDependencies {
  repository: ChangeAnalysisRepository;
  changeDetector: PolicyChangeDetector;
  retryLimit?: number;
  runInOrgScope?: (
    input: { documentId: string; organizationId?: string },
    fn: () => Promise<void>,
  ) => Promise<void>;
  onAnalysisPublished?: (event: ChangeAnalysisPublishedEvent) => Promise<unknown>;
}

export class PolicyChangeAnalysisWorker {
  private readonly repository: ChangeAnalysisRepository;
  private readonly changeDetector: PolicyChangeDetector;
  private readonly retryLimit: number;
  private readonly runInOrgScope:
    | ((
        input: { documentId: string; organizationId?: string },
        fn: () => Promise<void>,
      ) => Promise<void>)
    | undefined;
  private readonly onAnalysisPublished?: (event: ChangeAnalysisPublishedEvent) => Promise<unknown>;

  constructor({
    repository,
    changeDetector,
    retryLimit = ANALYZE_JOB_RETRY_LIMIT,
    runInOrgScope,
    onAnalysisPublished,
  }: ChangeAnalysisWorkerDependencies) {
    this.repository = repository;
    this.changeDetector = changeDetector;
    this.retryLimit = retryLimit;
    this.runInOrgScope = runInOrgScope;
    this.onAnalysisPublished = onAnalysisPublished;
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

    const execute = async (): Promise<void> => {
      const claim = await this.repository.claimAnalysisRun({
        analysisId: payload.analysisId,
        analysisGeneration: payload.analysisGeneration,
        pgBossJobId: input.jobId,
      });

      if (!claim.claimed) {
        if (claim.reason === "analysis_not_found" && input.retryCount < this.retryLimit) {
          throw new Error(
            `Policy change analysis ${payload.analysisId} is not yet visible for claiming (retrying)`,
          );
        }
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
          previousClaims: claim.previousClaims,
          newClaims: claim.newClaims,
          knowledgeGraph: claim.knowledgeGraph,
          analysisGeneration: payload.analysisGeneration,
        });

        const supersededIds = new Set(
          detected.changes
            .filter(
              (ch) =>
                Boolean(ch.previousClaimId) &&
                (ch.changeType === "modified" || ch.changeType === "removed"),
            )
            .map((ch) => ch.previousClaimId as string),
        );
        const contradictions = detectActiveContradictions({
          claims: [
            ...claim.newClaims.map((c) => ({
              ...c,
              documentVersionNumber: claim.newDocument.versionNumber,
              sourceClassification: claim.newSource?.statusClassification ?? null,
              sourceSyncState: claim.newSource?.syncState ?? null,
            })),
            ...claim.candidateDocuments.flatMap((doc) =>
              doc.claims.map((c) => ({
                ...c,
                documentVersionNumber: doc.document.versionNumber,
                sourceClassification: doc.sourceProvenance?.statusClassification ?? null,
                sourceSyncState: doc.sourceProvenance?.syncState ?? null,
              })),
            ),
          ],
          supersededClaimIds: supersededIds,
        });

        const completion = await this.repository.completeAnalysisSuccess({
          analysisId: payload.analysisId,
          analysisGeneration: payload.analysisGeneration,
          changes: detected.changes,
          unchangedCount: detected.unchangedCount,
          contradictionsCount: contradictions.length,
          supersessionsCount: supersededIds.size,
          findings,
          usageRecords: detected.usageRecords,
        });

        if (completion.published && this.onAnalysisPublished) {
          await this.onAnalysisPublished({
            analysisId: payload.analysisId,
            organizationId: claim.newDocument.organizationId,
            previousDocumentId: claim.previousDocument.id,
            previousDocumentVersionNumber: claim.previousDocument.versionNumber,
            newDocumentId: claim.newDocument.id,
            newDocumentVersionNumber: claim.newDocument.versionNumber,
            changes: detected.changes,
            contradictions,
          });
        }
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
    };

    if (this.runInOrgScope) {
      await this.runInOrgScope(
        {
          documentId: payload.newDocumentId,
          ...(payload.organizationId ? { organizationId: payload.organizationId } : {}),
        },
        execute,
      );
      return;
    }
    await execute();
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
