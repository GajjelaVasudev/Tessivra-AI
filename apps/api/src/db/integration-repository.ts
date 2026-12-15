import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, ne } from "drizzle-orm";
import { redactSecretText } from "../integrations/credentials.js";
import type {
  ExternalResourceSyncState,
  IntegrationCheckpointType,
  IntegrationConnectionStatus,
  IntegrationEventStatus,
  IntegrationEventType,
  IntegrationSyncMode,
  IntegrationSyncRunStatus,
} from "../integrations/types.js";
import { AppError } from "../middleware/error-handler.js";
import type { AppDatabase } from "./client.js";
import {
  externalResourceMappings,
  integrationCheckpoints,
  integrationConnections,
  integrationCredentials,
  integrationEvents,
  integrationOauthStates,
  integrationSyncRuns,
  type ExternalResourceMappingRow,
  type IntegrationCheckpointRow,
  type IntegrationConnectionRow,
  type IntegrationCredentialRow,
  type IntegrationEventRow,
  type IntegrationOauthStateRow,
  type IntegrationSyncRunRow,
} from "./integration-schema.js";

export interface CreateConnectionInput {
  organizationId: string;
  connectorType: string;
  connectionName: string;
  externalAccountId?: string | null;
  status?: IntegrationConnectionStatus;
  grantedScopes?: string[];
  configJson?: Record<string, unknown>;
  createdByUserId?: string | null;
}

export interface UpsertCredentialInput {
  organizationId: string;
  connectionId: string;
  authType: string;
  encryptedPayload: string;
  encryptionKeyId: string;
  encryptionVersion: number;
  tokenExpiresAt?: Date | null;
}

export interface IngestEventInput {
  organizationId: string;
  connectionId: string;
  connectorType: string;
  externalEventId: string;
  externalResourceId?: string | null;
  eventType: IntegrationEventType;
  sourceRevision?: string | null;
  sourceOccurredAt?: Date | null;
  verifiedMetadata?: Record<string, unknown>;
  coalesceKey?: string | null;
  retentionDays?: number;
}

export interface IntegrationRepository {
  createConnection(input: CreateConnectionInput): Promise<IntegrationConnectionRow>;
  findConnectionById(id: string, organizationId?: string): Promise<IntegrationConnectionRow | null>;
  listConnections(organizationId: string): Promise<IntegrationConnectionRow[]>;
  updateConnectionConfig(input: {
    id: string;
    organizationId: string;
    configJson: Record<string, unknown>;
  }): Promise<IntegrationConnectionRow | null>;
  updateConnectionAccount(input: {
    id: string;
    organizationId: string;
    externalAccountId: string | null;
    grantedScopes: string[];
    status: IntegrationConnectionStatus;
    connectionName?: string;
    configJson?: Record<string, unknown>;
  }): Promise<IntegrationConnectionRow | null>;
  updateConnectionHealth(input: {
    id: string;
    organizationId: string;
    status: IntegrationConnectionStatus;
    errorCode?: string | null;
    errorMessage?: string | null;
    lastSyncAt?: Date;
    lastSyncAttemptAt?: Date;
  }): Promise<IntegrationConnectionRow | null>;
  disconnectConnection(
    id: string,
    organizationId: string,
  ): Promise<IntegrationConnectionRow | null>;

  createOAuthState(input: {
    id: string;
    organizationId: string;
    userId: string;
    connectorType: string;
    connectionId?: string | null;
    stateHash: string;
    encryptedPkceVerifier: string;
    oauthScopeProfile: "drive.file" | "drive.readonly";
    requestedScopes: string[];
    connectionName: string;
    redirectUri: string;
    expiresAt: Date;
  }): Promise<IntegrationOauthStateRow>;
  consumeOAuthState(input: {
    stateHash: string;
    organizationId: string;
    userId: string;
  }): Promise<IntegrationOauthStateRow | null>;

  upsertActiveCredential(input: UpsertCredentialInput): Promise<IntegrationCredentialRow>;
  getActiveCredential(
    connectionId: string,
    organizationId: string,
  ): Promise<IntegrationCredentialRow | null>;
  revokeCredentials(connectionId: string, organizationId: string): Promise<void>;

  createSyncRun(input: {
    organizationId: string;
    connectionId: string;
    syncMode: IntegrationSyncMode;
    triggerEventId?: string | null;
  }): Promise<IntegrationSyncRunRow>;
  recordSyncRunJobId(runId: string, pgBossJobId: string): Promise<void>;
  claimSyncRun(input: {
    runId: string;
    connectionId: string;
    pgBossJobId: string | null;
  }): Promise<{ claimed: true; run: IntegrationSyncRunRow } | { claimed: false; reason: string }>;
  completeSyncRun(input: {
    runId: string;
    organizationId: string;
    connectionId: string;
    status: Extract<
      IntegrationSyncRunStatus,
      "succeeded" | "partial_failure" | "failed" | "cancelled"
    >;
    itemsSeen?: number;
    itemsIngested?: number;
    itemsSkipped?: number;
    itemsFailed?: number;
    errorCode?: string | null;
    errorMessage?: string | null;
  }): Promise<void>;
  listSyncRuns(
    connectionId: string,
    organizationId: string,
    limit?: number,
  ): Promise<IntegrationSyncRunRow[]>;

  upsertCheckpoint(input: {
    organizationId: string;
    connectionId: string;
    scopeKey: string;
    checkpointType: IntegrationCheckpointType;
    cursorState: Record<string, unknown>;
    channelId?: string | null;
    resourceId?: string | null;
    webhookTokenHash?: string | null;
    channelExpiresAt?: Date | null;
    lastSyncedAt?: Date | null;
  }): Promise<IntegrationCheckpointRow>;
  getCheckpoint(
    connectionId: string,
    scopeKey: string,
    organizationId: string,
  ): Promise<IntegrationCheckpointRow | null>;
  listCheckpoints(
    connectionId: string,
    organizationId: string,
  ): Promise<IntegrationCheckpointRow[]>;
  deleteCheckpoint(connectionId: string, scopeKey: string, organizationId: string): Promise<void>;
  listExpiringWatchCheckpoints(beforeDate: Date): Promise<IntegrationCheckpointRow[]>;

  ingestEvent(input: IngestEventInput): Promise<{
    event: IntegrationEventRow;
    inserted: boolean;
    supersededCount: number;
  }>;
  findEventById(eventId: string, organizationId?: string): Promise<IntegrationEventRow | null>;
  claimEvent(
    eventId: string,
    connectionId: string,
    organizationId: string,
  ): Promise<{ claimed: true; event: IntegrationEventRow } | { claimed: false; reason: string }>;
  completeEventSuccess(eventId: string, organizationId: string): Promise<void>;
  completeEventFailure(input: {
    eventId: string;
    organizationId: string;
    retryCount: number;
    maxRetries: number;
    nextRetryAt?: Date | null;
    errorCode: string;
    errorMessage: string;
  }): Promise<{ deadLettered: boolean }>;
  listEvents(input: {
    organizationId: string;
    connectionId?: string;
    status?: IntegrationEventStatus;
    limit?: number;
  }): Promise<IntegrationEventRow[]>;

  upsertResourceMapping(input: {
    organizationId: string;
    connectionId: string;
    externalResourceId: string;
    externalResourceType: string;
    logicalDocumentId?: string | null;
    documentId?: string | null;
    externalRevision?: string | null;
    sourceModifiedAt?: Date | null;
    lastIngestedAt?: Date | null;
    syncState?: ExternalResourceSyncState;
    aclSnapshot?: string[];
    metadataJson?: Record<string, unknown>;
  }): Promise<ExternalResourceMappingRow>;
  findResourceMapping(
    connectionId: string,
    externalResourceId: string,
    organizationId: string,
  ): Promise<ExternalResourceMappingRow | null>;
  listResourceMappings(
    connectionId: string,
    organizationId: string,
    limit?: number,
  ): Promise<ExternalResourceMappingRow[]>;
}

export class DrizzleIntegrationRepository implements IntegrationRepository {
  private readonly db: AppDatabase;

  constructor(db: AppDatabase) {
    this.db = db;
  }

  async createConnection(input: CreateConnectionInput): Promise<IntegrationConnectionRow> {
    const inserted = await this.db
      .insert(integrationConnections)
      .values({
        organizationId: input.organizationId,
        connectorType: input.connectorType,
        connectionName: input.connectionName,
        externalAccountId: input.externalAccountId ?? null,
        status: input.status ?? "pending",
        grantedScopes: input.grantedScopes ?? [],
        configJson: input.configJson ?? {},
        createdByUserId: input.createdByUserId ?? null,
      })
      .returning();

    const row = inserted[0];
    if (!row) {
      throw new Error("Failed to insert integration connection");
    }
    return row;
  }

  async findConnectionById(
    id: string,
    organizationId?: string,
  ): Promise<IntegrationConnectionRow | null> {
    return this.db.transaction(async (tx) => {
      const conditions = [eq(integrationConnections.id, id)];
      if (organizationId) {
        conditions.push(eq(integrationConnections.organizationId, organizationId));
      }
      const rows = await tx
        .select()
        .from(integrationConnections)
        .where(and(...conditions))
        .limit(1);
      return rows[0] ?? null;
    });
  }

  async listConnections(organizationId: string): Promise<IntegrationConnectionRow[]> {
    return this.db.transaction((tx) =>
      tx
        .select()
        .from(integrationConnections)
        .where(eq(integrationConnections.organizationId, organizationId))
        .orderBy(desc(integrationConnections.updatedAt)),
    );
  }

  async updateConnectionConfig(input: {
    id: string;
    organizationId: string;
    configJson: Record<string, unknown>;
  }): Promise<IntegrationConnectionRow | null> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .update(integrationConnections)
        .set({
          configJson: input.configJson,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(integrationConnections.id, input.id),
            eq(integrationConnections.organizationId, input.organizationId),
          ),
        )
        .returning();
      return rows[0] ?? null;
    });
  }

  async updateConnectionAccount(input: {
    id: string;
    organizationId: string;
    externalAccountId: string | null;
    grantedScopes: string[];
    status: IntegrationConnectionStatus;
    connectionName?: string;
    configJson?: Record<string, unknown>;
  }): Promise<IntegrationConnectionRow | null> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .update(integrationConnections)
        .set({
          externalAccountId: input.externalAccountId,
          grantedScopes: input.grantedScopes,
          status: input.status,
          lastErrorCode: null,
          lastErrorMessage: null,
          disconnectedAt: null,
          ...(input.connectionName ? { connectionName: input.connectionName } : {}),
          ...(input.configJson ? { configJson: input.configJson } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(integrationConnections.id, input.id),
            eq(integrationConnections.organizationId, input.organizationId),
          ),
        )
        .returning();
      return rows[0] ?? null;
    });
  }

  async createOAuthState(input: {
    id: string;
    organizationId: string;
    userId: string;
    connectorType: string;
    connectionId?: string | null;
    stateHash: string;
    encryptedPkceVerifier: string;
    oauthScopeProfile: "drive.file" | "drive.readonly";
    requestedScopes: string[];
    connectionName: string;
    redirectUri: string;
    expiresAt: Date;
  }): Promise<IntegrationOauthStateRow> {
    return this.db.transaction(async (tx) => {
      const inserted = await tx
        .insert(integrationOauthStates)
        .values({
          id: input.id,
          organizationId: input.organizationId,
          userId: input.userId,
          connectorType: input.connectorType,
          connectionId: input.connectionId ?? null,
          stateHash: input.stateHash,
          encryptedPkceVerifier: input.encryptedPkceVerifier,
          oauthScopeProfile: input.oauthScopeProfile,
          requestedScopes: input.requestedScopes,
          connectionName: input.connectionName,
          redirectUri: input.redirectUri,
          expiresAt: input.expiresAt,
        })
        .returning();
      const row = inserted[0];
      if (!row) {
        throw new Error("Failed to persist integration OAuth state");
      }
      return row;
    });
  }

  async consumeOAuthState(input: {
    stateHash: string;
    organizationId: string;
    userId: string;
  }): Promise<IntegrationOauthStateRow | null> {
    return this.db.transaction(async (tx) => {
      const now = new Date();
      const rows = await tx
        .update(integrationOauthStates)
        .set({ consumedAt: now })
        .where(
          and(
            eq(integrationOauthStates.stateHash, input.stateHash),
            eq(integrationOauthStates.organizationId, input.organizationId),
            eq(integrationOauthStates.userId, input.userId),
            isNull(integrationOauthStates.consumedAt),
            gt(integrationOauthStates.expiresAt, now),
          ),
        )
        .returning();
      return rows[0] ?? null;
    });
  }

  async updateConnectionHealth(input: {
    id: string;
    organizationId: string;
    status: IntegrationConnectionStatus;
    errorCode?: string | null;
    errorMessage?: string | null;
    lastSyncAt?: Date;
    lastSyncAttemptAt?: Date;
  }): Promise<IntegrationConnectionRow | null> {
    return this.db.transaction(async (tx) => {
      const safeErrorMsg = input.errorMessage
        ? redactSecretText(input.errorMessage).slice(0, 500)
        : null;
      const rows = await tx
        .update(integrationConnections)
        .set({
          status: input.status,
          lastErrorCode: input.errorCode === undefined ? null : input.errorCode,
          lastErrorMessage: input.errorMessage === undefined ? null : safeErrorMsg,
          ...(input.lastSyncAt ? { lastSyncAt: input.lastSyncAt } : {}),
          ...(input.lastSyncAttemptAt ? { lastSyncAttemptAt: input.lastSyncAttemptAt } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(integrationConnections.id, input.id),
            eq(integrationConnections.organizationId, input.organizationId),
          ),
        )
        .returning();
      return rows[0] ?? null;
    });
  }

  async disconnectConnection(
    id: string,
    organizationId: string,
  ): Promise<IntegrationConnectionRow | null> {
    return this.db.transaction(async (tx) => {
      const now = new Date();
      const updated = await tx
        .update(integrationConnections)
        .set({
          status: "disconnected",
          disconnectedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(integrationConnections.id, id),
            eq(integrationConnections.organizationId, organizationId),
          ),
        )
        .returning();

      const conn = updated[0];
      if (!conn) {
        return null;
      }

      // Wipe encrypted secret material cleanly upon revocation/disconnect
      await tx
        .update(integrationCredentials)
        .set({
          encryptedPayload: "revoked",
          revokedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(integrationCredentials.connectionId, id),
            eq(integrationCredentials.organizationId, organizationId),
            isNull(integrationCredentials.revokedAt),
          ),
        );

      // Cancel pending queued sync runs cleanly
      await tx
        .update(integrationSyncRuns)
        .set({
          status: "cancelled",
          completedAt: now,
          errorCode: "CONNECTION_DISCONNECTED",
          errorMessage: "Cancelled because connection was disconnected",
        })
        .where(
          and(
            eq(integrationSyncRuns.connectionId, id),
            eq(integrationSyncRuns.organizationId, organizationId),
            inArray(integrationSyncRuns.status, ["queued", "running"]),
          ),
        );

      return conn;
    });
  }

  async upsertActiveCredential(input: UpsertCredentialInput): Promise<IntegrationCredentialRow> {
    return this.db.transaction(async (tx) => {
      const now = new Date();
      await tx
        .update(integrationCredentials)
        .set({
          revokedAt: now,
          encryptedPayload: "rotated",
          updatedAt: now,
        })
        .where(
          and(
            eq(integrationCredentials.connectionId, input.connectionId),
            eq(integrationCredentials.organizationId, input.organizationId),
            isNull(integrationCredentials.revokedAt),
          ),
        );

      const inserted = await tx
        .insert(integrationCredentials)
        .values({
          organizationId: input.organizationId,
          connectionId: input.connectionId,
          authType: input.authType,
          encryptedPayload: input.encryptedPayload,
          encryptionKeyId: input.encryptionKeyId,
          encryptionVersion: input.encryptionVersion,
          tokenExpiresAt: input.tokenExpiresAt ?? null,
          rotatedAt: now,
        })
        .returning();

      const row = inserted[0];
      if (!row) {
        throw new Error("Failed to store encrypted integration credential");
      }
      return row;
    });
  }

  async getActiveCredential(
    connectionId: string,
    organizationId: string,
  ): Promise<IntegrationCredentialRow | null> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(integrationCredentials)
        .where(
          and(
            eq(integrationCredentials.connectionId, connectionId),
            eq(integrationCredentials.organizationId, organizationId),
            isNull(integrationCredentials.revokedAt),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    });
  }

  async revokeCredentials(connectionId: string, organizationId: string): Promise<void> {
    const now = new Date();
    await this.db.transaction((tx) =>
      tx
        .update(integrationCredentials)
        .set({
          encryptedPayload: "revoked",
          revokedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(integrationCredentials.connectionId, connectionId),
            eq(integrationCredentials.organizationId, organizationId),
            isNull(integrationCredentials.revokedAt),
          ),
        ),
    );
  }

  async createSyncRun(input: {
    organizationId: string;
    connectionId: string;
    syncMode: IntegrationSyncMode;
    triggerEventId?: string | null;
  }): Promise<IntegrationSyncRunRow> {
    if (input.syncMode === "initial" || input.syncMode === "incremental") {
      const existingActive = await this.db
        .select({ id: integrationSyncRuns.id })
        .from(integrationSyncRuns)
        .where(
          and(
            eq(integrationSyncRuns.connectionId, input.connectionId),
            eq(integrationSyncRuns.organizationId, input.organizationId),
            inArray(integrationSyncRuns.status, ["queued", "running"]),
            inArray(integrationSyncRuns.syncMode, ["initial", "incremental"]),
          ),
        )
        .limit(1);

      if (existingActive.length > 0) {
        throw new AppError(
          409,
          "SYNC_ALREADY_IN_PROGRESS",
          "A synchronization job is already queued or running for this connection",
        );
      }
    }

    try {
      const inserted = await this.db
        .insert(integrationSyncRuns)
        .values({
          organizationId: input.organizationId,
          connectionId: input.connectionId,
          syncMode: input.syncMode,
          status: "queued",
          triggerEventId: input.triggerEventId ?? null,
        })
        .returning();

      const row = inserted[0];
      if (!row) {
        throw new Error("Failed to create sync run");
      }
      return row;
    } catch (err: unknown) {
      if (isPgUniqueViolation(err)) {
        throw new AppError(
          409,
          "SYNC_ALREADY_IN_PROGRESS",
          "A synchronization job is already queued or running for this connection",
        );
      }
      throw err;
    }
  }

  async recordSyncRunJobId(runId: string, pgBossJobId: string): Promise<void> {
    await this.db
      .update(integrationSyncRuns)
      .set({ pgBossJobId })
      .where(eq(integrationSyncRuns.id, runId));
  }

  async claimSyncRun(input: {
    runId: string;
    connectionId: string;
    pgBossJobId: string | null;
  }): Promise<{ claimed: true; run: IntegrationSyncRunRow } | { claimed: false; reason: string }> {
    return this.db.transaction(async (tx) => {
      const connRows = await tx
        .select()
        .from(integrationConnections)
        .where(eq(integrationConnections.id, input.connectionId))
        .limit(1);
      const conn = connRows[0];
      if (
        !conn ||
        conn.status === "disconnected" ||
        conn.status === "revoked" ||
        conn.status === "suspended"
      ) {
        await tx
          .update(integrationSyncRuns)
          .set({
            status: "cancelled",
            completedAt: new Date(),
            errorCode: "CONNECTION_INACTIVE",
            errorMessage: "Connection is disconnected, suspended, or revoked",
          })
          .where(eq(integrationSyncRuns.id, input.runId));
        return { claimed: false, reason: "Connection inactive" };
      }

      const now = new Date();
      const updated = await tx
        .update(integrationSyncRuns)
        .set({
          status: "running",
          pgBossJobId: input.pgBossJobId,
          startedAt: now,
        })
        .where(
          and(
            eq(integrationSyncRuns.id, input.runId),
            eq(integrationSyncRuns.connectionId, input.connectionId),
            inArray(integrationSyncRuns.status, ["queued", "running"]),
          ),
        )
        .returning();

      const run = updated[0];
      if (!run) {
        return { claimed: false, reason: "Sync run not queued or already cancelled" };
      }

      await tx
        .update(integrationConnections)
        .set({ lastSyncAttemptAt: now, updatedAt: now })
        .where(eq(integrationConnections.id, input.connectionId));

      return { claimed: true, run };
    });
  }

  async completeSyncRun(input: {
    runId: string;
    organizationId: string;
    connectionId: string;
    status: Extract<
      IntegrationSyncRunStatus,
      "succeeded" | "partial_failure" | "failed" | "cancelled"
    >;
    itemsSeen?: number;
    itemsIngested?: number;
    itemsSkipped?: number;
    itemsFailed?: number;
    errorCode?: string | null;
    errorMessage?: string | null;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const now = new Date();
      const safeErrorMsg = input.errorMessage
        ? redactSecretText(input.errorMessage).slice(0, 500)
        : null;

      await tx
        .update(integrationSyncRuns)
        .set({
          status: input.status,
          itemsSeen: input.itemsSeen ?? 0,
          itemsIngested: input.itemsIngested ?? 0,
          itemsSkipped: input.itemsSkipped ?? 0,
          itemsFailed: input.itemsFailed ?? 0,
          errorCode: input.errorCode ?? null,
          errorMessage: safeErrorMsg,
          completedAt: now,
        })
        .where(
          and(
            eq(integrationSyncRuns.id, input.runId),
            eq(integrationSyncRuns.organizationId, input.organizationId),
            ne(integrationSyncRuns.status, "cancelled"),
          ),
        );

      const connRows = await tx
        .select({ status: integrationConnections.status })
        .from(integrationConnections)
        .where(
          and(
            eq(integrationConnections.id, input.connectionId),
            eq(integrationConnections.organizationId, input.organizationId),
          ),
        )
        .limit(1);

      const connStatus = connRows[0]?.status;
      if (!connStatus || connStatus === "disconnected" || connStatus === "revoked") {
        return;
      }

      if (input.status === "succeeded" || input.status === "partial_failure") {
        await tx
          .update(integrationConnections)
          .set({
            status: "active",
            lastSyncAt: now,
            lastErrorCode: input.errorCode ?? null,
            lastErrorMessage: safeErrorMsg,
            updatedAt: now,
          })
          .where(eq(integrationConnections.id, input.connectionId));
      } else if (input.status === "failed") {
        await tx
          .update(integrationConnections)
          .set({
            status: "error",
            lastErrorCode: input.errorCode ?? "SYNC_FAILED",
            lastErrorMessage: safeErrorMsg,
            updatedAt: now,
          })
          .where(eq(integrationConnections.id, input.connectionId));
      }
    });
  }

  async listSyncRuns(
    connectionId: string,
    organizationId: string,
    limit = 20,
  ): Promise<IntegrationSyncRunRow[]> {
    return this.db
      .select()
      .from(integrationSyncRuns)
      .where(
        and(
          eq(integrationSyncRuns.connectionId, connectionId),
          eq(integrationSyncRuns.organizationId, organizationId),
        ),
      )
      .orderBy(desc(integrationSyncRuns.createdAt))
      .limit(Math.max(1, Math.min(100, limit)));
  }

  async upsertCheckpoint(input: {
    organizationId: string;
    connectionId: string;
    scopeKey: string;
    checkpointType: IntegrationCheckpointType;
    cursorState: Record<string, unknown>;
    channelId?: string | null;
    resourceId?: string | null;
    webhookTokenHash?: string | null;
    channelExpiresAt?: Date | null;
    lastSyncedAt?: Date | null;
  }): Promise<IntegrationCheckpointRow> {
    return this.db.transaction(async (tx) => {
      const now = new Date();
      const rows = await tx
        .insert(integrationCheckpoints)
        .values({
          organizationId: input.organizationId,
          connectionId: input.connectionId,
          scopeKey: input.scopeKey,
          checkpointType: input.checkpointType,
          cursorState: input.cursorState,
          channelId: input.channelId ?? null,
          resourceId: input.resourceId ?? null,
          webhookTokenHash: input.webhookTokenHash ?? null,
          channelExpiresAt: input.channelExpiresAt ?? null,
          lastSyncedAt: input.lastSyncedAt ?? now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [integrationCheckpoints.connectionId, integrationCheckpoints.scopeKey],
          set: {
            checkpointType: input.checkpointType,
            cursorState: input.cursorState,
            channelId: input.channelId ?? null,
            resourceId: input.resourceId ?? null,
            webhookTokenHash: input.webhookTokenHash ?? null,
            channelExpiresAt: input.channelExpiresAt ?? null,
            lastSyncedAt: input.lastSyncedAt ?? now,
            updatedAt: now,
          },
        })
        .returning();

      const row = rows[0];
      if (!row) {
        throw new Error("Failed to upsert integration checkpoint");
      }
      return row;
    });
  }

  async getCheckpoint(
    connectionId: string,
    scopeKey: string,
    organizationId: string,
  ): Promise<IntegrationCheckpointRow | null> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(integrationCheckpoints)
        .where(
          and(
            eq(integrationCheckpoints.connectionId, connectionId),
            eq(integrationCheckpoints.scopeKey, scopeKey),
            eq(integrationCheckpoints.organizationId, organizationId),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    });
  }

  async listCheckpoints(
    connectionId: string,
    organizationId: string,
  ): Promise<IntegrationCheckpointRow[]> {
    return this.db
      .select()
      .from(integrationCheckpoints)
      .where(
        and(
          eq(integrationCheckpoints.connectionId, connectionId),
          eq(integrationCheckpoints.organizationId, organizationId),
        ),
      )
      .orderBy(desc(integrationCheckpoints.updatedAt));
  }

  async deleteCheckpoint(
    connectionId: string,
    scopeKey: string,
    organizationId: string,
  ): Promise<void> {
    await this.db.transaction((tx) =>
      tx
        .delete(integrationCheckpoints)
        .where(
          and(
            eq(integrationCheckpoints.connectionId, connectionId),
            eq(integrationCheckpoints.scopeKey, scopeKey),
            eq(integrationCheckpoints.organizationId, organizationId),
          ),
        ),
    );
  }

  async listExpiringWatchCheckpoints(beforeDate: Date): Promise<IntegrationCheckpointRow[]> {
    return this.db.transaction((tx) =>
      tx
        .select()
        .from(integrationCheckpoints)
        .where(
          and(
            eq(integrationCheckpoints.checkpointType, "channel_watch"),
            isNotNull(integrationCheckpoints.channelExpiresAt),
            lt(integrationCheckpoints.channelExpiresAt, beforeDate),
          ),
        ),
    );
  }

  async ingestEvent(input: IngestEventInput): Promise<{
    event: IntegrationEventRow;
    inserted: boolean;
    supersededCount: number;
  }> {
    return this.db.transaction(async (tx) => {
      const retentionDays = input.retentionDays ?? 90;
      const retainUntil = new Date(Date.now() + retentionDays * 86_400_000);

      const insertedRows = await tx
        .insert(integrationEvents)
        .values({
          organizationId: input.organizationId,
          connectionId: input.connectionId,
          connectorType: input.connectorType,
          externalEventId: input.externalEventId,
          externalResourceId: input.externalResourceId ?? null,
          eventType: input.eventType,
          sourceRevision: input.sourceRevision ?? null,
          sourceOccurredAt: input.sourceOccurredAt ?? null,
          verifiedMetadata: input.verifiedMetadata ?? {},
          coalesceKey: input.coalesceKey ?? null,
          status: "queued",
          retainUntil,
        })
        .onConflictDoNothing({
          target: [integrationEvents.connectionId, integrationEvents.externalEventId],
        })
        .returning();

      const newRow = insertedRows[0];
      if (!newRow) {
        const existingRows = await tx
          .select()
          .from(integrationEvents)
          .where(
            and(
              eq(integrationEvents.connectionId, input.connectionId),
              eq(integrationEvents.externalEventId, input.externalEventId),
              eq(integrationEvents.organizationId, input.organizationId),
            ),
          )
          .limit(1);
        const existing = existingRows[0];
        if (!existing) {
          throw new Error("Event conflict occurred without visible existing row");
        }
        return { event: existing, inserted: false, supersededCount: 0 };
      }

      // Coalesce older queued events sharing the same coalesceKey cleanly (Onyx EventInbox pattern)
      let supersededCount = 0;
      if (input.coalesceKey) {
        const supersededRows = await tx
          .update(integrationEvents)
          .set({
            status: "superseded",
            processedAt: new Date(),
          })
          .where(
            and(
              eq(integrationEvents.connectionId, input.connectionId),
              eq(integrationEvents.organizationId, input.organizationId),
              eq(integrationEvents.coalesceKey, input.coalesceKey),
              eq(integrationEvents.status, "queued"),
              ne(integrationEvents.id, newRow.id),
            ),
          )
          .returning({ id: integrationEvents.id });
        supersededCount = supersededRows.length;
      }

      return { event: newRow, inserted: true, supersededCount };
    });
  }

  async findEventById(
    eventId: string,
    organizationId?: string,
  ): Promise<IntegrationEventRow | null> {
    const conditions = [eq(integrationEvents.id, eventId)];
    if (organizationId) {
      conditions.push(eq(integrationEvents.organizationId, organizationId));
    }
    const rows = await this.db
      .select()
      .from(integrationEvents)
      .where(and(...conditions))
      .limit(1);
    return rows[0] ?? null;
  }

  async claimEvent(
    eventId: string,
    connectionId: string,
    organizationId: string,
  ): Promise<{ claimed: true; event: IntegrationEventRow } | { claimed: false; reason: string }> {
    return this.db.transaction(async (tx) => {
      const updated = await tx
        .update(integrationEvents)
        .set({ status: "processing" })
        .where(
          and(
            eq(integrationEvents.id, eventId),
            eq(integrationEvents.connectionId, connectionId),
            eq(integrationEvents.organizationId, organizationId),
            inArray(integrationEvents.status, ["queued", "failed"]),
          ),
        )
        .returning();

      const event = updated[0];
      if (!event) {
        return { claimed: false, reason: "Event already processed, superseded, or locked" };
      }
      return { claimed: true, event };
    });
  }

  async completeEventSuccess(eventId: string, organizationId: string): Promise<void> {
    await this.db
      .update(integrationEvents)
      .set({
        status: "succeeded",
        processedAt: new Date(),
        errorCode: null,
        errorMessage: null,
      })
      .where(
        and(
          eq(integrationEvents.id, eventId),
          eq(integrationEvents.organizationId, organizationId),
        ),
      );
  }

  async completeEventFailure(input: {
    eventId: string;
    organizationId: string;
    retryCount: number;
    maxRetries: number;
    nextRetryAt?: Date | null;
    errorCode: string;
    errorMessage: string;
  }): Promise<{ deadLettered: boolean }> {
    const nextRetry = input.retryCount + 1;
    const deadLettered = nextRetry > input.maxRetries;
    const safeMsg = redactSecretText(input.errorMessage).slice(0, 500);

    await this.db
      .update(integrationEvents)
      .set({
        status: deadLettered ? "dead_lettered" : "failed",
        retryCount: nextRetry,
        nextRetryAt: deadLettered ? null : (input.nextRetryAt ?? null),
        errorCode: input.errorCode,
        errorMessage: safeMsg,
        ...(deadLettered ? { processedAt: new Date() } : {}),
      })
      .where(
        and(
          eq(integrationEvents.id, input.eventId),
          eq(integrationEvents.organizationId, input.organizationId),
        ),
      );

    return { deadLettered };
  }

  async listEvents(input: {
    organizationId: string;
    connectionId?: string;
    status?: IntegrationEventStatus;
    limit?: number;
  }): Promise<IntegrationEventRow[]> {
    const conditions = [eq(integrationEvents.organizationId, input.organizationId)];
    if (input.connectionId) {
      conditions.push(eq(integrationEvents.connectionId, input.connectionId));
    }
    if (input.status) {
      conditions.push(eq(integrationEvents.status, input.status));
    }
    return this.db
      .select()
      .from(integrationEvents)
      .where(and(...conditions))
      .orderBy(desc(integrationEvents.receivedAt))
      .limit(Math.max(1, Math.min(100, input.limit ?? 30)));
  }

  async upsertResourceMapping(input: {
    organizationId: string;
    connectionId: string;
    externalResourceId: string;
    externalResourceType: string;
    logicalDocumentId?: string | null;
    documentId?: string | null;
    externalRevision?: string | null;
    sourceModifiedAt?: Date | null;
    lastIngestedAt?: Date | null;
    syncState?: ExternalResourceSyncState;
    aclSnapshot?: string[];
    metadataJson?: Record<string, unknown>;
  }): Promise<ExternalResourceMappingRow> {
    return this.db.transaction(async (tx) => {
      const now = new Date();
      const rows = await tx
        .insert(externalResourceMappings)
        .values({
          organizationId: input.organizationId,
          connectionId: input.connectionId,
          externalResourceId: input.externalResourceId,
          externalResourceType: input.externalResourceType,
          logicalDocumentId: input.logicalDocumentId ?? null,
          documentId: input.documentId ?? null,
          externalRevision: input.externalRevision ?? null,
          sourceModifiedAt: input.sourceModifiedAt ?? null,
          lastIngestedAt: input.lastIngestedAt ?? null,
          syncState: input.syncState ?? "active",
          aclSnapshot: input.aclSnapshot ?? [],
          metadataJson: input.metadataJson ?? {},
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            externalResourceMappings.connectionId,
            externalResourceMappings.externalResourceId,
          ],
          set: {
            externalResourceType: input.externalResourceType,
            ...(input.logicalDocumentId !== undefined
              ? { logicalDocumentId: input.logicalDocumentId }
              : {}),
            ...(input.documentId !== undefined ? { documentId: input.documentId } : {}),
            ...(input.externalRevision !== undefined
              ? { externalRevision: input.externalRevision }
              : {}),
            ...(input.sourceModifiedAt !== undefined
              ? { sourceModifiedAt: input.sourceModifiedAt }
              : {}),
            ...(input.lastIngestedAt !== undefined ? { lastIngestedAt: input.lastIngestedAt } : {}),
            ...(input.syncState !== undefined ? { syncState: input.syncState } : {}),
            ...(input.aclSnapshot !== undefined ? { aclSnapshot: input.aclSnapshot } : {}),
            ...(input.metadataJson !== undefined ? { metadataJson: input.metadataJson } : {}),
            updatedAt: now,
          },
        })
        .returning();

      const row = rows[0];
      if (!row) {
        throw new Error("Failed to upsert external resource mapping");
      }
      return row;
    });
  }

  async findResourceMapping(
    connectionId: string,
    externalResourceId: string,
    organizationId: string,
  ): Promise<ExternalResourceMappingRow | null> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(externalResourceMappings)
        .where(
          and(
            eq(externalResourceMappings.connectionId, connectionId),
            eq(externalResourceMappings.externalResourceId, externalResourceId),
            eq(externalResourceMappings.organizationId, organizationId),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    });
  }

  async listResourceMappings(
    connectionId: string,
    organizationId: string,
    limit = 50,
  ): Promise<ExternalResourceMappingRow[]> {
    return this.db
      .select()
      .from(externalResourceMappings)
      .where(
        and(
          eq(externalResourceMappings.connectionId, connectionId),
          eq(externalResourceMappings.organizationId, organizationId),
        ),
      )
      .orderBy(desc(externalResourceMappings.updatedAt))
      .limit(Math.max(1, Math.min(500, limit)));
  }
}

function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const directCode = "code" in err ? (err as { code?: unknown }).code : undefined;
  if (directCode === "23505") {
    return true;
  }
  const cause = "cause" in err ? (err as { cause?: unknown }).cause : undefined;
  return (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    (cause as { code?: unknown }).code === "23505"
  );
}
