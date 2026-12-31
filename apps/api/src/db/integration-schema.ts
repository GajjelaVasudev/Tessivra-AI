import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { documents, logicalDocuments } from "./schema.js";

export const integrationConnections = pgTable(
  "integration_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    connectorType: text("connector_type").notNull(),
    connectionName: text("connection_name").notNull(),
    externalAccountId: text("external_account_id"),
    status: text("status").notNull().default("pending"),
    grantedScopes: jsonb("granted_scopes").$type<string[]>().notNull().default([]),
    configJson: jsonb("config_json").$type<Record<string, unknown>>().notNull().default({}),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    lastSyncAttemptAt: timestamp("last_sync_attempt_at", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
    lastErrorMessage: text("last_error_message"),
    createdByUserId: text("created_by_user_id"),
    disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("integration_connections_org_id_id_uq").on(table.organizationId, table.id),
    uniqueIndex("integration_connections_active_ext_uq")
      .on(table.organizationId, table.connectorType, table.externalAccountId)
      .where(sql`${table.externalAccountId} IS NOT NULL AND ${table.status} <> 'disconnected'`),
    index("integration_connections_org_status_idx").on(
      table.organizationId,
      table.status,
      table.updatedAt.desc(),
    ),
    check(
      "integration_connections_name_len_chk",
      sql`char_length(${table.connectionName}) BETWEEN 1 AND 120`,
    ),
    check(
      "integration_connections_status_chk",
      sql`${table.status} IN ('pending', 'active', 'paused', 'error', 'suspended', 'revoked', 'disconnected')`,
    ),
  ],
);

export type IntegrationConnectionRow = typeof integrationConnections.$inferSelect;
export type NewIntegrationConnectionRow = typeof integrationConnections.$inferInsert;

export const integrationCredentials = pgTable(
  "integration_credentials",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    authType: text("auth_type").notNull(),
    encryptedPayload: text("encrypted_payload").notNull(),
    encryptionKeyId: text("encryption_key_id").notNull(),
    encryptionVersion: integer("encryption_version").notNull().default(1),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    rotatedAt: timestamp("rotated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [integrationConnections.organizationId, integrationConnections.id],
      name: "integration_credentials_org_conn_fk",
    }).onDelete("cascade"),
    uniqueIndex("integration_credentials_active_conn_uq")
      .on(table.connectionId)
      .where(sql`${table.revokedAt} IS NULL`),
    index("integration_credentials_org_conn_idx").on(table.organizationId, table.connectionId),
    check(
      "integration_credentials_auth_type_chk",
      sql`${table.authType} IN ('oauth2', 'app_installation', 'service_account', 'api_token')`,
    ),
    check("integration_credentials_enc_ver_chk", sql`${table.encryptionVersion} >= 1`),
  ],
);

export type IntegrationCredentialRow = typeof integrationCredentials.$inferSelect;

export const integrationSyncRuns = pgTable(
  "integration_sync_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    syncMode: text("sync_mode").notNull(),
    status: text("status").notNull().default("queued"),
    pgBossJobId: text("pg_boss_job_id"),
    triggerEventId: uuid("trigger_event_id"),
    itemsSeen: integer("items_seen").notNull().default(0),
    itemsIngested: integer("items_ingested").notNull().default(0),
    itemsSkipped: integer("items_skipped").notNull().default(0),
    itemsFailed: integer("items_failed").notNull().default(0),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [integrationConnections.organizationId, integrationConnections.id],
      name: "integration_sync_runs_org_conn_fk",
    }).onDelete("cascade"),
    uniqueIndex("integration_sync_runs_active_sync_uq")
      .on(table.connectionId)
      .where(
        sql`${table.status} IN ('queued', 'running') AND ${table.syncMode} IN ('initial', 'incremental')`,
      ),
    index("integration_sync_runs_org_conn_created_idx").on(
      table.organizationId,
      table.connectionId,
      table.createdAt.desc(),
    ),
    check(
      "integration_sync_runs_mode_chk",
      sql`${table.syncMode} IN ('validation', 'initial', 'incremental', 'event', 'resource', 'permissions', 'recovery')`,
    ),
    check(
      "integration_sync_runs_status_chk",
      sql`${table.status} IN ('queued', 'running', 'succeeded', 'partial_failure', 'failed', 'cancelled')`,
    ),
  ],
);

export type IntegrationSyncRunRow = typeof integrationSyncRuns.$inferSelect;

export const integrationCheckpoints = pgTable(
  "integration_checkpoints",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    scopeKey: text("scope_key").notNull(),
    checkpointType: text("checkpoint_type").notNull(),
    cursorState: jsonb("cursor_state").$type<Record<string, unknown>>().notNull().default({}),
    channelId: text("channel_id"),
    resourceId: text("resource_id"),
    webhookTokenHash: text("webhook_token_hash"),
    channelExpiresAt: timestamp("channel_expires_at", { withTimezone: true }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [integrationConnections.organizationId, integrationConnections.id],
      name: "integration_checkpoints_org_conn_fk",
    }).onDelete("cascade"),
    uniqueIndex("integration_checkpoints_conn_scope_uq").on(table.connectionId, table.scopeKey),
    uniqueIndex("integration_checkpoints_channel_id_uq")
      .on(table.channelId)
      .where(sql`${table.channelId} IS NOT NULL`),
    index("integration_checkpoints_org_expires_idx").on(
      table.organizationId,
      table.channelExpiresAt,
    ),
    check(
      "integration_checkpoints_type_chk",
      sql`${table.checkpointType} IN ('drive_changes_page_token', 'cursor', 'channel_watch', 'sync_watermark')`,
    ),
  ],
);

export type IntegrationCheckpointRow = typeof integrationCheckpoints.$inferSelect;

export const integrationEvents = pgTable(
  "integration_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    connectorType: text("connector_type").notNull(),
    externalEventId: text("external_event_id").notNull(),
    externalResourceId: text("external_resource_id"),
    eventType: text("event_type").notNull(),
    sourceRevision: text("source_revision"),
    sourceOccurredAt: timestamp("source_occurred_at", { withTimezone: true }),
    receivedAt: timestamp("received_at", { withTimezone: true }).defaultNow().notNull(),
    verifiedMetadata: jsonb("verified_metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    coalesceKey: text("coalesce_key"),
    status: text("status").notNull().default("queued"),
    retryCount: integer("retry_count").notNull().default(0),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    retainUntil: timestamp("retain_until", { withTimezone: true })
      .default(sql`NOW() + INTERVAL '90 days'`)
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [integrationConnections.organizationId, integrationConnections.id],
      name: "integration_events_org_conn_fk",
    }).onDelete("cascade"),
    uniqueIndex("integration_events_conn_ext_id_uq").on(table.connectionId, table.externalEventId),
    index("integration_events_org_conn_status_idx").on(
      table.organizationId,
      table.connectionId,
      table.status,
      table.receivedAt.desc(),
    ),
    index("integration_events_retain_idx").on(table.retainUntil),
    check(
      "integration_events_type_chk",
      sql`${table.eventType} IN ('resource.created', 'resource.updated', 'resource.deleted', 'resource.moved', 'resource.permission_changed', 'source.connection_suspended', 'source.connection_revoked')`,
    ),
    check(
      "integration_events_status_chk",
      sql`${table.status} IN ('queued', 'processing', 'succeeded', 'superseded', 'failed', 'dead_lettered')`,
    ),
    check("integration_events_retry_chk", sql`${table.retryCount} >= 0`),
  ],
);

export type IntegrationEventRow = typeof integrationEvents.$inferSelect;

export const externalResourceMappings = pgTable(
  "external_resource_mappings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    externalResourceId: text("external_resource_id").notNull(),
    externalResourceType: text("external_resource_type").notNull(),
    logicalDocumentId: uuid("logical_document_id").references(() => logicalDocuments.id, {
      onDelete: "set null",
    }),
    documentId: uuid("document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    externalRevision: text("external_revision"),
    sourceModifiedAt: timestamp("source_modified_at", { withTimezone: true }),
    lastIngestedAt: timestamp("last_ingested_at", { withTimezone: true }),
    syncState: text("sync_state").notNull().default("active"),
    aclSnapshot: jsonb("acl_snapshot").$type<string[]>().notNull().default([]),
    metadataJson: jsonb("metadata_json").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [integrationConnections.organizationId, integrationConnections.id],
      name: "external_resource_mappings_org_conn_fk",
    }).onDelete("cascade"),
    uniqueIndex("external_resource_mappings_conn_res_uq").on(
      table.connectionId,
      table.externalResourceId,
    ),
    index("external_resource_mappings_org_doc_idx").on(table.organizationId, table.documentId),
    index("external_resource_mappings_org_logical_idx").on(
      table.organizationId,
      table.logicalDocumentId,
    ),
    check(
      "external_resource_mappings_state_chk",
      sql`${table.syncState} IN ('active', 'deleted', 'access_lost', 'excluded')`,
    ),
  ],
);

export type ExternalResourceMappingRow = typeof externalResourceMappings.$inferSelect;

export const integrationOauthStates = pgTable(
  "integration_oauth_states",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: text("organization_id").notNull(),
    userId: text("user_id").notNull(),
    connectorType: text("connector_type").notNull(),
    connectionId: uuid("connection_id"),
    stateHash: text("state_hash").notNull(),
    encryptedPkceVerifier: text("encrypted_pkce_verifier").notNull(),
    oauthScopeProfile: text("oauth_scope_profile").notNull().default("drive.file"),
    requestedScopes: jsonb("requested_scopes").$type<string[]>().notNull().default([]),
    connectionName: text("connection_name").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [integrationConnections.organizationId, integrationConnections.id],
      name: "integration_oauth_states_org_conn_fk",
    }).onDelete("cascade"),
    uniqueIndex("integration_oauth_states_hash_uq").on(table.stateHash),
    index("integration_oauth_states_org_expires_idx").on(table.organizationId, table.expiresAt),
    check(
      "integration_oauth_states_scope_chk",
      sql`${table.oauthScopeProfile} IN ('drive.file', 'drive.readonly')`,
    ),
  ],
);

export type IntegrationOauthStateRow = typeof integrationOauthStates.$inferSelect;
