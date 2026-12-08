import type { IntegrationRepository } from "../db/integration-repository.js";
import type {
  IntegrationConnectionRow,
  IntegrationEventRow,
  IntegrationSyncRunRow,
} from "../db/integration-schema.js";
import type { CredentialVault } from "../integrations/credentials.js";
import { redactSecretText } from "../integrations/credentials.js";
import type { ConnectorCatalogItemDto, ConnectorRegistry } from "../integrations/registry.js";
import type {
  DecryptedCredentialPayload,
  IntegrationSyncMode,
} from "../integrations/types.js";
import type { IntegrationJobType, IntegrationQueue } from "../jobs/integration-queue.js";
import { AppError } from "../middleware/error-handler.js";

export interface IntegrationConnectionDto {
  id: string;
  organizationId: string;
  connectorType: string;
  connectionName: string;
  externalAccountId: string | null;
  status: string;
  grantedScopes: string[];
  config: Record<string, unknown>;
  lastSyncAt: string | null;
  lastSyncAttemptAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  hasActiveCredential: boolean;
  disconnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IntegrationSyncRunDto {
  id: string;
  connectionId: string;
  syncMode: string;
  status: string;
  triggerEventId: string | null;
  itemsSeen: number;
  itemsIngested: number;
  itemsSkipped: number;
  itemsFailed: number;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface IntegrationEventDto {
  id: string;
  connectionId: string;
  connectorType: string;
  externalEventId: string;
  externalResourceId: string | null;
  eventType: string;
  sourceRevision: string | null;
  sourceOccurredAt: string | null;
  receivedAt: string;
  status: string;
  retryCount: number;
  errorCode: string | null;
  errorMessage: string | null;
  processedAt: string | null;
}

function toConnectionDto(
  row: IntegrationConnectionRow,
  hasActiveCredential = false,
): IntegrationConnectionDto {
  // Never project secrets, tokens, or raw credential payloads in connection DTOs
  return {
    id: row.id,
    organizationId: row.organizationId,
    connectorType: row.connectorType,
    connectionName: row.connectionName,
    externalAccountId: row.externalAccountId,
    status: row.status,
    grantedScopes: row.grantedScopes,
    config: row.configJson,
    lastSyncAt: row.lastSyncAt ? row.lastSyncAt.toISOString() : null,
    lastSyncAttemptAt: row.lastSyncAttemptAt ? row.lastSyncAttemptAt.toISOString() : null,
    lastErrorCode: row.lastErrorCode,
    lastErrorMessage: row.lastErrorMessage ? redactSecretText(row.lastErrorMessage) : null,
    hasActiveCredential,
    disconnectedAt: row.disconnectedAt ? row.disconnectedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toSyncRunDto(row: IntegrationSyncRunRow): IntegrationSyncRunDto {
  return {
    id: row.id,
    connectionId: row.connectionId,
    syncMode: row.syncMode,
    status: row.status,
    triggerEventId: row.triggerEventId,
    itemsSeen: row.itemsSeen,
    itemsIngested: row.itemsIngested,
    itemsSkipped: row.itemsSkipped,
    itemsFailed: row.itemsFailed,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage ? redactSecretText(row.errorMessage) : null,
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function toEventDto(row: IntegrationEventRow): IntegrationEventDto {
  return {
    id: row.id,
    connectionId: row.connectionId,
    connectorType: row.connectorType,
    externalEventId: row.externalEventId,
    externalResourceId: row.externalResourceId,
    eventType: row.eventType,
    sourceRevision: row.sourceRevision,
    sourceOccurredAt: row.sourceOccurredAt ? row.sourceOccurredAt.toISOString() : null,
    receivedAt: row.receivedAt.toISOString(),
    status: row.status,
    retryCount: row.retryCount,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage ? redactSecretText(row.errorMessage) : null,
    processedAt: row.processedAt ? row.processedAt.toISOString() : null,
  };
}

export interface IntegrationServiceDependencies {
  repository: IntegrationRepository;
  registry: ConnectorRegistry;
  vault: CredentialVault;
  queue: IntegrationQueue;
}

export class IntegrationService {
  private readonly repository: IntegrationRepository;
  private readonly registry: ConnectorRegistry;
  private readonly vault: CredentialVault;
  private readonly queue: IntegrationQueue;

  constructor({ repository, registry, vault, queue }: IntegrationServiceDependencies) {
    this.repository = repository;
    this.registry = registry;
    this.vault = vault;
    this.queue = queue;
  }

  listAvailableConnectors(): ConnectorCatalogItemDto[] {
    return this.registry.listDescriptors();
  }

  async listConnections(organizationId: string): Promise<IntegrationConnectionDto[]> {
    const rows = await this.repository.listConnections(organizationId);
    const enriched = await Promise.all(
      rows.map(async (row) => {
        const cred = await this.repository.getActiveCredential(row.id, organizationId);
        return toConnectionDto(row, Boolean(cred));
      }),
    );
    return enriched;
  }

  async createConnection(input: {
    organizationId: string;
    userId: string;
    connectorType: string;
    connectionName: string;
    externalAccountId?: string | null;
    grantedScopes?: string[];
    config?: Record<string, unknown>;
    credentials?: DecryptedCredentialPayload;
  }): Promise<IntegrationConnectionDto> {
    const connector = this.registry.require(input.connectorType);
    const validatedConfig = this.registry.validateConfig(connector.descriptor.id, input.config);

    const conn = await this.repository.createConnection({
      organizationId: input.organizationId,
      connectorType: connector.descriptor.id,
      connectionName: input.connectionName.trim(),
      externalAccountId: input.externalAccountId?.trim() || null,
      status: input.credentials ? "active" : "pending",
      grantedScopes: input.grantedScopes ?? [],
      configJson: validatedConfig,
      createdByUserId: input.userId,
    });

    if (input.credentials) {
      const envelope = this.vault.encrypt(input.credentials, {
        organizationId: input.organizationId,
        connectionId: conn.id,
        authType: connector.descriptor.authType,
      });
      await this.repository.upsertActiveCredential({
        organizationId: input.organizationId,
        connectionId: conn.id,
        authType: connector.descriptor.authType,
        encryptedPayload: envelope.encryptedPayload,
        encryptionKeyId: envelope.encryptionKeyId,
        encryptionVersion: envelope.encryptionVersion,
        tokenExpiresAt: input.credentials.expiresAt ? new Date(input.credentials.expiresAt) : null,
      });
    }

    return toConnectionDto(conn, Boolean(input.credentials));
  }

  async getConnectionDetails(
    connectionId: string,
    organizationId: string,
  ): Promise<{
    connection: IntegrationConnectionDto;
    recentRuns: IntegrationSyncRunDto[];
    recentEvents: IntegrationEventDto[];
  }> {
    const conn = await this.repository.findConnectionById(connectionId, organizationId);
    if (!conn) {
      throw new AppError(404, "CONNECTION_NOT_FOUND", "Integration connection not found");
    }
    const [cred, runs, events] = await Promise.all([
      this.repository.getActiveCredential(conn.id, organizationId),
      this.repository.listSyncRuns(conn.id, organizationId, 20),
      this.repository.listEvents({ organizationId, connectionId: conn.id, limit: 30 }),
    ]);

    return {
      connection: toConnectionDto(conn, Boolean(cred)),
      recentRuns: runs.map(toSyncRunDto),
      recentEvents: events.map(toEventDto),
    };
  }

  async getConnectionStatus(
    connectionId: string,
    organizationId: string,
  ): Promise<{
    connection: IntegrationConnectionDto;
    recentRuns: IntegrationSyncRunDto[];
    recentErrors: IntegrationEventDto[];
  }> {
    const conn = await this.repository.findConnectionById(connectionId, organizationId);
    if (!conn) {
      throw new AppError(404, "CONNECTION_NOT_FOUND", "Integration connection not found");
    }
    const [cred, runs, failedEvents, deadLetterEvents] = await Promise.all([
      this.repository.getActiveCredential(conn.id, organizationId),
      this.repository.listSyncRuns(conn.id, organizationId, 10),
      this.repository.listEvents({
        organizationId,
        connectionId: conn.id,
        status: "failed",
        limit: 15,
      }),
      this.repository.listEvents({
        organizationId,
        connectionId: conn.id,
        status: "dead_lettered",
        limit: 15,
      }),
    ]);

    return {
      connection: toConnectionDto(conn, Boolean(cred)),
      recentRuns: runs.map(toSyncRunDto),
      recentErrors: [...deadLetterEvents, ...failedEvents].map(toEventDto),
    };
  }

  async disconnectConnection(
    connectionId: string,
    organizationId: string,
  ): Promise<IntegrationConnectionDto> {
    const existing = await this.repository.findConnectionById(connectionId, organizationId);
    if (!existing) {
      throw new AppError(404, "CONNECTION_NOT_FOUND", "Integration connection not found");
    }

    const connector = this.registry.get(existing.connectorType);
    if (connector?.disconnect) {
      const cred = await this.repository.getActiveCredential(existing.id, organizationId);
      const decrypted = cred
        ? this.vault.decrypt(cred.encryptedPayload, {
            organizationId,
            connectionId: existing.id,
            authType: cred.authType,
          })
        : undefined;
      await connector.disconnect({
        organizationId,
        connectionId: existing.id,
        connectorType: existing.connectorType,
        config: existing.configJson,
        ...(decrypted ? { credentials: decrypted } : {}),
      });
    }

    const disconnected = await this.repository.disconnectConnection(connectionId, organizationId);
    if (!disconnected) {
      throw new AppError(404, "CONNECTION_NOT_FOUND", "Integration connection not found");
    }
    return toConnectionDto(disconnected, false);
  }

  async triggerSync(input: {
    connectionId: string;
    organizationId: string;
    mode?: IntegrationSyncMode;
  }): Promise<{ run: IntegrationSyncRunDto }> {
    const conn = await this.repository.findConnectionById(input.connectionId, input.organizationId);
    if (!conn) {
      throw new AppError(404, "CONNECTION_NOT_FOUND", "Integration connection not found");
    }
    if (conn.status === "disconnected" || conn.status === "revoked") {
      throw new AppError(
        409,
        "CONNECTION_INACTIVE",
        "Disconnected or revoked connections cannot run synchronization",
      );
    }

    const connector = this.registry.require(conn.connectorType);
    const mode = input.mode ?? "validation";
    const jobType = syncModeToJobType(mode);

    if (mode === "initial" || mode === "incremental") {
      const cap = mode === "initial" ? "initial_sync" : "incremental_sync";
      if (!connector.descriptor.supportedCapabilities.includes(cap)) {
        throw new AppError(
          400,
          "SYNC_MODE_UNSUPPORTED",
          `Connector '${conn.connectorType}' does not support '${mode}' sync`,
        );
      }
      if (!connector.descriptor.implementedInRuntime) {
        throw new AppError(
          409,
          "CONNECTOR_SYNC_PENDING_M1",
          `Connector '${connector.descriptor.displayName}' readiness is verified in M0; live external sync executes in M1`,
        );
      }
    }

    const run = await this.repository.createSyncRun({
      organizationId: input.organizationId,
      connectionId: conn.id,
      syncMode: mode,
    });

    try {
      const bossJobId = await this.queue.enqueue({
        jobType,
        organizationId: input.organizationId,
        connectionId: conn.id,
        runId: run.id,
      });
      if (bossJobId) {
        await this.repository.recordSyncRunJobId(run.id, bossJobId);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to dispatch integration job";
      await this.repository.completeSyncRun({
        runId: run.id,
        organizationId: input.organizationId,
        connectionId: conn.id,
        status: "failed",
        errorCode: "QUEUE_DISPATCH_FAILED",
        errorMessage: msg,
      });
      throw new AppError(500, "QUEUE_DISPATCH_FAILED", "Failed to enqueue synchronization job");
    }

    const runs = await this.repository.listSyncRuns(conn.id, input.organizationId, 5);
    const hydrated = runs.find((r) => r.id === run.id) ?? run;
    return { run: toSyncRunDto(hydrated) };
  }
}

function syncModeToJobType(mode: IntegrationSyncMode): IntegrationJobType {
  switch (mode) {
    case "validation":
      return "connection_validation";
    case "initial":
      return "initial_sync";
    case "incremental":
      return "incremental_sync";
    case "event":
      return "event_processing";
    case "resource":
      return "resource_retrieval";
    case "permissions":
      return "permission_sync";
    case "recovery":
      return "failed_job_recovery";
  }
}
