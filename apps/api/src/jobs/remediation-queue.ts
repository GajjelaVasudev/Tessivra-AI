import type { PgBoss } from "pg-boss";

export const REMEDIATION_QUEUE_NAME = "remediation.generate-proposal";
export const REMEDIATION_JOB_RETRY_LIMIT = 2;

export interface RemediationJobPayload {
  proposalId: string;
  organizationId: string;
  findingId: string;
  skillId: string;
  version: number;
}

export interface RemediationQueue {
  enqueue(payload: RemediationJobPayload): Promise<string | null>;
}

export function buildRemediationSingletonKey(
  findingId: string,
  skillId: string,
  version: number,
): string {
  return `proposal:${findingId}:${skillId}:v:${String(version)}`;
}

export class PgBossRemediationQueue implements RemediationQueue {
  private readonly boss: PgBoss;

  constructor(boss: PgBoss) {
    this.boss = boss;
  }

  async ensureQueue(): Promise<void> {
    await this.boss.createQueue(REMEDIATION_QUEUE_NAME, {
      retryLimit: REMEDIATION_JOB_RETRY_LIMIT,
      retryDelay: 3,
      retryBackoff: true,
      expireInSeconds: 180,
    });
  }

  async enqueue(payload: RemediationJobPayload): Promise<string | null> {
    return this.boss.send(REMEDIATION_QUEUE_NAME, payload, {
      singletonKey: buildRemediationSingletonKey(
        payload.findingId,
        payload.skillId,
        payload.version,
      ),
      retryLimit: REMEDIATION_JOB_RETRY_LIMIT,
      retryDelay: 3,
      retryBackoff: true,
    });
  }
}
