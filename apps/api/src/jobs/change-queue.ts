import type { PgBoss } from "pg-boss";

export const ANALYZE_QUEUE_NAME = "analyze.policy-change";
export const ANALYZE_JOB_RETRY_LIMIT = 2;

export interface ChangeAnalysisJobPayload {
  analysisId: string;
  organizationId?: string;
  previousDocumentId: string;
  newDocumentId: string;
  analysisGeneration: number;
}

export interface ChangeAnalysisQueue {
  enqueue(payload: ChangeAnalysisJobPayload): Promise<string | null>;
}

export function buildAnalyzeSingletonKey(
  previousDocumentId: string,
  newDocumentId: string,
  analysisGeneration: number,
): string {
  return `analyze:${previousDocumentId}:${newDocumentId}:gen:${String(analysisGeneration)}`;
}

export class PgBossChangeAnalysisQueue implements ChangeAnalysisQueue {
  private readonly boss: PgBoss;

  constructor(boss: PgBoss) {
    this.boss = boss;
  }

  async ensureQueue(): Promise<void> {
    await this.boss.createQueue(ANALYZE_QUEUE_NAME, {
      retryLimit: ANALYZE_JOB_RETRY_LIMIT,
      retryDelay: 3,
      retryBackoff: true,
      expireInSeconds: 300,
    });
  }

  async enqueue(payload: ChangeAnalysisJobPayload): Promise<string | null> {
    return this.boss.send(ANALYZE_QUEUE_NAME, payload, {
      singletonKey: buildAnalyzeSingletonKey(
        payload.previousDocumentId,
        payload.newDocumentId,
        payload.analysisGeneration,
      ),
      retryLimit: ANALYZE_JOB_RETRY_LIMIT,
      retryDelay: 3,
      retryBackoff: true,
    });
  }
}
