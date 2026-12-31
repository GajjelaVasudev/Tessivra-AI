import crypto from "node:crypto";
import type { IntegrationRepository } from "../db/integration-repository.js";
import type {
  ExternalResourceMappingRow,
  IntegrationCheckpointRow,
  IntegrationConnectionRow,
  IntegrationEventRow,
  IntegrationSyncRunRow,
} from "../db/integration-schema.js";
import type { CredentialVault } from "../integrations/credentials.js";
import { redactSecretText } from "../integrations/credentials.js";
import { GoogleDriveConfigSchema } from "../integrations/descriptors/google-drive.js";
import type { NormalizedEventInboxService } from "../integrations/event-inbox.js";
import type { DriveFolderItem, GoogleDriveApiClient } from "../integrations/google-drive/client.js";
import { GoogleDriveConnector } from "../integrations/google-drive/connector.js";
import {
  GoogleOAuthRevokedError,
  type GoogleDriveScopeProfile,
  type GoogleOAuthService,
} from "../integrations/google-drive/oauth.js";
import type { ConnectorCatalogItemDto, ConnectorRegistry } from "../integrations/registry.js";
import type { DecryptedCredentialPayload, IntegrationSyncMode } from "../integrations/types.js";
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

export interface IntegrationResourceMappingDto {
  id: string;
  externalResourceId: string;
  externalResourceType: string;
  documentId: string | null;
  logicalDocumentId: string | null;
  externalRevision: string | null;
  syncState: string;
  sourceModifiedAt: string | null;
  lastIngestedAt: string | null;
  title: string | null;
}

export interface IntegrationCheckpointSummaryDto {
  hasIncrementalCursor: boolean;
  lastCursorSyncAt: string | null;
  watchChannelActive: boolean;
  watchChannelExpiresAt: string | null;
}

function toResourceMappingDto(row: ExternalResourceMappingRow): IntegrationResourceMappingDto {
  const title =
    typeof row.metadataJson.driveFileName === "string" ? row.metadataJson.driveFileName : null;
  return {
    id: row.id,
    externalResourceId: row.externalResourceId,
    externalResourceType: row.externalResourceType,
    documentId: row.documentId,
    logicalDocumentId: row.logicalDocumentId,
    externalRevision: row.externalRevision,
    syncState: row.syncState,
    sourceModifiedAt: row.sourceModifiedAt ? row.sourceModifiedAt.toISOString() : null,
    lastIngestedAt: row.lastIngestedAt ? row.lastIngestedAt.toISOString() : null,
    title,
  };
}

function buildCheckpointSummary(
  checkpoints: readonly IntegrationCheckpointRow[],
): IntegrationCheckpointSummaryDto {
  const cursorCp = checkpoints.find((c) => c.scopeKey === "default");
  const watchCp = checkpoints.find((c) => c.scopeKey === "watch_channel");
  const nowMs = Date.now();
  const watchActive = Boolean(
    watchCp?.channelId && watchCp.channelExpiresAt && watchCp.channelExpiresAt.getTime() > nowMs,
  );
  return {
    hasIncrementalCursor: Boolean(
      cursorCp &&
      typeof cursorCp.cursorState.startPageToken === "string" &&
      cursorCp.cursorState.startPageToken.trim(),
    ),
    lastCursorSyncAt: cursorCp?.lastSyncedAt ? cursorCp.lastSyncedAt.toISOString() : null,
    watchChannelActive: watchActive,
    watchChannelExpiresAt: watchCp?.channelExpiresAt
      ? watchCp.channelExpiresAt.toISOString()
      : null,
  };
}

export interface IntegrationServiceDependencies {
  repository: IntegrationRepository;
  registry: ConnectorRegistry;
  vault: CredentialVault;
  queue: IntegrationQueue;
  googleOAuthService?: GoogleOAuthService;
  googleDriveClient?: GoogleDriveApiClient;
  inboxService?: NormalizedEventInboxService;
  resolveWebhookChannel?: (channelId: string) => Promise<{
    organizationId: string;
    connectionId: string;
    webhookTokenHash: string;
  } | null>;
  listExpiringWatchTargets?: (beforeDate: Date) => Promise<
    Array<{
      organizationId: string;
      connectionId: string;
      scopeKey: string;
    }>
  >;
  runInOrgTransaction?: <T>(organizationId: string, fn: () => Promise<T>) => Promise<T>;
}

export class IntegrationService {
  private readonly repository: IntegrationRepository;
  private readonly registry: ConnectorRegistry;
  private readonly vault: CredentialVault;
  private readonly queue: IntegrationQueue;
  private readonly googleOAuthService: GoogleOAuthService | undefined;
  private readonly googleDriveClient: GoogleDriveApiClient | undefined;
  private readonly inboxService: NormalizedEventInboxService | undefined;
  private readonly resolveWebhookChannel:
    IntegrationServiceDependencies["resolveWebhookChannel"] | undefined;
  private readonly listExpiringWatchTargets:
    IntegrationServiceDependencies["listExpiringWatchTargets"] | undefined;
  private readonly runInOrgTransaction:
    IntegrationServiceDependencies["runInOrgTransaction"] | undefined;

  constructor({
    repository,
    registry,
    vault,
    queue,
    googleOAuthService,
    googleDriveClient,
    inboxService,
    resolveWebhookChannel,
    listExpiringWatchTargets,
    runInOrgTransaction,
  }: IntegrationServiceDependencies) {
    this.repository = repository;
    this.registry = registry;
    this.vault = vault;
    this.queue = queue;
    this.googleOAuthService = googleOAuthService;
    this.googleDriveClient = googleDriveClient;
    this.inboxService = inboxService;
    this.resolveWebhookChannel = resolveWebhookChannel;
    this.listExpiringWatchTargets = listExpiringWatchTargets;
    this.runInOrgTransaction = runInOrgTransaction;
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
    checkpointSummary: IntegrationCheckpointSummaryDto;
    syncedResources: IntegrationResourceMappingDto[];
  }> {
    const conn = await this.repository.findConnectionById(connectionId, organizationId);
    if (!conn) {
      throw new AppError(404, "CONNECTION_NOT_FOUND", "Integration connection not found");
    }
    const [cred, runs, events, checkpoints, mappings] = await Promise.all([
      this.repository.getActiveCredential(conn.id, organizationId),
      this.repository.listSyncRuns(conn.id, organizationId, 20),
      this.repository.listEvents({ organizationId, connectionId: conn.id, limit: 30 }),
      this.repository.listCheckpoints(conn.id, organizationId),
      this.repository.listResourceMappings(conn.id, organizationId, 50),
    ]);

    return {
      connection: toConnectionDto(conn, Boolean(cred)),
      recentRuns: runs.map(toSyncRunDto),
      recentEvents: events.map(toEventDto),
      checkpointSummary: buildCheckpointSummary(checkpoints),
      syncedResources: mappings.map(toResourceMappingDto),
    };
  }

  async getConnectionStatus(
    connectionId: string,
    organizationId: string,
  ): Promise<{
    connection: IntegrationConnectionDto;
    recentRuns: IntegrationSyncRunDto[];
    recentErrors: IntegrationEventDto[];
    checkpointSummary: IntegrationCheckpointSummaryDto;
    resourceCounts: { active: number; deleted: number; excluded: number; accessLost: number };
  }> {
    const conn = await this.repository.findConnectionById(connectionId, organizationId);
    if (!conn) {
      throw new AppError(404, "CONNECTION_NOT_FOUND", "Integration connection not found");
    }
    const [cred, runs, failedEvents, deadLetterEvents, checkpoints, mappings] = await Promise.all([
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
      this.repository.listCheckpoints(conn.id, organizationId),
      this.repository.listResourceMappings(conn.id, organizationId, 200),
    ]);

    const resourceCounts = { active: 0, deleted: 0, excluded: 0, accessLost: 0 };
    for (const m of mappings) {
      if (m.syncState === "active") resourceCounts.active += 1;
      else if (m.syncState === "deleted") resourceCounts.deleted += 1;
      else if (m.syncState === "excluded") resourceCounts.excluded += 1;
      else if (m.syncState === "access_lost") resourceCounts.accessLost += 1;
    }

    return {
      connection: toConnectionDto(conn, Boolean(cred)),
      recentRuns: runs.map(toSyncRunDto),
      recentErrors: [...deadLetterEvents, ...failedEvents].map(toEventDto),
      checkpointSummary: buildCheckpointSummary(checkpoints),
      resourceCounts,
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
    const cred = await this.repository.getActiveCredential(existing.id, organizationId);
    const decrypted = cred
      ? this.vault.decrypt(cred.encryptedPayload, {
          organizationId,
          connectionId: existing.id,
          authType: cred.authType,
        })
      : undefined;

    // Best-effort cleanup of any active webhook watch channel prior to revoking OAuth tokens
    if (
      existing.connectorType === "google_drive" &&
      this.googleDriveClient &&
      decrypted?.accessToken
    ) {
      const watchCp = await this.repository.getCheckpoint(
        existing.id,
        "watch_channel",
        organizationId,
      );
      if (watchCp?.channelId && watchCp.resourceId) {
        await this.googleDriveClient.stopChannel({
          accessToken: decrypted.accessToken,
          channelId: watchCp.channelId,
          resourceId: watchCp.resourceId,
        });
      }
      await this.repository.deleteCheckpoint(existing.id, "watch_channel", organizationId);
    }

    if (connector?.disconnect) {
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

  async startGoogleDriveOAuth(input: {
    organizationId: string;
    userId: string;
    connectionId?: string;
    connectionName?: string;
    scopeProfile?: GoogleDriveScopeProfile;
    redirectUri?: string;
  }): Promise<{
    authorizationUrl: string;
    state: string;
    expiresAt: string;
    scopeProfile: GoogleDriveScopeProfile;
  }> {
    if (!this.googleOAuthService) {
      throw new AppError(
        503,
        "GOOGLE_OAUTH_NOT_CONFIGURED",
        "Google Drive OAuth service is not configured",
      );
    }
    this.googleOAuthService.assertConfigured();

    let resolvedName = input.connectionName?.trim() || "Google Drive";
    let scopeProfile: GoogleDriveScopeProfile = input.scopeProfile ?? "drive.file";

    if (input.connectionId) {
      const existing = await this.repository.findConnectionById(
        input.connectionId,
        input.organizationId,
      );
      if (!existing || existing.connectorType !== "google_drive") {
        throw new AppError(404, "CONNECTION_NOT_FOUND", "Google Drive connection not found");
      }
      resolvedName = existing.connectionName;
      if (!input.scopeProfile) {
        const parsedCfg = GoogleDriveConfigSchema.safeParse(existing.configJson);
        if (parsedCfg.success) {
          scopeProfile = parsedCfg.data.oauthScopeProfile;
        }
      }
    }

    const oauthStateId = crypto.randomUUID();
    const authRequest = this.googleOAuthService.createAuthorizationRequest({
      stateId: oauthStateId,
      scopeProfile,
      ...(input.redirectUri ? { redirectUri: input.redirectUri } : {}),
    });

    const encryptedVerifier = this.vault.encrypt(
      { apiKey: authRequest.codeVerifier },
      {
        organizationId: input.organizationId,
        connectionId: oauthStateId,
        authType: "oauth2",
      },
    );

    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    await this.repository.createOAuthState({
      id: oauthStateId,
      organizationId: input.organizationId,
      userId: input.userId,
      connectorType: "google_drive",
      connectionId: input.connectionId ?? null,
      stateHash: authRequest.stateHash,
      encryptedPkceVerifier: encryptedVerifier.encryptedPayload,
      oauthScopeProfile: scopeProfile,
      requestedScopes: authRequest.requestedScopes,
      connectionName: resolvedName,
      redirectUri: authRequest.redirectUri,
      expiresAt,
    });

    return {
      authorizationUrl: authRequest.authorizationUrl,
      state: authRequest.state,
      expiresAt: expiresAt.toISOString(),
      scopeProfile,
    };
  }

  async completeGoogleDriveOAuth(input: {
    organizationId: string;
    userId: string;
    state: string;
    code: string;
  }): Promise<{ connection: IntegrationConnectionDto }> {
    if (!this.googleOAuthService) {
      throw new AppError(
        503,
        "GOOGLE_OAUTH_NOT_CONFIGURED",
        "Google Drive OAuth service is not configured",
      );
    }
    this.googleOAuthService.assertConfigured();

    const verifiedState = this.googleOAuthService.verifyStateToken(input.state);
    const consumed = await this.repository.consumeOAuthState({
      stateHash: verifiedState.stateHash,
      organizationId: input.organizationId,
      userId: input.userId,
    });

    if (!consumed) {
      throw new AppError(
        403,
        "INVALID_OAUTH_STATE",
        "Google OAuth state is invalid, expired, already used, or belongs to a different session/organization",
      );
    }

    const decryptedPkce = this.vault.decrypt(consumed.encryptedPkceVerifier, {
      organizationId: input.organizationId,
      connectionId: consumed.id,
      authType: "oauth2",
    });
    const codeVerifier = decryptedPkce.apiKey;
    if (!codeVerifier) {
      throw new AppError(500, "PKCE_VERIFIER_MISSING", "Stored PKCE code verifier is missing");
    }

    const tokens = await this.googleOAuthService.exchangeCode({
      code: input.code,
      codeVerifier,
      redirectUri: consumed.redirectUri,
      fallbackScopes: consumed.requestedScopes,
    });

    const externalAccountId = tokens.accountEmail ?? tokens.accountSubject ?? null;
    const baseConfig = GoogleDriveConfigSchema.parse({
      oauthScopeProfile: consumed.oauthScopeProfile,
    });

    let targetConnection: IntegrationConnectionRow | null = null;

    if (consumed.connectionId) {
      const existing = await this.repository.findConnectionById(
        consumed.connectionId,
        input.organizationId,
      );
      if (existing) {
        targetConnection = await this.repository.updateConnectionAccount({
          id: existing.id,
          organizationId: input.organizationId,
          externalAccountId,
          grantedScopes: tokens.grantedScopes,
          status: "active",
          configJson: {
            ...existing.configJson,
            oauthScopeProfile: consumed.oauthScopeProfile,
            ...(tokens.accountEmail ? { connectedAccountEmail: tokens.accountEmail } : {}),
            ...(tokens.accountName ? { connectedAccountName: tokens.accountName } : {}),
          },
        });
      }
    }

    if (!targetConnection && externalAccountId) {
      const existingOrgConnections = await this.repository.listConnections(input.organizationId);
      const matchingAccountConn = existingOrgConnections.find(
        (c) =>
          c.connectorType === "google_drive" &&
          c.externalAccountId === externalAccountId &&
          c.status !== "disconnected",
      );
      if (matchingAccountConn) {
        targetConnection = await this.repository.updateConnectionAccount({
          id: matchingAccountConn.id,
          organizationId: input.organizationId,
          externalAccountId,
          grantedScopes: tokens.grantedScopes,
          status: "active",
          configJson: {
            ...matchingAccountConn.configJson,
            oauthScopeProfile: consumed.oauthScopeProfile,
            ...(tokens.accountEmail ? { connectedAccountEmail: tokens.accountEmail } : {}),
            ...(tokens.accountName ? { connectedAccountName: tokens.accountName } : {}),
          },
        });
      }
    }

    if (!targetConnection) {
      targetConnection = await this.repository.createConnection({
        organizationId: input.organizationId,
        connectorType: "google_drive",
        connectionName: consumed.connectionName,
        externalAccountId,
        status: "active",
        grantedScopes: tokens.grantedScopes,
        configJson: {
          ...baseConfig,
          ...(tokens.accountEmail ? { connectedAccountEmail: tokens.accountEmail } : {}),
          ...(tokens.accountName ? { connectedAccountName: tokens.accountName } : {}),
        },
        createdByUserId: input.userId,
      });
    }

    const secretPayload: DecryptedCredentialPayload = {
      accessToken: tokens.accessToken,
      ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
      tokenType: tokens.tokenType,
      scopes: tokens.grantedScopes,
      ...(tokens.expiresAt ? { expiresAt: tokens.expiresAt } : {}),
      metadata: {
        ...(tokens.accountEmail ? { accountEmail: tokens.accountEmail } : {}),
        ...(tokens.accountSubject ? { accountSubject: tokens.accountSubject } : {}),
      },
    };

    const envelope = this.vault.encrypt(secretPayload, {
      organizationId: input.organizationId,
      connectionId: targetConnection.id,
      authType: "oauth2",
    });

    await this.repository.upsertActiveCredential({
      organizationId: input.organizationId,
      connectionId: targetConnection.id,
      authType: "oauth2",
      encryptedPayload: envelope.encryptedPayload,
      encryptionKeyId: envelope.encryptionKeyId,
      encryptionVersion: envelope.encryptionVersion,
      tokenExpiresAt: tokens.expiresAt ? new Date(tokens.expiresAt) : null,
    });

    return {
      connection: toConnectionDto(targetConnection, true),
    };
  }

  private async getAuthorizedGoogleAccessToken(
    conn: IntegrationConnectionRow,
    organizationId: string,
  ): Promise<string> {
    if (!this.googleOAuthService || !this.googleDriveClient) {
      throw new AppError(
        503,
        "GOOGLE_DRIVE_UNAVAILABLE",
        "Google Drive API client or OAuth service is not configured",
      );
    }

    const credRow = await this.repository.getActiveCredential(conn.id, organizationId);
    if (!credRow) {
      throw new AppError(
        401,
        "GOOGLE_CREDENTIALS_MISSING",
        "Connect a Google account via OAuth before querying Drive resources",
      );
    }

    const decrypted = this.vault.decrypt(credRow.encryptedPayload, {
      organizationId,
      connectionId: conn.id,
      authType: credRow.authType,
    });

    try {
      const valid = await this.googleOAuthService.ensureValidCredentials(decrypted);
      if (valid.refreshed) {
        const refreshedEnv = this.vault.encrypt(valid.credentials, {
          organizationId,
          connectionId: conn.id,
          authType: credRow.authType,
        });
        await this.repository.upsertActiveCredential({
          organizationId,
          connectionId: conn.id,
          authType: credRow.authType,
          encryptedPayload: refreshedEnv.encryptedPayload,
          encryptionKeyId: refreshedEnv.encryptionKeyId,
          encryptionVersion: refreshedEnv.encryptionVersion,
          tokenExpiresAt: valid.credentials.expiresAt
            ? new Date(valid.credentials.expiresAt)
            : null,
        });
      }
      if (!valid.credentials.accessToken) {
        throw new GoogleOAuthRevokedError();
      }
      return valid.credentials.accessToken;
    } catch (err: unknown) {
      if (err instanceof GoogleOAuthRevokedError) {
        await this.markConnectionRevoked(conn.id, organizationId, err.message);
      }
      throw err;
    }
  }

  async markConnectionRevoked(
    connectionId: string,
    organizationId: string,
    reason: string,
  ): Promise<void> {
    await this.repository.revokeCredentials(connectionId, organizationId);
    await this.repository.updateConnectionHealth({
      id: connectionId,
      organizationId,
      status: "revoked",
      errorCode: "GOOGLE_OAUTH_REVOKED",
      errorMessage: reason,
    });
  }

  async listGoogleDriveFolders(input: {
    connectionId: string;
    organizationId: string;
    parentFolderId?: string;
    query?: string;
    pageToken?: string;
  }): Promise<{ folders: DriveFolderItem[]; nextPageToken: string | null }> {
    const conn = await this.repository.findConnectionById(input.connectionId, input.organizationId);
    if (!conn || conn.connectorType !== "google_drive") {
      throw new AppError(404, "CONNECTION_NOT_FOUND", "Google Drive connection not found");
    }
    if (conn.status === "disconnected" || conn.status === "revoked") {
      throw new AppError(
        409,
        "CONNECTION_INACTIVE",
        "Disconnected or revoked connections cannot list folders; reconnect Google Drive first",
      );
    }

    const driveClient = this.googleDriveClient;
    if (!driveClient) {
      throw new AppError(
        503,
        "GOOGLE_DRIVE_UNAVAILABLE",
        "Google Drive API client is not configured",
      );
    }

    const config = GoogleDriveConfigSchema.parse(conn.configJson);
    const accessToken = await this.getAuthorizedGoogleAccessToken(conn, input.organizationId);
    return driveClient.listFolders({
      accessToken,
      ...(input.parentFolderId ? { parentFolderId: input.parentFolderId } : {}),
      ...(input.query ? { query: input.query } : {}),
      ...(input.pageToken ? { pageToken: input.pageToken } : {}),
      includeSharedDrives: config.includeSharedDrives,
    });
  }

  async updateGoogleDriveFolders(input: {
    connectionId: string;
    organizationId: string;
    folderIds: string[];
    includeSubfolders?: boolean;
    mode?: "merge" | "replace";
  }): Promise<{ connection: IntegrationConnectionDto }> {
    const conn = await this.repository.findConnectionById(input.connectionId, input.organizationId);
    if (!conn || conn.connectorType !== "google_drive") {
      throw new AppError(404, "CONNECTION_NOT_FOUND", "Google Drive connection not found");
    }
    if (conn.status === "disconnected" || conn.status === "revoked") {
      throw new AppError(
        409,
        "CONNECTION_INACTIVE",
        "Cannot update folder selection on an inactive connection",
      );
    }

    const driveClient = this.googleDriveClient;
    if (!driveClient) {
      throw new AppError(
        503,
        "GOOGLE_DRIVE_UNAVAILABLE",
        "Google Drive API client is not configured",
      );
    }

    const uniqueFolderIds = Array.from(
      new Set(input.folderIds.map((f) => f.trim()).filter(Boolean)),
    );
    const existingConfig = GoogleDriveConfigSchema.parse(conn.configJson);
    const accessToken = await this.getAuthorizedGoogleAccessToken(conn, input.organizationId);

    const validatedFolders: Array<{ id: string; name: string; driveId: string | null }> = [];
    for (const folderId of uniqueFolderIds) {
      const folderMeta = await driveClient.getFolderMetadata({
        accessToken,
        folderId,
        includeSharedDrives: existingConfig.includeSharedDrives,
      });
      validatedFolders.push({
        id: folderMeta.id,
        name: folderMeta.name,
        driveId: folderMeta.driveId,
      });
    }

    const mergedFoldersMap = new Map<
      string,
      { id: string; name: string; driveId: string | null }
    >();
    if ((input.mode ?? "merge") === "merge") {
      for (const prev of existingConfig.selectedFolders) {
        mergedFoldersMap.set(prev.id, {
          id: prev.id,
          name: prev.name ?? prev.id,
          driveId: prev.driveId ?? null,
        });
      }
      for (const prevId of existingConfig.folderAllowList) {
        if (!mergedFoldersMap.has(prevId)) {
          mergedFoldersMap.set(prevId, { id: prevId, name: prevId, driveId: null });
        }
      }
    }
    for (const folder of validatedFolders) {
      mergedFoldersMap.set(folder.id, folder);
    }
    const finalFolders = Array.from(mergedFoldersMap.values()).slice(0, 100);

    const nextConfig = GoogleDriveConfigSchema.parse({
      ...conn.configJson,
      folderAllowList: finalFolders.map((f) => f.id),
      selectedFolders: finalFolders,
      ...(input.includeSubfolders !== undefined
        ? { includeSubfolders: input.includeSubfolders }
        : {}),
    });

    const updated = await this.repository.updateConnectionConfig({
      id: conn.id,
      organizationId: input.organizationId,
      configJson: {
        ...conn.configJson,
        ...nextConfig,
      },
    });
    const cred = await this.repository.getActiveCredential(conn.id, input.organizationId);
    return {
      connection: toConnectionDto(updated ?? conn, Boolean(cred)),
    };
  }

  async registerGoogleDriveWatchChannel(
    connectionId: string,
    organizationId: string,
  ): Promise<{ channelId: string; expiresAt: string | null }> {
    const conn = await this.repository.findConnectionById(connectionId, organizationId);
    if (!conn || conn.connectorType !== "google_drive") {
      throw new AppError(404, "CONNECTION_NOT_FOUND", "Google Drive connection not found");
    }
    if (conn.status !== "active") {
      throw new AppError(
        409,
        "CONNECTION_INACTIVE",
        "Only active Google Drive connections can register webhook watch channels",
      );
    }

    const connector = this.registry.require("google_drive");
    if (!(connector instanceof GoogleDriveConnector)) {
      throw new AppError(500, "GOOGLE_DRIVE_CONNECTOR_INVALID", "Drive connector unavailable");
    }

    const credRow = await this.repository.getActiveCredential(conn.id, organizationId);
    if (!credRow) {
      throw new AppError(401, "GOOGLE_CREDENTIALS_MISSING", "Google OAuth credentials missing");
    }
    const decrypted = this.vault.decrypt(credRow.encryptedPayload, {
      organizationId,
      connectionId: conn.id,
      authType: credRow.authType,
    });
    const existingWatch = await this.repository.getCheckpoint(
      conn.id,
      "watch_channel",
      organizationId,
    );
    const existingCursor = await this.repository.getCheckpoint(conn.id, "default", organizationId);

    const watchCp = await connector.ensureWatchChannel(
      {
        organizationId,
        connectionId: conn.id,
        connectorType: conn.connectorType,
        config: conn.configJson,
        credentials: decrypted,
        onCredentialsRefreshed: async (nextCreds) => {
          const env = this.vault.encrypt(nextCreds, {
            organizationId,
            connectionId: conn.id,
            authType: credRow.authType,
          });
          await this.repository.upsertActiveCredential({
            organizationId,
            connectionId: conn.id,
            authType: credRow.authType,
            encryptedPayload: env.encryptedPayload,
            encryptionKeyId: env.encryptionKeyId,
            encryptionVersion: env.encryptionVersion,
            tokenExpiresAt: nextCreds.expiresAt ? new Date(nextCreds.expiresAt) : null,
          });
        },
      },
      existingWatch
        ? {
            scopeKey: existingWatch.scopeKey,
            checkpointType: "channel_watch",
            cursorState: existingWatch.cursorState,
            channelId: existingWatch.channelId,
            resourceId: existingWatch.resourceId,
            webhookTokenHash: existingWatch.webhookTokenHash,
            channelExpiresAt: existingWatch.channelExpiresAt,
          }
        : existingCursor
          ? {
              scopeKey: "default",
              checkpointType: "drive_changes_page_token",
              cursorState: existingCursor.cursorState,
            }
          : null,
    );

    const persisted = await this.repository.upsertCheckpoint({
      organizationId,
      connectionId: conn.id,
      scopeKey: watchCp.scopeKey,
      checkpointType: watchCp.checkpointType,
      cursorState: watchCp.cursorState,
      channelId: watchCp.channelId ?? null,
      resourceId: watchCp.resourceId ?? null,
      webhookTokenHash: watchCp.webhookTokenHash ?? null,
      channelExpiresAt: watchCp.channelExpiresAt ?? null,
      lastSyncedAt: new Date(),
    });

    return {
      channelId: persisted.channelId ?? "",
      expiresAt: persisted.channelExpiresAt ? persisted.channelExpiresAt.toISOString() : null,
    };
  }

  async handleGoogleDriveWebhook(input: {
    headers: Record<string, string>;
    rawBody: Buffer;
  }): Promise<{
    acknowledged: boolean;
    action: "sync_handshake" | "queued" | "duplicate" | "coalesced";
  }> {
    const channelId = (input.headers["x-goog-channel-id"] ?? "").trim();
    if (!channelId) {
      throw new AppError(400, "MISSING_CHANNEL_ID", "Missing X-Goog-Channel-ID header");
    }
    if (!this.resolveWebhookChannel || !this.inboxService || !this.runInOrgTransaction) {
      throw new AppError(
        503,
        "WEBHOOK_HANDLER_UNCONFIGURED",
        "Google Drive webhook receiver dependencies are not configured",
      );
    }

    const target = await this.resolveWebhookChannel(channelId);
    if (!target) {
      throw new AppError(404, "UNKNOWN_WATCH_CHANNEL", "Google Drive watch channel not found");
    }

    return this.runInOrgTransaction(target.organizationId, async () => {
      const conn = await this.repository.findConnectionById(
        target.connectionId,
        target.organizationId,
      );
      if (!conn || conn.status !== "active") {
        throw new AppError(409, "CONNECTION_INACTIVE", "Watch channel connection is not active");
      }

      const connector = this.registry.require("google_drive");
      if (!(connector instanceof GoogleDriveConnector)) {
        throw new AppError(500, "GOOGLE_DRIVE_CONNECTOR_INVALID", "Drive connector unavailable");
      }

      const inboxService = this.inboxService;
      if (!inboxService) {
        throw new AppError(503, "WEBHOOK_HANDLER_UNCONFIGURED", "Event inbox unavailable");
      }

      const normalized = await connector.normalizeAndVerifyEvent({
        headers: input.headers,
        rawBody: input.rawBody,
        secretOrToken: target.webhookTokenHash,
        connectionId: target.connectionId,
        organizationId: target.organizationId,
      });

      if (!normalized) {
        return { acknowledged: true, action: "sync_handshake" as const };
      }

      const received = await inboxService.receiveNormalizedEvent(normalized);
      if (received.duplicate) {
        return { acknowledged: true, action: "duplicate" as const };
      }

      try {
        await this.triggerSync({
          connectionId: target.connectionId,
          organizationId: target.organizationId,
          mode: "incremental",
        });
        await this.repository.completeEventSuccess(received.event.id, target.organizationId);
        return { acknowledged: true, action: "queued" as const };
      } catch (err: unknown) {
        if (err instanceof AppError && err.code === "SYNC_ALREADY_IN_PROGRESS") {
          await this.repository.completeEventSuccess(received.event.id, target.organizationId);
          return { acknowledged: true, action: "coalesced" as const };
        }
        throw err;
      }
    });
  }

  async renewExpiringWatchChannels(leadTimeMs = 24 * 60 * 60 * 1000): Promise<{
    checked: number;
    renewed: number;
    failed: number;
  }> {
    if (!this.listExpiringWatchTargets || !this.runInOrgTransaction) {
      return { checked: 0, renewed: 0, failed: 0 };
    }
    const cutoff = new Date(Date.now() + leadTimeMs);
    const expiring = await this.listExpiringWatchTargets(cutoff);
    let renewed = 0;
    let failed = 0;

    for (const item of expiring) {
      try {
        await this.runInOrgTransaction(item.organizationId, () =>
          this.registerGoogleDriveWatchChannel(item.connectionId, item.organizationId),
        );
        renewed += 1;
      } catch {
        failed += 1;
      }
    }

    return {
      checked: expiring.length,
      renewed,
      failed,
    };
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
