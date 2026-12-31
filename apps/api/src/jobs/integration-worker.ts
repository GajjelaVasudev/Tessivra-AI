import crypto from "node:crypto";
import type { PgBoss } from "pg-boss";
import { z } from "zod";
import type { IntegrationRepository } from "../db/integration-repository.js";
import type { CredentialVault } from "../integrations/credentials.js";
import type { ConnectorRegistry } from "../integrations/registry.js";
import {
  hasEventProcessing,
  hasIncrementalSync,
  hasInitialSync,
  hasPermissionSync,
  hasResourceRetrieval,
  type ConnectorExecutionContext,
  type DecryptedCredentialPayload,
  type NormalizedExternalResource,
  type SyncCheckpointPayload,
} from "../integrations/types.js";
import { AppError } from "../middleware/error-handler.js";
import {
  INTEGRATION_JOB_RETRY_LIMIT,
  INTEGRATION_JOB_TYPES,
  INTEGRATION_QUEUE_NAME,
  type IntegrationJobPayload,
} from "./integration-queue.js";

const IntegrationJobPayloadSchema = z.object({
  jobType: z.enum(INTEGRATION_JOB_TYPES),
  organizationId: z.string().trim().min(1),
  connectionId: z.uuid(),
  runId: z.uuid(),
  eventId: z.uuid().optional(),
  externalResourceId: z.string().trim().min(1).optional(),
  revision: z.string().nullable().optional(),
  idempotencyKey: z.string().trim().min(1).optional(),
});

export class IntegrationExecutionError extends Error {
  public readonly code: string;
  public readonly retryable: boolean;

  constructor(input: { code: string; message: string; retryable: boolean }) {
    super(input.message);
    this.name = "IntegrationExecutionError";
    this.code = input.code;
    this.retryable = input.retryable;
  }
}

export interface IngestExternalResourceResult {
  documentId: string | null;
  logicalDocumentId: string | null;
  skippedUnchanged: boolean;
}

export interface RecoverFailedDocumentsResult {
  seen: number;
  recovered: number;
  skipped: number;
  failed: number;
  warnings: string[];
}

export interface IntegrationWorkerDependencies {
  repository: IntegrationRepository;
  registry: ConnectorRegistry;
  vault: CredentialVault;
  retryLimit?: number;
  runInOrgScope?: (organizationId: string, fn: () => Promise<void>) => Promise<void>;
  onIngestResource?: (input: {
    organizationId: string;
    connectionId: string;
    resource: NormalizedExternalResource;
    existingDocumentId: string | null;
  }) => Promise<IngestExternalResourceResult>;
  onRecoverFailedDocuments?: (input: {
    organizationId: string;
    connectionId: string;
  }) => Promise<RecoverFailedDocumentsResult>;
}

export class IntegrationWorker {
  private readonly repository: IntegrationRepository;
  private readonly registry: ConnectorRegistry;
  private readonly vault: CredentialVault;
  private readonly retryLimit: number;
  private readonly runInOrgScope?: (
    organizationId: string,
    fn: () => Promise<void>,
  ) => Promise<void>;
  private readonly onIngestResource?: IntegrationWorkerDependencies["onIngestResource"];
  private readonly onRecoverFailedDocuments?: IntegrationWorkerDependencies["onRecoverFailedDocuments"];

  constructor({
    repository,
    registry,
    vault,
    retryLimit = INTEGRATION_JOB_RETRY_LIMIT,
    runInOrgScope,
    onIngestResource,
    onRecoverFailedDocuments,
  }: IntegrationWorkerDependencies) {
    this.repository = repository;
    this.registry = registry;
    this.vault = vault;
    this.retryLimit = retryLimit;
    if (runInOrgScope) {
      this.runInOrgScope = runInOrgScope;
    }
    if (onIngestResource) {
      this.onIngestResource = onIngestResource;
    }
    if (onRecoverFailedDocuments) {
      this.onRecoverFailedDocuments = onRecoverFailedDocuments;
    }
  }

  async processJob(input: {
    jobId: string | null;
    rawPayload: unknown;
    retryCount: number;
  }): Promise<void> {
    const parsed = IntegrationJobPayloadSchema.safeParse(input.rawPayload);
    if (!parsed.success) {
      throw new Error("Invalid integration job payload received from queue");
    }
    const payload: IntegrationJobPayload = parsed.data;

    const execute = async (): Promise<void> => {
      const claim = await this.repository.claimSyncRun({
        runId: payload.runId,
        connectionId: payload.connectionId,
        pgBossJobId: input.jobId,
      });

      if (!claim.claimed) {
        return;
      }

      const connection = await this.repository.findConnectionById(
        payload.connectionId,
        payload.organizationId,
      );
      if (!connection || connection.status === "disconnected" || connection.status === "revoked") {
        await this.repository.completeSyncRun({
          runId: payload.runId,
          organizationId: payload.organizationId,
          connectionId: payload.connectionId,
          status: "cancelled",
          errorCode: "CONNECTION_DISCONNECTED",
          errorMessage: "Connection disconnected before job execution",
        });
        return;
      }

      try {
        const connector = this.registry.require(connection.connectorType);
        const activeCredential = await this.repository.getActiveCredential(
          connection.id,
          payload.organizationId,
        );

        let decryptedCredentials: DecryptedCredentialPayload | undefined;
        if (activeCredential && activeCredential.encryptedPayload !== "revoked") {
          decryptedCredentials = this.vault.decrypt(activeCredential.encryptedPayload, {
            organizationId: payload.organizationId,
            connectionId: connection.id,
            authType: activeCredential.authType,
          });
        }

        const ctx: ConnectorExecutionContext = {
          organizationId: payload.organizationId,
          connectionId: connection.id,
          connectorType: connection.connectorType,
          config: connection.configJson,
          ...(decryptedCredentials ? { credentials: decryptedCredentials } : {}),
          onCredentialsRefreshed: async (nextCredentials) => {
            const envelope = this.vault.encrypt(nextCredentials, {
              organizationId: payload.organizationId,
              connectionId: connection.id,
              authType: connector.descriptor.authType,
            });
            await this.repository.upsertActiveCredential({
              organizationId: payload.organizationId,
              connectionId: connection.id,
              authType: connector.descriptor.authType,
              encryptedPayload: envelope.encryptedPayload,
              encryptionKeyId: envelope.encryptionKeyId,
              encryptionVersion: envelope.encryptionVersion,
              tokenExpiresAt: nextCredentials.expiresAt
                ? new Date(nextCredentials.expiresAt)
                : null,
            });
          },
          onCredentialsRevoked: async (reason) => {
            await this.repository.revokeCredentials(connection.id, payload.organizationId);
            await this.repository.updateConnectionHealth({
              id: connection.id,
              organizationId: payload.organizationId,
              status: "revoked",
              errorCode: "GOOGLE_OAUTH_REVOKED",
              errorMessage: reason,
            });
          },
          onResource: async (resource) =>
            this.syncExternalResource(payload.organizationId, connection.id, resource),
          onCheckpoint: async (cp: SyncCheckpointPayload) => {
            await this.repository.upsertCheckpoint({
              organizationId: payload.organizationId,
              connectionId: connection.id,
              scopeKey: cp.scopeKey,
              checkpointType: cp.checkpointType,
              cursorState: cp.cursorState,
              channelId: cp.channelId ?? null,
              resourceId: cp.resourceId ?? null,
              webhookTokenHash: cp.webhookTokenHash ?? null,
              channelExpiresAt: cp.channelExpiresAt ?? null,
              lastSyncedAt: new Date(),
            });
          },
        };

        if (payload.jobType === "connection_validation") {
          const report = await connector.validateConnection(ctx);
          await this.repository.updateConnectionHealth({
            id: connection.id,
            organizationId: payload.organizationId,
            status: report.status,
            errorCode: report.healthy ? null : "VALIDATION_FAILED",
            errorMessage: report.healthy ? null : report.message,
          });
          await this.repository.completeSyncRun({
            runId: payload.runId,
            organizationId: payload.organizationId,
            connectionId: connection.id,
            status: report.healthy ? "succeeded" : "failed",
            errorCode: report.healthy ? null : "VALIDATION_FAILED",
            errorMessage: report.healthy ? null : report.message,
          });
          return;
        }

        if (payload.jobType === "initial_sync" || payload.jobType === "incremental_sync") {
          const checkpointRow = await this.repository.getCheckpoint(
            connection.id,
            "default",
            payload.organizationId,
          );
          const currentCheckpoint = checkpointRow
            ? {
                scopeKey: checkpointRow.scopeKey,
                checkpointType: checkpointRow.checkpointType as
                  "drive_changes_page_token" | "cursor" | "channel_watch" | "sync_watermark",
                cursorState: checkpointRow.cursorState,
                channelId: checkpointRow.channelId,
                resourceId: checkpointRow.resourceId,
                webhookTokenHash: checkpointRow.webhookTokenHash,
                channelExpiresAt: checkpointRow.channelExpiresAt,
              }
            : null;

          const result =
            payload.jobType === "initial_sync"
              ? hasInitialSync(connector)
                ? await connector.runInitialSync(ctx, currentCheckpoint)
                : (() => {
                    throw new IntegrationExecutionError({
                      code: "CAPABILITY_UNSUPPORTED",
                      message: `Connector '${connection.connectorType}' does not support initial_sync`,
                      retryable: false,
                    });
                  })()
              : hasIncrementalSync(connector)
                ? await connector.runIncrementalSync(ctx, currentCheckpoint)
                : (() => {
                    throw new IntegrationExecutionError({
                      code: "CAPABILITY_UNSUPPORTED",
                      message: `Connector '${connection.connectorType}' does not support incremental_sync`,
                      retryable: false,
                    });
                  })();

          for (const cp of result.nextCheckpoints) {
            await this.repository.upsertCheckpoint({
              organizationId: payload.organizationId,
              connectionId: connection.id,
              scopeKey: cp.scopeKey,
              checkpointType: cp.checkpointType,
              cursorState: cp.cursorState,
              channelId: cp.channelId ?? null,
              resourceId: cp.resourceId ?? null,
              webhookTokenHash: cp.webhookTokenHash ?? null,
              channelExpiresAt: cp.channelExpiresAt ?? null,
              lastSyncedAt: new Date(),
            });
          }

          const status =
            result.itemsFailed > 0
              ? result.itemsIngested > 0 || result.itemsSkipped > 0
                ? "partial_failure"
                : "failed"
              : "succeeded";

          await this.repository.completeSyncRun({
            runId: payload.runId,
            organizationId: payload.organizationId,
            connectionId: connection.id,
            status,
            itemsSeen: result.itemsSeen,
            itemsIngested: result.itemsIngested,
            itemsSkipped: result.itemsSkipped,
            itemsFailed: result.itemsFailed,
            errorCode:
              status === "partial_failure"
                ? "PARTIAL_SYNC_FAILURE"
                : status === "failed"
                  ? "SYNC_FAILED"
                  : null,
            errorMessage: result.warnings[0] ?? null,
          });
          await this.repository.updateConnectionHealth({
            id: connection.id,
            organizationId: payload.organizationId,
            status: status === "failed" ? "error" : "active",
            errorCode: status === "partial_failure" ? "PARTIAL_SYNC_FAILURE" : null,
            errorMessage: result.warnings[0] ?? null,
            lastSyncAttemptAt: new Date(),
            ...(status !== "failed" ? { lastSyncAt: new Date() } : {}),
          });
          return;
        }

        if (payload.jobType === "event_processing") {
          if (!payload.eventId) {
            throw new IntegrationExecutionError({
              code: "EVENT_ID_REQUIRED",
              message: "eventId is required for event_processing jobs",
              retryable: false,
            });
          }
          const eventClaim = await this.repository.claimEvent(
            payload.eventId,
            connection.id,
            payload.organizationId,
          );
          if (!eventClaim.claimed) {
            await this.repository.completeSyncRun({
              runId: payload.runId,
              organizationId: payload.organizationId,
              connectionId: connection.id,
              status: "succeeded",
              itemsSkipped: 1,
            });
            return;
          }

          const ev = eventClaim.event;
          if (!hasEventProcessing(connector)) {
            throw new IntegrationExecutionError({
              code: "CAPABILITY_UNSUPPORTED",
              message: `Connector '${connection.connectorType}' does not implement processEvent`,
              retryable: false,
            });
          }

          try {
            const processed = await connector.processEvent(ctx, {
              organizationId: payload.organizationId,
              connectionId: connection.id,
              connectorType: connection.connectorType,
              externalEventId: ev.externalEventId,
              externalResourceId: ev.externalResourceId,
              eventType: ev.eventType as
                | "resource.created"
                | "resource.updated"
                | "resource.deleted"
                | "resource.moved"
                | "resource.permission_changed"
                | "source.connection_suspended"
                | "source.connection_revoked",
              sourceRevision: ev.sourceRevision,
              sourceOccurredAt: ev.sourceOccurredAt,
              verifiedMetadata: ev.verifiedMetadata,
              coalesceKey: ev.coalesceKey,
            });

            if (processed.resource) {
              await this.syncExternalResource(
                payload.organizationId,
                connection.id,
                processed.resource,
              );
            } else if (
              ev.eventType === "source.connection_suspended" ||
              ev.eventType === "source.connection_revoked"
            ) {
              const targetStatus =
                ev.eventType === "source.connection_revoked" ? "revoked" : "suspended";
              await this.repository.updateConnectionHealth({
                id: connection.id,
                organizationId: payload.organizationId,
                status: targetStatus,
                errorCode: ev.eventType.toUpperCase(),
                errorMessage: `External provider event marked connection ${targetStatus}`,
              });
              if (targetStatus === "revoked") {
                await this.repository.revokeCredentials(connection.id, payload.organizationId);
              }
            }

            await this.repository.completeEventSuccess(ev.id, payload.organizationId);
            await this.repository.completeSyncRun({
              runId: payload.runId,
              organizationId: payload.organizationId,
              connectionId: connection.id,
              status: "succeeded",
              itemsSeen: 1,
              itemsIngested: processed.resource ? 1 : 0,
              itemsSkipped: processed.resource ? 0 : 1,
            });
            return;
          } catch (evErr: unknown) {
            const failure = classifyIntegrationFailure(evErr);
            const backoffSeconds = Math.min(300, Math.pow(2, ev.retryCount + 1) * 5);
            await this.repository.completeEventFailure({
              eventId: ev.id,
              organizationId: payload.organizationId,
              retryCount: ev.retryCount,
              maxRetries: this.retryLimit,
              nextRetryAt: new Date(Date.now() + backoffSeconds * 1000),
              errorCode: failure.code,
              errorMessage: failure.message,
            });
            throw evErr;
          }
        }

        if (payload.jobType === "resource_retrieval") {
          if (!payload.externalResourceId) {
            throw new IntegrationExecutionError({
              code: "RESOURCE_ID_REQUIRED",
              message: "externalResourceId is required for resource_retrieval",
              retryable: false,
            });
          }
          if (!hasResourceRetrieval(connector)) {
            throw new IntegrationExecutionError({
              code: "CAPABILITY_UNSUPPORTED",
              message: `Connector '${connection.connectorType}' does not support retrieveResource`,
              retryable: false,
            });
          }
          const resource = await connector.retrieveResource(
            ctx,
            payload.externalResourceId,
            payload.revision,
          );
          const syncOutcome = await this.syncExternalResource(
            payload.organizationId,
            connection.id,
            resource,
          );
          await this.repository.completeSyncRun({
            runId: payload.runId,
            organizationId: payload.organizationId,
            connectionId: connection.id,
            status: "succeeded",
            itemsSeen: 1,
            itemsIngested: syncOutcome.skippedUnchanged ? 0 : 1,
            itemsSkipped: syncOutcome.skippedUnchanged ? 1 : 0,
          });
          return;
        }

        if (payload.jobType === "permission_sync") {
          if (!payload.externalResourceId || !hasPermissionSync(connector)) {
            throw new IntegrationExecutionError({
              code: "PERMISSION_SYNC_UNSUPPORTED",
              message: "externalResourceId or permission sync capability missing",
              retryable: false,
            });
          }
          const existing = await this.repository.findResourceMapping(
            connection.id,
            payload.externalResourceId,
            payload.organizationId,
          );
          const perms = await connector.retrievePermissions(ctx, payload.externalResourceId);
          await this.repository.upsertResourceMapping({
            organizationId: payload.organizationId,
            connectionId: connection.id,
            externalResourceId: payload.externalResourceId,
            externalResourceType: existing?.externalResourceType ?? "unknown",
            aclSnapshot: perms.failClosed ? [] : perms.aclPrincipals,
          });
          await this.repository.completeSyncRun({
            runId: payload.runId,
            organizationId: payload.organizationId,
            connectionId: connection.id,
            status: "succeeded",
            itemsSeen: 1,
            itemsIngested: 1,
          });
          return;
        }

        const [failedEvents, docRecovery] = await Promise.all([
          this.repository.listEvents({
            organizationId: payload.organizationId,
            connectionId: connection.id,
            status: "failed",
            limit: 50,
          }),
          this.onRecoverFailedDocuments
            ? this.onRecoverFailedDocuments({
                organizationId: payload.organizationId,
                connectionId: connection.id,
              })
            : Promise.resolve<RecoverFailedDocumentsResult>({
                seen: 0,
                recovered: 0,
                skipped: 0,
                failed: 0,
                warnings: [],
              }),
        ]);

        const totalSeen = docRecovery.seen + failedEvents.length;
        const recoveryStatus =
          docRecovery.failed > 0
            ? docRecovery.recovered > 0 || docRecovery.skipped > 0
              ? "partial_failure"
              : "failed"
            : "succeeded";

        await this.repository.completeSyncRun({
          runId: payload.runId,
          organizationId: payload.organizationId,
          connectionId: connection.id,
          status: recoveryStatus,
          itemsSeen: totalSeen,
          itemsIngested: docRecovery.recovered,
          itemsSkipped: docRecovery.skipped + failedEvents.length,
          itemsFailed: docRecovery.failed,
          errorCode:
            recoveryStatus === "partial_failure"
              ? "PARTIAL_RECOVERY_FAILURE"
              : recoveryStatus === "failed"
                ? "RECOVERY_FAILED"
                : null,
          errorMessage: docRecovery.warnings[0] ?? null,
        });
      } catch (err: unknown) {
        const failure = classifyIntegrationFailure(err);
        if (failure.retryable && input.retryCount < this.retryLimit) {
          await this.repository.completeSyncRun({
            runId: payload.runId,
            organizationId: payload.organizationId,
            connectionId: connection.id,
            status: "failed",
            itemsFailed: 1,
            errorCode: failure.code,
            errorMessage: failure.message,
          });
          throw err;
        }

        await this.repository.completeSyncRun({
          runId: payload.runId,
          organizationId: payload.organizationId,
          connectionId: connection.id,
          status: "failed",
          itemsFailed: 1,
          errorCode: failure.code,
          errorMessage: failure.message,
        });
      }
    };

    if (this.runInOrgScope) {
      await this.runInOrgScope(payload.organizationId, execute);
      return;
    }
    await execute();
  }

  private async syncExternalResource(
    organizationId: string,
    connectionId: string,
    resource: NormalizedExternalResource,
  ): Promise<{ skippedUnchanged: boolean; excluded?: boolean }> {
    const existing = await this.repository.findResourceMapping(
      connectionId,
      resource.externalResourceId,
      organizationId,
    );

    if (resource.deleted || resource.accessLost || resource.excluded) {
      await this.repository.upsertResourceMapping({
        organizationId,
        connectionId,
        externalResourceId: resource.externalResourceId,
        externalResourceType: resource.externalResourceType,
        externalRevision: resource.externalRevision,
        sourceModifiedAt: resource.sourceModifiedAt,
        syncState: resource.deleted ? "deleted" : resource.accessLost ? "access_lost" : "excluded",
        aclSnapshot: resource.accessLost || resource.excluded ? [] : resource.aclPrincipals,
        metadataJson: {
          ...(existing?.metadataJson ?? {}),
          ...resource.metadata,
        },
      });
      return { skippedUnchanged: Boolean(resource.excluded), excluded: Boolean(resource.excluded) };
    }

    let documentId = existing?.documentId ?? null;
    let logicalDocumentId = existing?.logicalDocumentId ?? null;
    let skippedUnchanged = false;

    if (this.onIngestResource && resource.contentBytes) {
      const contentHash = crypto.createHash("sha256").update(resource.contentBytes).digest("hex");
      const unchangedContent =
        existing?.syncState === "active" && existing.metadataJson.lastContentHash === contentHash;

      if (unchangedContent) {
        skippedUnchanged = true;
      } else {
        const ingested = await this.onIngestResource({
          organizationId,
          connectionId,
          resource,
          existingDocumentId: existing?.documentId ?? null,
        });
        documentId = ingested.documentId;
        logicalDocumentId = ingested.logicalDocumentId;
        skippedUnchanged = ingested.skippedUnchanged;
      }
    }

    const contentHash = resource.contentBytes
      ? crypto.createHash("sha256").update(resource.contentBytes).digest("hex")
      : existing?.metadataJson.lastContentHash;

    await this.repository.upsertResourceMapping({
      organizationId,
      connectionId,
      externalResourceId: resource.externalResourceId,
      externalResourceType: resource.externalResourceType,
      documentId,
      logicalDocumentId,
      externalRevision: resource.externalRevision,
      sourceModifiedAt: resource.sourceModifiedAt,
      lastIngestedAt: new Date(),
      syncState: "active",
      aclSnapshot: resource.aclPrincipals,
      metadataJson: {
        ...resource.metadata,
        ...(typeof contentHash === "string" ? { lastContentHash: contentHash } : {}),
        ...(resource.canonicalUri ? { canonicalUri: resource.canonicalUri } : {}),
      },
    });

    return { skippedUnchanged };
  }

  async registerWithBoss(boss: PgBoss): Promise<string> {
    return boss.work<IntegrationJobPayload>(
      INTEGRATION_QUEUE_NAME,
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

function classifyIntegrationFailure(err: unknown): {
  code: string;
  message: string;
  retryable: boolean;
} {
  if (err instanceof IntegrationExecutionError) {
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
      retryable: err.statusCode >= 500 || err.statusCode === 429,
    };
  }
  return {
    code: "INTEGRATION_WORKER_ERROR",
    message: err instanceof Error ? err.message : "Unexpected integration worker failure",
    retryable: false,
  };
}
