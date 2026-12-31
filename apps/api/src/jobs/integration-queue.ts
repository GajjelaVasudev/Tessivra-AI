import type { PgBoss } from "pg-boss";

export const INTEGRATION_QUEUE_NAME = "ingest.integration";
export const INTEGRATION_JOB_RETRY_LIMIT = 3;

export const INTEGRATION_JOB_TYPES = [
  "connection_validation",
  "initial_sync",
  "incremental_sync",
  "event_processing",
  "resource_retrieval",
  "permission_sync",
  "failed_job_recovery",
] as const;

export type IntegrationJobType = (typeof INTEGRATION_JOB_TYPES)[number];

export interface IntegrationJobPayload {
  jobType: IntegrationJobType;
  organizationId: string;
  connectionId: string;
  runId: string;
  eventId?: string;
  externalResourceId?: string;
  revision?: string | null;
  idempotencyKey?: string;
}

export interface IntegrationQueue {
  enqueue(payload: IntegrationJobPayload): Promise<string | null>;
}

export function buildIntegrationSingletonKey(payload: IntegrationJobPayload): string {
  if (payload.idempotencyKey) {
    return `integration:${payload.organizationId}:${payload.connectionId}:${payload.idempotencyKey}`;
  }
  if (payload.eventId) {
    return `integration:${payload.organizationId}:${payload.connectionId}:event:${payload.eventId}`;
  }
  return `integration:${payload.organizationId}:${payload.connectionId}:${payload.jobType}:${payload.runId}`;
}

export class PgBossIntegrationQueue implements IntegrationQueue {
  private readonly boss: PgBoss;

  constructor(boss: PgBoss) {
    this.boss = boss;
  }

  async ensureQueue(): Promise<void> {
    await this.boss.createQueue(INTEGRATION_QUEUE_NAME, {
      retryLimit: INTEGRATION_JOB_RETRY_LIMIT,
      retryDelay: 2,
      retryBackoff: true,
      expireInSeconds: 300,
    });
  }

  async enqueue(payload: IntegrationJobPayload): Promise<string | null> {
    return this.boss.send(INTEGRATION_QUEUE_NAME, payload, {
      singletonKey: buildIntegrationSingletonKey(payload),
      retryLimit: INTEGRATION_JOB_RETRY_LIMIT,
      retryDelay: 2,
      retryBackoff: true,
    });
  }
}
