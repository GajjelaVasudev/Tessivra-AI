import type { PgBoss } from "pg-boss";
import type { GeminiMode } from "../config/env.js";

export const EXTRACT_QUEUE_NAME = "ingest.extract.mock";
export const EXTRACT_JOB_RETRY_LIMIT = 2;

export function getExtractQueueName(aiMode: GeminiMode): string {
  if (aiMode === "live") {
    return "ingest.extract.live";
  }
  if (aiMode === "disabled") {
    return "ingest.extract.disabled";
  }
  return "ingest.extract.mock";
}

export interface ExtractJobPayload {
  documentId: string;
  organizationId?: string;
  runId: string;
  jobGeneration: number;
  aiMode?: GeminiMode;
}

export interface ExtractQueue {
  enqueue(payload: ExtractJobPayload): Promise<string | null>;
}

export function buildExtractSingletonKey(documentId: string, jobGeneration: number): string {
  return `extract:${documentId}:gen:${String(jobGeneration)}`;
}

export class PgBossExtractQueue implements ExtractQueue {
  private readonly boss: PgBoss;
  private readonly aiMode: GeminiMode;

  constructor(boss: PgBoss, aiMode: GeminiMode = "mock") {
    this.boss = boss;
    this.aiMode = aiMode;
  }

  async ensureQueue(): Promise<void> {
    await this.boss.createQueue(getExtractQueueName(this.aiMode), {
      retryLimit: EXTRACT_JOB_RETRY_LIMIT,
      retryDelay: 3,
      retryBackoff: true,
      expireInSeconds: 300,
    });
  }

  async enqueue(payload: ExtractJobPayload): Promise<string | null> {
    const queueName = getExtractQueueName(payload.aiMode ?? this.aiMode);
    return this.boss.send(queueName, payload, {
      singletonKey: buildExtractSingletonKey(payload.documentId, payload.jobGeneration),
      retryLimit: EXTRACT_JOB_RETRY_LIMIT,
      retryDelay: 3,
      retryBackoff: true,
    });
  }
}
