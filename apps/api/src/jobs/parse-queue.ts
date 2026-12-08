import type { PgBoss } from "pg-boss";

export const PARSE_QUEUE_NAME = "ingest.parse";
export const PARSE_JOB_RETRY_LIMIT = 2;

export interface ParseJobPayload {
  documentId: string;
  organizationId?: string;
  attemptId: string;
  jobGeneration: number;
}

export interface ParseQueue {
  enqueue(payload: ParseJobPayload): Promise<string | null>;
}

export function buildParseSingletonKey(documentId: string, jobGeneration: number): string {
  return `parse:${documentId}:gen:${String(jobGeneration)}`;
}

export class PgBossParseQueue implements ParseQueue {
  private readonly boss: PgBoss;

  constructor(boss: PgBoss) {
    this.boss = boss;
  }

  async ensureQueue(): Promise<void> {
    await this.boss.createQueue(PARSE_QUEUE_NAME, {
      retryLimit: PARSE_JOB_RETRY_LIMIT,
      retryDelay: 2,
      retryBackoff: true,
      expireInSeconds: 300,
    });
  }

  async enqueue(payload: ParseJobPayload): Promise<string | null> {
    return this.boss.send(PARSE_QUEUE_NAME, payload, {
      singletonKey: buildParseSingletonKey(payload.documentId, payload.jobGeneration),
      retryLimit: PARSE_JOB_RETRY_LIMIT,
      retryDelay: 2,
      retryBackoff: true,
    });
  }
}
