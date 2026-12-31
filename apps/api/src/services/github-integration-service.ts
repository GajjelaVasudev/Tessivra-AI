import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import type { AppDatabase } from "../db/client.js";
import type { IntegrationRepository } from "../db/integration-repository.js";
import {
  integrationConnections,
  type ExternalResourceMappingRow,
  type IntegrationCheckpointRow,
  type IntegrationConnectionRow,
  type IntegrationEventRow,
  type IntegrationSyncRunRow,
} from "../db/integration-schema.js";
import {
  GitHubConfigSchema,
  githubDescriptor,
  GitHubRepoSelectionSchema,
  type GitHubConnectorConfig,
  type GitHubRepoSelection,
} from "../integrations/descriptors/github.js";
import type { NormalizedEventInboxService } from "../integrations/event-inbox.js";
import {
  GitHubApiError,
  verifyGitHubWebhookSignature,
  type GitHubAppAuthService,
} from "../integrations/github/app-auth.js";
import type { GitHubApiClient, GitHubRepositorySummary } from "../integrations/github/client.js";
import type { GitHubConnector } from "../integrations/github/connector.js";
import type { IntegrationQueue } from "../jobs/integration-queue.js";
import { AppError } from "../middleware/error-handler.js";

export interface GitHubSyncRunSummaryDto {
  id: string;
  syncMode: string;
  status: string;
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

export interface GitHubEventSummaryDto {
  id: string;
  eventType: string;
  externalEventId: string;
  externalResourceId: string | null;
  status: string;
  retryCount: number;
  errorCode: string | null;
  errorMessage: string | null;
  receivedAt: string;
  processedAt: string | null;
}

export interface GitHubResourceCountsDto {
  active: number;
  deleted: number;
  accessLost: number;
  excluded: number;
  failedDocuments?: number;
}

export interface GitHubResourceSummaryDto {
  id: string;
  externalResourceId: string;
  externalResourceType: string;
  syncState: string;
  canonicalUri: string | null;
  lastIngestedAt: string | null;
}

export interface GitHubCheckpointSummaryDto {
  scopeKey: string;
  lastSyncedAt: string | null;
  repoCursorCount: number;
}

export interface GitHubConnectionDto {
  id: string;
  organizationId: string;
  connectionName: string;
  installationId: string | null;
  status: string;
  config: GitHubConnectorConfig;
  lastSyncAt: string | null;
  lastSyncAttemptAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  recentRuns?: GitHubSyncRunSummaryDto[];
  recentEvents?: GitHubEventSummaryDto[];
  resourceCounts?: GitHubResourceCountsDto;
  recentResources?: GitHubResourceSummaryDto[];
  checkpointSummary?: GitHubCheckpointSummaryDto | null;
}

export interface GitHubReadinessDto {
  configured: boolean;
  webhookConfigured: boolean;
  appSlug: string | null;
  callbackUrl: string;
  requiredPermissions: readonly string[];
  connections: GitHubConnectionDto[];
}

export const UpdateGitHubRepositoriesSchema = z.object({
  selectedRepositories: z.array(GitHubRepoSelectionSchema).max(100),
  sourceTypes: z
    .array(z.enum(["docs", "pull_requests", "issues", "commits"]))
    .min(1)
    .optional(),
  docExtensions: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^\.[a-z0-9]+$/),
    )
    .max(20)
    .optional(),
  includePaths: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  excludePaths: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
  historyWindowDays: z.coerce.number().int().min(1).max(365).optional(),
});

export type UpdateGitHubRepositoriesInput = z.infer<typeof UpdateGitHubRepositoriesSchema>;

function toGitHubConnectionDto(
  row: IntegrationConnectionRow,
  details?: {
    recentRuns?: IntegrationSyncRunRow[];
    recentEvents?: IntegrationEventRow[];
    mappings?: ExternalResourceMappingRow[];
    checkpoint?: IntegrationCheckpointRow | null;
    failedDocumentsCount?: number;
  },
): GitHubConnectionDto {
  const parsed = GitHubConfigSchema.safeParse(row.configJson);
  const config = parsed.success ? parsed.data : GitHubConfigSchema.parse({});
  const recentRuns = details?.recentRuns;
  const recentEvents = details?.recentEvents;
  const mappings = details?.mappings;
  const checkpoint = details?.checkpoint;

  let resourceCounts: GitHubResourceCountsDto | undefined;
  let recentResources: GitHubResourceSummaryDto[] | undefined;
  if (mappings) {
    resourceCounts = {
      active: 0,
      deleted: 0,
      accessLost: 0,
      excluded: 0,
      ...(details.failedDocumentsCount !== undefined
        ? { failedDocuments: details.failedDocumentsCount }
        : {}),
    };
    for (const m of mappings) {
      if (m.syncState === "active") resourceCounts.active += 1;
      else if (m.syncState === "deleted") resourceCounts.deleted += 1;
      else if (m.syncState === "access_lost") resourceCounts.accessLost += 1;
      else if (m.syncState === "excluded") resourceCounts.excluded += 1;
    }
    recentResources = mappings.slice(0, 10).map((m) => ({
      id: m.id,
      externalResourceId: m.externalResourceId,
      externalResourceType: m.externalResourceType,
      syncState: m.syncState,
      canonicalUri:
        typeof m.metadataJson.canonicalUri === "string"
          ? m.metadataJson.canonicalUri
          : typeof m.metadataJson.htmlUrl === "string"
            ? m.metadataJson.htmlUrl
            : null,
      lastIngestedAt: m.lastIngestedAt ? m.lastIngestedAt.toISOString() : null,
    }));
  }

  let checkpointSummary: GitHubCheckpointSummaryDto | null | undefined;
  if (checkpoint !== undefined) {
    const reposMap = checkpoint?.cursorState.repos;
    const repoCursorCount =
      reposMap && typeof reposMap === "object" ? Object.keys(reposMap).length : 0;
    checkpointSummary = checkpoint
      ? {
          scopeKey: checkpoint.scopeKey,
          lastSyncedAt: checkpoint.lastSyncedAt ? checkpoint.lastSyncedAt.toISOString() : null,
          repoCursorCount,
        }
      : null;
  }

  return {
    id: row.id,
    organizationId: row.organizationId,
    connectionName: row.connectionName,
    installationId: row.externalAccountId ?? config.installationId ?? null,
    status: row.status,
    config,
    lastSyncAt: row.lastSyncAt ? row.lastSyncAt.toISOString() : null,
    lastSyncAttemptAt: row.lastSyncAttemptAt ? row.lastSyncAttemptAt.toISOString() : null,
    lastErrorCode: row.lastErrorCode,
    lastErrorMessage: row.lastErrorMessage,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(recentRuns
      ? {
          recentRuns: recentRuns.map((r) => ({
            id: r.id,
            syncMode: r.syncMode,
            status: r.status,
            itemsSeen: r.itemsSeen,
            itemsIngested: r.itemsIngested,
            itemsSkipped: r.itemsSkipped,
            itemsFailed: r.itemsFailed,
            errorCode: r.errorCode,
            errorMessage: r.errorMessage,
            startedAt: r.startedAt ? r.startedAt.toISOString() : null,
            completedAt: r.completedAt ? r.completedAt.toISOString() : null,
            createdAt: r.createdAt.toISOString(),
          })),
        }
      : {}),
    ...(recentEvents
      ? {
          recentEvents: recentEvents.map((e) => ({
            id: e.id,
            eventType: e.eventType,
            externalEventId: e.externalEventId,
            externalResourceId: e.externalResourceId,
            status: e.status,
            retryCount: e.retryCount,
            errorCode: e.errorCode,
            errorMessage: e.errorMessage,
            receivedAt: e.receivedAt.toISOString(),
            processedAt: e.processedAt ? e.processedAt.toISOString() : null,
          })),
        }
      : {}),
    ...(resourceCounts ? { resourceCounts } : {}),
    ...(recentResources ? { recentResources } : {}),
    ...(checkpointSummary !== undefined ? { checkpointSummary } : {}),
  };
}

export interface GitHubInstallationOwnerLookup {
  organizationId: string;
  connectionId: string;
}

export class GitHubIntegrationService {
  private readonly db: AppDatabase;
  private readonly repository: IntegrationRepository;
  private readonly inboxService: NormalizedEventInboxService;
  private readonly queue: IntegrationQueue;
  private readonly auth: GitHubAppAuthService;
  private readonly client: GitHubApiClient;
  private readonly connector: GitHubConnector;
  private readonly webhookSecret: string;
  private readonly resolveInstallationOwner?: (
    installationId: string,
  ) => Promise<GitHubInstallationOwnerLookup | null>;
  private readonly countFailedDocuments?: (
    documentIds: string[],
    organizationId: string,
  ) => Promise<number>;

  constructor(deps: {
    db: AppDatabase;
    repository: IntegrationRepository;
    inboxService: NormalizedEventInboxService;
    queue: IntegrationQueue;
    auth: GitHubAppAuthService;
    client: GitHubApiClient;
    connector: GitHubConnector;
    webhookSecret: string;
    resolveInstallationOwner?: (
      installationId: string,
    ) => Promise<GitHubInstallationOwnerLookup | null>;
    countFailedDocuments?: (documentIds: string[], organizationId: string) => Promise<number>;
  }) {
    this.db = deps.db;
    this.repository = deps.repository;
    this.inboxService = deps.inboxService;
    this.queue = deps.queue;
    this.auth = deps.auth;
    this.client = deps.client;
    this.connector = deps.connector;
    this.webhookSecret = deps.webhookSecret;
    if (deps.resolveInstallationOwner) {
      this.resolveInstallationOwner = deps.resolveInstallationOwner;
    }
    if (deps.countFailedDocuments) {
      this.countFailedDocuments = deps.countFailedDocuments;
    }
  }

  public async getStatus(organizationId: string): Promise<GitHubReadinessDto> {
    const all = await this.repository.listConnections(organizationId);
    const githubRows = all.filter((c) => c.connectorType === "github");
    const connections = await Promise.all(
      githubRows.map(async (row) => {
        const [runs, events, mappings, checkpoint] = await Promise.all([
          this.repository.listSyncRuns(row.id, organizationId, 5),
          this.repository.listEvents({ organizationId, connectionId: row.id, limit: 10 }),
          this.repository.listResourceMappings(row.id, organizationId, 500),
          this.repository.getCheckpoint(row.id, "default", organizationId),
        ]);
        const activeDocIds = Array.from(
          new Set(
            mappings
              .filter((m) => m.syncState === "active" && typeof m.documentId === "string")
              .map((m) => m.documentId as string),
          ),
        );
        const failedDocumentsCount = this.countFailedDocuments
          ? activeDocIds.length > 0
            ? await this.countFailedDocuments(activeDocIds, organizationId)
            : 0
          : undefined;
        return toGitHubConnectionDto(row, {
          recentRuns: runs,
          recentEvents: events,
          mappings,
          checkpoint,
          ...(failedDocumentsCount !== undefined ? { failedDocumentsCount } : {}),
        });
      }),
    );
    return {
      configured: this.auth.isConfigured(),
      webhookConfigured: this.webhookSecret.length > 0,
      appSlug: this.auth.isConfigured() ? this.auth.getAppSlug() : null,
      callbackUrl: this.auth.getCallbackUrl(),
      requiredPermissions: githubDescriptor.oauthScopeNotes?.recommendedMvpScopes ?? [],
      connections,
    };
  }

  public startInstallation(input: { organizationId: string; userId: string }): {
    installUrl: string;
  } {
    if (!this.auth.isConfigured()) {
      throw new AppError(
        503,
        "GITHUB_NOT_CONFIGURED",
        "GitHub App environment credentials are not configured on this server.",
      );
    }
    const { installUrl } = this.auth.buildInstallationUrl(input);
    return { installUrl };
  }

  /**
   * Completes the GitHub App installation callback after verifying the HMAC-signed state token
   * and validating the installation against GitHub's API. Never stores installation access tokens.
   */
  public async handleInstallCallback(input: {
    installationId: string;
    setupAction?: string;
    state: string;
    runInOrgScope?: <T>(orgId: string, fn: () => Promise<T>) => Promise<T>;
  }): Promise<GitHubConnectionDto> {
    if (!/^\d+$/.test(input.installationId)) {
      throw new AppError(400, "GITHUB_INVALID_INSTALLATION_ID", "Invalid GitHub installation ID.");
    }
    let statePayload: ReturnType<GitHubAppAuthService["verifySignedInstallState"]>;
    try {
      statePayload = this.auth.verifySignedInstallState(input.state);
    } catch (err: unknown) {
      if (err instanceof GitHubApiError) {
        throw new AppError(err.status, err.code, err.message);
      }
      throw err;
    }
    return this.upsertVerifiedInstallationConnection({
      organizationId: statePayload.organizationId,
      userId: statePayload.userId,
      installationId: input.installationId,
      ...(input.runInOrgScope ? { runInOrgScope: input.runInOrgScope } : {}),
    });
  }

  /**
   * Links an existing GitHub App installation to the currently authenticated organization.
   * Requires caller to enforce authentication and org-admin RBAC; organizationId and userId
   * must come strictly from the verified server session.
   */
  public async linkInstallation(input: {
    organizationId: string;
    userId: string;
    installationId: string;
    runInOrgScope?: <T>(orgId: string, fn: () => Promise<T>) => Promise<T>;
  }): Promise<GitHubConnectionDto> {
    if (!this.auth.isConfigured()) {
      throw new AppError(
        503,
        "GITHUB_NOT_CONFIGURED",
        "GitHub App environment credentials are not configured on this server.",
      );
    }
    if (!/^\d+$/.test(input.installationId)) {
      throw new AppError(400, "GITHUB_INVALID_INSTALLATION_ID", "Invalid GitHub installation ID.");
    }
    return this.upsertVerifiedInstallationConnection(input);
  }

  private async upsertVerifiedInstallationConnection(input: {
    organizationId: string;
    userId: string;
    installationId: string;
    runInOrgScope?: <T>(orgId: string, fn: () => Promise<T>) => Promise<T>;
  }): Promise<GitHubConnectionDto> {
    const installation = await this.client.getInstallation(input.installationId);

    // Ensure the installation belongs to this configured GitHub App when app_id is returned
    const configuredAppId = this.auth.getAppId();
    if (
      installation.appId !== undefined &&
      configuredAppId.length > 0 &&
      String(installation.appId) !== configuredAppId
    ) {
      throw new AppError(
        403,
        "GITHUB_INSTALLATION_APP_MISMATCH",
        "This GitHub installation does not belong to the configured GitHub App.",
      );
    }

    // Prevent cross-tenant hijacking if another organization already owns this active installation
    const existingOwner = this.resolveInstallationOwner
      ? await this.resolveInstallationOwner(String(installation.id))
      : await this.lookupInstallationOwnerDefault(String(installation.id));
    if (existingOwner && existingOwner.organizationId !== input.organizationId) {
      throw new AppError(
        409,
        "GITHUB_INSTALLATION_ALREADY_BOUND",
        "This GitHub App installation is already connected to another organization.",
      );
    }

    const exec = async (): Promise<GitHubConnectionDto> => {
      const existing = (await this.repository.listConnections(input.organizationId)).find(
        (c) =>
          c.connectorType === "github" &&
          c.externalAccountId === String(installation.id) &&
          c.status !== "disconnected",
      );

      const initialConfig: GitHubConnectorConfig = GitHubConfigSchema.parse({
        ...(existing?.configJson ?? {}),
        installationId: String(installation.id),
      });

      const status = installation.suspendedAt ? "suspended" : "active";
      const grantedScopes = Object.entries(installation.permissions).map(([k, v]) => `${k}:${v}`);

      if (existing) {
        const updated = await this.repository.updateConnectionConfig({
          id: existing.id,
          organizationId: input.organizationId,
          configJson: initialConfig,
        });
        await this.repository.updateConnectionHealth({
          id: existing.id,
          organizationId: input.organizationId,
          status,
          errorCode: installation.suspendedAt ? "GITHUB_SUSPENDED" : null,
          errorMessage: installation.suspendedAt ? "Installation is suspended on GitHub." : null,
        });
        return toGitHubConnectionDto(updated ?? existing);
      }

      const created = await this.repository.createConnection({
        organizationId: input.organizationId,
        connectorType: "github",
        connectionName: `GitHub (${installation.accountLogin})`.slice(0, 120),
        externalAccountId: String(installation.id),
        status,
        grantedScopes,
        configJson: initialConfig,
        createdByUserId: input.userId,
      });

      return toGitHubConnectionDto(created);
    };

    if (input.runInOrgScope) {
      return input.runInOrgScope(input.organizationId, exec);
    }
    return exec();
  }

  public async listAvailableRepositories(
    organizationId: string,
    connectionId: string,
  ): Promise<GitHubRepositorySummary[]> {
    const conn = await this.requireGitHubConnection(organizationId, connectionId);
    const installationId = this.requireInstallationId(conn);
    const repos: GitHubRepositorySummary[] = [];
    let page = 1;
    let hasMore = true;
    while (hasMore && page <= 5) {
      const resp = await this.client.listInstallationRepositories(installationId, page, 50);
      repos.push(...resp.repositories);
      hasMore = resp.hasMore;
      page += 1;
    }
    return repos;
  }

  public async updateRepositorySelection(
    organizationId: string,
    connectionId: string,
    rawInput: UpdateGitHubRepositoriesInput,
  ): Promise<GitHubConnectionDto> {
    const conn = await this.requireGitHubConnection(organizationId, connectionId);
    const installationId = this.requireInstallationId(conn);
    const input = UpdateGitHubRepositoriesSchema.parse(rawInput);

    // Security invariant: only allow repositories actually accessible to this GitHub installation
    const available = await this.listAvailableRepositories(organizationId, connectionId);
    const availableById = new Map(available.map((r) => [r.id, r]));

    const verifiedRepos: GitHubRepoSelection[] = [];
    for (const reqRepo of input.selectedRepositories) {
      const actual = availableById.get(reqRepo.id);
      if (!actual) {
        throw new AppError(
          403,
          "GITHUB_REPO_NOT_AUTHORIZED",
          `Repository ${reqRepo.fullName} is not accessible to installation ${installationId}.`,
        );
      }
      verifiedRepos.push({
        id: actual.id,
        owner: actual.owner,
        name: actual.name,
        fullName: actual.fullName,
        defaultBranch: actual.defaultBranch,
        private: actual.private,
        visibility: actual.visibility,
      });
    }

    const current = GitHubConfigSchema.parse(conn.configJson);
    const mergedConfig = GitHubConfigSchema.parse({
      ...current,
      installationId,
      selectedRepositories: verifiedRepos,
      ...(input.sourceTypes ? { sourceTypes: input.sourceTypes } : {}),
      ...(input.docExtensions ? { docExtensions: input.docExtensions } : {}),
      ...(input.includePaths ? { includePaths: input.includePaths } : {}),
      ...(input.excludePaths ? { excludePaths: input.excludePaths } : {}),
      ...(input.historyWindowDays ? { historyWindowDays: input.historyWindowDays } : {}),
    });

    const updated = await this.repository.updateConnectionConfig({
      id: conn.id,
      organizationId,
      configJson: mergedConfig,
    });
    return toGitHubConnectionDto(updated ?? conn);
  }

  public async triggerSync(input: {
    organizationId: string;
    connectionId: string;
    mode: "initial" | "incremental" | "validation";
    runInOrgScope?: <T>(fn: () => Promise<T>) => Promise<T>;
  }): Promise<IntegrationSyncRunRow> {
    const withScope = async <T>(fn: () => Promise<T>): Promise<T> =>
      input.runInOrgScope ? input.runInOrgScope(fn) : fn();

    const run = await withScope(async () => {
      const conn = await this.requireGitHubConnection(input.organizationId, input.connectionId);
      if (conn.status === "disconnected" || conn.status === "revoked") {
        throw new AppError(
          409,
          "GITHUB_CONNECTION_INACTIVE",
          `Cannot sync a ${conn.status} GitHub connection.`,
        );
      }
      return this.repository.createSyncRun({
        organizationId: input.organizationId,
        connectionId: conn.id,
        syncMode: input.mode,
      });
    });

    const jobType =
      input.mode === "initial"
        ? "initial_sync"
        : input.mode === "incremental"
          ? "incremental_sync"
          : "connection_validation";
    const jobId = await this.queue.enqueue({
      jobType,
      organizationId: input.organizationId,
      connectionId: input.connectionId,
      runId: run.id,
    });

    if (jobId) {
      await withScope(() => this.repository.recordSyncRunJobId(run.id, jobId));
    }
    return run;
  }

  public async recoverConnection(input: {
    organizationId: string;
    connectionId: string;
    runInOrgScope?: <T>(fn: () => Promise<T>) => Promise<T>;
  }): Promise<IntegrationSyncRunRow> {
    const withScope = async <T>(fn: () => Promise<T>): Promise<T> =>
      input.runInOrgScope ? input.runInOrgScope(fn) : fn();

    const run = await withScope(async () => {
      const conn = await this.requireGitHubConnection(input.organizationId, input.connectionId);
      if (conn.status === "disconnected") {
        throw new AppError(
          409,
          "GITHUB_CONNECTION_INACTIVE",
          "Cannot recover a disconnected GitHub connection.",
        );
      }
      return this.repository.createSyncRun({
        organizationId: input.organizationId,
        connectionId: conn.id,
        syncMode: "recovery",
      });
    });

    const jobId = await this.queue.enqueue({
      jobType: "failed_job_recovery",
      organizationId: input.organizationId,
      connectionId: input.connectionId,
      runId: run.id,
    });

    if (jobId) {
      await withScope(() => this.repository.recordSyncRunJobId(run.id, jobId));
    }
    return run;
  }

  public async disconnectConnection(
    organizationId: string,
    connectionId: string,
  ): Promise<GitHubConnectionDto> {
    const conn = await this.requireGitHubConnection(organizationId, connectionId);
    await this.connector.disconnect({
      organizationId,
      connectionId: conn.id,
      connectorType: "github",
      config: conn.configJson,
    });
    const updated = await this.repository.disconnectConnection(conn.id, organizationId);
    return toGitHubConnectionDto(updated ?? conn);
  }

  /**
   * Public webhook entry point.
   * Verifies `X-Hub-Signature-256` against the exact raw body, resolves tenant strictly from the
   * verified `installation.id` mapping in PostgreSQL, deduplicates via `NormalizedEventInboxService`,
   * and enqueues asynchronous processing via `pg-boss`.
   */
  public async handleWebhook(input: {
    headers: Record<string, string>;
    rawBody: Buffer;
    runInOrgScope?: <T>(orgId: string, fn: () => Promise<T>) => Promise<T>;
  }): Promise<{ accepted: boolean; duplicate: boolean; ignored?: boolean; eventId?: string }> {
    if (!this.webhookSecret) {
      throw new AppError(
        503,
        "GITHUB_WEBHOOK_NOT_CONFIGURED",
        "GitHub webhook secret is not configured.",
      );
    }

    const normalizedHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.headers)) {
      normalizedHeaders[k.toLowerCase()] = v;
    }

    if (
      !verifyGitHubWebhookSignature({
        rawBody: input.rawBody,
        signatureHeader: normalizedHeaders["x-hub-signature-256"],
        webhookSecret: this.webhookSecret,
      })
    ) {
      throw new AppError(401, "GITHUB_WEBHOOK_INVALID_SIGNATURE", "Invalid webhook signature.");
    }

    let parsedBody: Record<string, unknown>;
    try {
      parsedBody = JSON.parse(input.rawBody.toString("utf8")) as Record<string, unknown>;
    } catch {
      throw new AppError(400, "GITHUB_WEBHOOK_INVALID_JSON", "Webhook body is not valid JSON.");
    }

    const installationObj = parsedBody.installation as { id?: number | string } | undefined;
    const installationId =
      typeof installationObj?.id === "number" || typeof installationObj?.id === "string"
        ? String(installationObj.id)
        : null;
    if (!installationId || !/^\d+$/.test(installationId)) {
      return { accepted: false, duplicate: false, ignored: true };
    }

    // Resolve tenant strictly from persisted verified GitHub installation mapping (uses privileged
    // control-plane resolver when running under PostgreSQL FORCE ROW LEVEL SECURITY)
    const connection = this.resolveInstallationOwner
      ? await this.resolveInstallationOwner(installationId)
      : await this.lookupInstallationOwnerDefault(installationId);

    if (!connection) {
      return { accepted: false, duplicate: false, ignored: true };
    }

    const normalized = await (() => {
      try {
        return this.connector.normalizeAndVerifyEvent({
          headers: normalizedHeaders,
          rawBody: input.rawBody,
          secretOrToken: this.webhookSecret,
          connectionId: connection.connectionId,
          organizationId: connection.organizationId,
        });
      } catch (err: unknown) {
        if (err instanceof GitHubApiError) {
          throw new AppError(err.status, err.code, err.message);
        }
        throw err;
      }
    })();

    if (!normalized) {
      return { accepted: false, duplicate: false, ignored: true };
    }

    const persistAndQueue = async () => {
      const received = await this.inboxService.receiveNormalizedEvent(normalized, {
        enforceReplayWindow: false,
      });

      if (normalized.eventType === "source.connection_revoked") {
        await this.repository.updateConnectionHealth({
          id: connection.connectionId,
          organizationId: connection.organizationId,
          status: "revoked",
          errorCode: "GITHUB_INSTALLATION_DELETED",
          errorMessage: "GitHub App installation was removed.",
        });
        this.auth.invalidateInstallationToken(installationId);
      } else if (normalized.eventType === "source.connection_suspended") {
        await this.repository.updateConnectionHealth({
          id: connection.connectionId,
          organizationId: connection.organizationId,
          status: "suspended",
          errorCode: "GITHUB_INSTALLATION_SUSPENDED",
          errorMessage: "GitHub App installation was suspended.",
        });
      }

      return received;
    };

    const received = input.runInOrgScope
      ? await input.runInOrgScope(connection.organizationId, persistAndQueue)
      : await persistAndQueue();

    if (received.accepted && !received.duplicate) {
      const run = await (input.runInOrgScope
        ? input.runInOrgScope(connection.organizationId, () =>
            this.repository.createSyncRun({
              organizationId: connection.organizationId,
              connectionId: connection.connectionId,
              syncMode: "event",
              triggerEventId: received.event.id,
            }),
          )
        : this.repository.createSyncRun({
            organizationId: connection.organizationId,
            connectionId: connection.connectionId,
            syncMode: "event",
            triggerEventId: received.event.id,
          }));

      await this.queue.enqueue({
        jobType: "event_processing",
        organizationId: connection.organizationId,
        connectionId: connection.connectionId,
        runId: run.id,
        eventId: received.event.id,
      });
    }

    return {
      accepted: received.accepted,
      duplicate: received.duplicate,
      eventId: received.event.id,
    };
  }

  private async lookupInstallationOwnerDefault(
    installationId: string,
  ): Promise<GitHubInstallationOwnerLookup | null> {
    const rows = await this.db
      .select({
        organizationId: integrationConnections.organizationId,
        connectionId: integrationConnections.id,
      })
      .from(integrationConnections)
      .where(
        and(
          eq(integrationConnections.connectorType, "github"),
          eq(integrationConnections.externalAccountId, installationId),
          ne(integrationConnections.status, "disconnected"),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  private async requireGitHubConnection(
    organizationId: string,
    connectionId: string,
  ): Promise<IntegrationConnectionRow> {
    const conn = await this.repository.findConnectionById(connectionId, organizationId);
    if (!conn || conn.connectorType !== "github") {
      throw new AppError(404, "GITHUB_CONNECTION_NOT_FOUND", "GitHub connection not found.");
    }
    return conn;
  }

  private requireInstallationId(conn: IntegrationConnectionRow): string {
    const id =
      conn.externalAccountId ??
      (typeof conn.configJson.installationId === "string" ? conn.configJson.installationId : null);
    if (!id || !/^\d+$/.test(id)) {
      throw new AppError(
        400,
        "GITHUB_MISSING_INSTALLATION_ID",
        "GitHub installation ID is missing from this connection.",
      );
    }
    return id;
  }
}
