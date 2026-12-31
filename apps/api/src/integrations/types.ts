import type { z } from "zod";

export const CONNECTOR_AUTH_TYPES = [
  "oauth2",
  "app_installation",
  "service_account",
  "api_token",
] as const;
export type ConnectorAuthType = (typeof CONNECTOR_AUTH_TYPES)[number];

export const CONNECTOR_CAPABILITIES = [
  "validate",
  "initial_sync",
  "incremental_sync",
  "retrieve_resource",
  "process_event",
  "sync_permissions",
  "checkpoint_management",
  "watch_channels",
  "native_export",
  "revision_history",
  "shared_drives",
] as const;
export type ConnectorCapability = (typeof CONNECTOR_CAPABILITIES)[number];

export const INTEGRATION_CONNECTION_STATUSES = [
  "pending",
  "active",
  "paused",
  "error",
  "suspended",
  "revoked",
  "disconnected",
] as const;
export type IntegrationConnectionStatus = (typeof INTEGRATION_CONNECTION_STATUSES)[number];

export const INTEGRATION_SYNC_MODES = [
  "validation",
  "initial",
  "incremental",
  "event",
  "resource",
  "permissions",
  "recovery",
] as const;
export type IntegrationSyncMode = (typeof INTEGRATION_SYNC_MODES)[number];

export const INTEGRATION_SYNC_RUN_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "partial_failure",
  "failed",
  "cancelled",
] as const;
export type IntegrationSyncRunStatus = (typeof INTEGRATION_SYNC_RUN_STATUSES)[number];

export const INTEGRATION_EVENT_TYPES = [
  "resource.created",
  "resource.updated",
  "resource.deleted",
  "resource.moved",
  "resource.permission_changed",
  "source.connection_suspended",
  "source.connection_revoked",
] as const;
export type IntegrationEventType = (typeof INTEGRATION_EVENT_TYPES)[number];

export const INTEGRATION_EVENT_STATUSES = [
  "queued",
  "processing",
  "succeeded",
  "superseded",
  "failed",
  "dead_lettered",
] as const;
export type IntegrationEventStatus = (typeof INTEGRATION_EVENT_STATUSES)[number];

export const EXTERNAL_RESOURCE_SYNC_STATES = [
  "active",
  "deleted",
  "access_lost",
  "excluded",
] as const;
export type ExternalResourceSyncState = (typeof EXTERNAL_RESOURCE_SYNC_STATES)[number];

export const INTEGRATION_CHECKPOINT_TYPES = [
  "drive_changes_page_token",
  "cursor",
  "channel_watch",
  "sync_watermark",
] as const;
export type IntegrationCheckpointType = (typeof INTEGRATION_CHECKPOINT_TYPES)[number];

export interface DecryptedCredentialPayload {
  accessToken?: string;
  refreshToken?: string;
  tokenType?: string;
  scopes?: string[];
  expiresAt?: string;
  apiKey?: string;
  metadata?: Record<string, string>;
}

export interface SyncCheckpointPayload {
  scopeKey: string;
  checkpointType: IntegrationCheckpointType;
  cursorState: Record<string, unknown>;
  channelId?: string | null;
  resourceId?: string | null;
  webhookTokenHash?: string | null;
  channelExpiresAt?: Date | null;
}

export interface ConnectorExecutionContext {
  organizationId: string;
  connectionId: string;
  connectorType: string;
  config: Record<string, unknown>;
  credentials?: DecryptedCredentialPayload;
  onCredentialsRefreshed?: (credentials: DecryptedCredentialPayload) => Promise<void>;
  onCredentialsRevoked?: (reason: string) => Promise<void>;
  onResource?: (
    resource: NormalizedExternalResource,
  ) => Promise<{ skippedUnchanged: boolean; excluded?: boolean }>;
  onCheckpoint?: (checkpoint: SyncCheckpointPayload) => Promise<void>;
}

export interface NormalizedIntegrationEventInput {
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
}

export interface NormalizedExternalResource {
  externalResourceId: string;
  externalResourceType: string;
  title: string;
  canonicalUri: string | null;
  mimeType: string;
  externalRevision: string | null;
  sourceModifiedAt: Date | null;
  deleted?: boolean;
  accessLost?: boolean;
  excluded?: boolean;
  contentBytes?: Buffer;
  aclPrincipals: string[];
  metadata: Record<string, unknown>;
}

export interface SyncCheckpointPayload {
  scopeKey: string;
  checkpointType: IntegrationCheckpointType;
  cursorState: Record<string, unknown>;
  channelId?: string | null;
  resourceId?: string | null;
  webhookTokenHash?: string | null;
  channelExpiresAt?: Date | null;
}

export interface ConnectorHealthReport {
  healthy: boolean;
  status: IntegrationConnectionStatus;
  checkedAt: string;
  message: string;
  details?: Record<string, string | number | boolean>;
}

export interface IntegrationSyncResult {
  itemsSeen: number;
  itemsIngested: number;
  itemsSkipped: number;
  itemsFailed: number;
  nextCheckpoints: SyncCheckpointPayload[];
  warnings: string[];
}

export interface ConnectorOAuthScopeNotes {
  recommendedMvpScopes: string[];
  broadOrgScopes: string[];
  verificationSummary: string;
}

export interface ConnectorDescriptor<TConfig = Record<string, unknown>> {
  id: string;
  displayName: string;
  description: string;
  authType: ConnectorAuthType;
  supportedCapabilities: readonly ConnectorCapability[];
  supportedResourceTypes: readonly string[];
  supportedMimeTypes: readonly string[];
  configSchema: z.ZodType<TConfig>;
  oauthScopeNotes?: ConnectorOAuthScopeNotes;
  implementedInRuntime: boolean;
}

export interface IntegrationConnector<TConfig = Record<string, unknown>> {
  readonly descriptor: ConnectorDescriptor<TConfig>;

  validateConnection(ctx: ConnectorExecutionContext): Promise<ConnectorHealthReport>;
  connect?(ctx: ConnectorExecutionContext): Promise<{
    externalAccountId: string | null;
    grantedScopes: string[];
    initialCheckpoints: SyncCheckpointPayload[];
  }>;
  disconnect?(ctx: ConnectorExecutionContext): Promise<void>;
  reportHealth(ctx: ConnectorExecutionContext): Promise<ConnectorHealthReport>;
}

export interface InitialSyncCapable {
  runInitialSync(
    ctx: ConnectorExecutionContext,
    checkpoint: SyncCheckpointPayload | null,
  ): Promise<IntegrationSyncResult>;
}

export interface IncrementalSyncCapable {
  runIncrementalSync(
    ctx: ConnectorExecutionContext,
    checkpoint: SyncCheckpointPayload | null,
  ): Promise<IntegrationSyncResult>;
}

export interface ResourceRetrievalCapable {
  retrieveResource(
    ctx: ConnectorExecutionContext,
    externalResourceId: string,
    revision?: string | null,
  ): Promise<NormalizedExternalResource>;
}

export interface EventProcessingCapable {
  normalizeAndVerifyEvent(input: {
    headers: Record<string, string>;
    rawBody: Buffer;
    secretOrToken: string;
    connectionId: string;
    organizationId: string;
  }): Promise<NormalizedIntegrationEventInput | null>;
  processEvent(
    ctx: ConnectorExecutionContext,
    event: NormalizedIntegrationEventInput,
  ): Promise<{ handled: boolean; resource?: NormalizedExternalResource; warnings?: string[] }>;
}

export interface PermissionSyncCapable {
  retrievePermissions(
    ctx: ConnectorExecutionContext,
    externalResourceId: string,
  ): Promise<{ aclPrincipals: string[]; failClosed: boolean }>;
}

export interface WatchChannelCapable {
  ensureWatchChannel(
    ctx: ConnectorExecutionContext,
    existing: SyncCheckpointPayload | null,
  ): Promise<SyncCheckpointPayload>;
}

export function supportsCapability(
  connector: IntegrationConnector,
  cap: ConnectorCapability,
): boolean {
  return connector.descriptor.supportedCapabilities.includes(cap);
}

export function hasInitialSync(
  connector: IntegrationConnector,
): connector is IntegrationConnector & InitialSyncCapable {
  return (
    supportsCapability(connector, "initial_sync") &&
    "runInitialSync" in connector &&
    typeof connector.runInitialSync === "function"
  );
}

export function hasIncrementalSync(
  connector: IntegrationConnector,
): connector is IntegrationConnector & IncrementalSyncCapable {
  return (
    supportsCapability(connector, "incremental_sync") &&
    "runIncrementalSync" in connector &&
    typeof connector.runIncrementalSync === "function"
  );
}

export function hasResourceRetrieval(
  connector: IntegrationConnector,
): connector is IntegrationConnector & ResourceRetrievalCapable {
  return (
    supportsCapability(connector, "retrieve_resource") &&
    "retrieveResource" in connector &&
    typeof connector.retrieveResource === "function"
  );
}

export function hasEventProcessing(
  connector: IntegrationConnector,
): connector is IntegrationConnector & EventProcessingCapable {
  return (
    supportsCapability(connector, "process_event") &&
    "processEvent" in connector &&
    typeof connector.processEvent === "function"
  );
}

export function hasPermissionSync(
  connector: IntegrationConnector,
): connector is IntegrationConnector & PermissionSyncCapable {
  return (
    supportsCapability(connector, "sync_permissions") &&
    "retrievePermissions" in connector &&
    typeof connector.retrievePermissions === "function"
  );
}
