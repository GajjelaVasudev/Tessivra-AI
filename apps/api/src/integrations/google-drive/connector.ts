import crypto from "node:crypto";
import { AppError } from "../../middleware/error-handler.js";
import { redactSecretText } from "../credentials.js";
import {
  googleDriveDescriptor,
  GoogleDriveConfigSchema,
  type GoogleDriveConfig,
} from "../descriptors/google-drive.js";
import { sanitizeExternalText, validateExternalResourceUrl } from "../security.js";
import type {
  ConnectorExecutionContext,
  ConnectorHealthReport,
  EventProcessingCapable,
  IncrementalSyncCapable,
  InitialSyncCapable,
  IntegrationConnector,
  IntegrationSyncResult,
  NormalizedExternalResource,
  NormalizedIntegrationEventInput,
  PermissionSyncCapable,
  ResourceRetrievalCapable,
  SyncCheckpointPayload,
  WatchChannelCapable,
} from "../types.js";
import {
  GOOGLE_DOC_MIME,
  GOOGLE_FOLDER_MIME,
  GOOGLE_SHEET_MIME,
  GOOGLE_SHORTCUT_MIME,
  GOOGLE_SLIDE_MIME,
  GoogleDriveAuthExpiredError,
  GoogleDriveCursorExpiredError,
  GoogleDriveExportLimitError,
  type DriveFileMetadata,
  type GoogleDriveApiClient,
} from "./client.js";
import { GoogleOAuthRevokedError, type GoogleOAuthService } from "./oauth.js";

const DEFAULT_WATCH_TTL_MS = 6 * 24 * 60 * 60 * 1000; // 6 days (< 7d Google Drive max)
const WATCH_SCOPE_KEY = "watch_channel";
const CHANGES_SCOPE_KEY = "default";

const BINARY_MIME_EXTENSION: Record<string, string> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/msword": "doc",
  "text/plain": "txt",
  "text/csv": "csv",
};

const DOC_EXPORT_MIME: Record<"docx" | "pdf" | "txt", { mime: string; ext: string }> = {
  docx: {
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ext: "docx",
  },
  pdf: { mime: "application/pdf", ext: "pdf" },
  txt: { mime: "text/plain", ext: "txt" },
};

const SHEET_EXPORT_MIME: Record<"csv" | "pdf", { mime: string; ext: string }> = {
  csv: { mime: "text/csv", ext: "csv" },
  pdf: { mime: "application/pdf", ext: "pdf" },
};

const SLIDE_EXPORT_MIME: Record<"pdf" | "txt", { mime: string; ext: string }> = {
  pdf: { mime: "application/pdf", ext: "pdf" },
  txt: { mime: "text/plain", ext: "txt" },
};

function normalizeExportFilename(rawName: string, extension: string): string {
  const clean = sanitizeExternalText(rawName, 180)
    .replace(/[/\\<>:"|?*]/g, "_")
    .replace(/\.\./g, "_")
    .trim();
  const base = clean.replace(/\.(pdf|docx|doc|txt|csv)$/i, "").trim() || "drive-document";
  const candidate = `${base.slice(0, 220)}.${extension}`;
  return candidate.length <= 255 ? candidate : `${candidate.slice(0, 240)}.${extension}`;
}

function classifyExternalResourceType(driveMimeType: string, exportMimeType: string): string {
  if (driveMimeType === GOOGLE_DOC_MIME) return "google_doc";
  if (driveMimeType === GOOGLE_SHEET_MIME) return "google_sheets";
  if (driveMimeType === GOOGLE_SLIDE_MIME) return "google_slides";
  if (exportMimeType === "application/pdf") return "pdf";
  if (
    exportMimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return "docx";
  }
  if (exportMimeType === "application/msword") return "doc";
  if (exportMimeType === "text/csv") return "csv";
  return "text";
}

function resolveCanonicalUri(rawWebViewLink?: string): string | null {
  if (!rawWebViewLink) return null;
  try {
    return validateExternalResourceUrl(rawWebViewLink, { requireHttps: true }).toString();
  } catch {
    return null;
  }
}

export interface GoogleDriveConnectorOptions {
  driveClient: GoogleDriveApiClient;
  oauthService: GoogleOAuthService;
  maxUploadBytes: number;
  maxSyncFiles?: number;
  webhookBaseUrl?: string;
}

export class GoogleDriveConnector
  implements
    IntegrationConnector<GoogleDriveConfig>,
    InitialSyncCapable,
    IncrementalSyncCapable,
    ResourceRetrievalCapable,
    EventProcessingCapable,
    PermissionSyncCapable,
    WatchChannelCapable
{
  public readonly descriptor = googleDriveDescriptor;
  private readonly driveClient: GoogleDriveApiClient;
  private readonly oauthService: GoogleOAuthService;
  private readonly maxUploadBytes: number;
  private readonly maxSyncFiles: number;
  private readonly webhookBaseUrl: string;

  constructor(options: GoogleDriveConnectorOptions) {
    this.driveClient = options.driveClient;
    this.oauthService = options.oauthService;
    this.maxUploadBytes = options.maxUploadBytes;
    this.maxSyncFiles = options.maxSyncFiles ?? 250;
    this.webhookBaseUrl = options.webhookBaseUrl?.trim() ?? "";
  }

  private parseConfig(rawConfig: Record<string, unknown>): GoogleDriveConfig {
    const parsed = GoogleDriveConfigSchema.safeParse(rawConfig);
    if (!parsed.success) {
      throw new AppError(
        400,
        "INVALID_CONNECTOR_CONFIG",
        "Google Drive connector configuration is invalid",
      );
    }
    return parsed.data;
  }

  private async withValidAccessToken<T>(
    ctx: ConnectorExecutionContext,
    fn: (accessToken: string) => Promise<T>,
  ): Promise<T> {
    if (!ctx.credentials) {
      throw new AppError(
        401,
        "GOOGLE_CREDENTIALS_MISSING",
        "Connect a Google account via OAuth before accessing Google Drive",
      );
    }

    try {
      const checked = await this.oauthService.ensureValidCredentials(ctx.credentials);
      if (checked.refreshed) {
        ctx.credentials = checked.credentials;
        if (ctx.onCredentialsRefreshed) {
          await ctx.onCredentialsRefreshed(checked.credentials);
        }
      }
      const token = checked.credentials.accessToken?.trim();
      if (!token) {
        throw new GoogleOAuthRevokedError("No valid Google OAuth access token is available");
      }

      try {
        return await fn(token);
      } catch (err: unknown) {
        if (err instanceof GoogleDriveAuthExpiredError) {
          const refreshed = await this.oauthService.ensureValidCredentials(ctx.credentials, {
            forceRefresh: true,
          });
          ctx.credentials = refreshed.credentials;
          if (ctx.onCredentialsRefreshed) {
            await ctx.onCredentialsRefreshed(refreshed.credentials);
          }
          if (!refreshed.credentials.accessToken) {
            throw new GoogleOAuthRevokedError();
          }
          return await fn(refreshed.credentials.accessToken);
        }
        throw err;
      }
    } catch (err: unknown) {
      if (err instanceof GoogleOAuthRevokedError) {
        if (ctx.onCredentialsRevoked) {
          await ctx.onCredentialsRevoked(err.message);
        }
      }
      throw err;
    }
  }

  async validateConnection(ctx: ConnectorExecutionContext): Promise<ConnectorHealthReport> {
    const config = this.parseConfig(ctx.config);
    if (!ctx.credentials?.accessToken && !ctx.credentials?.refreshToken) {
      return {
        healthy: true,
        status: "pending",
        checkedAt: new Date().toISOString(),
        message: "Google Drive configuration saved; complete Google OAuth to activate.",
        details: {
          oauthConfigured: this.oauthService.isConfigured(),
          selectedFolders: config.folderAllowList.length,
        },
      };
    }

    if (!this.oauthService.isConfigured()) {
      return {
        healthy: false,
        status: "paused",
        checkedAt: new Date().toISOString(),
        message:
          "Google OAuth client credentials are not configured on the server; configure GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to verify live connectivity.",
        details: {
          oauthConfigured: false,
          selectedFolders: config.folderAllowList.length,
        },
      };
    }

    try {
      await this.withValidAccessToken(ctx, async (accessToken) => {
        for (const folderId of config.folderAllowList.slice(0, 5)) {
          await this.driveClient.getFolderMetadata({
            accessToken,
            folderId,
            includeSharedDrives: config.includeSharedDrives,
          });
        }
        await this.driveClient.getStartPageToken({
          accessToken,
          includeSharedDrives: config.includeSharedDrives,
        });
      });

      return {
        healthy: true,
        status: "active",
        checkedAt: new Date().toISOString(),
        message: "Google Drive OAuth credentials and configured folder access verified.",
        details: {
          oauthScopeProfile: config.oauthScopeProfile,
          selectedFolders: config.folderAllowList.length,
        },
      };
    } catch (err: unknown) {
      const status = err instanceof GoogleOAuthRevokedError ? "revoked" : "error";
      return {
        healthy: false,
        status,
        checkedAt: new Date().toISOString(),
        message: redactSecretText(
          err instanceof Error ? err.message : "Google Drive validation failed",
        ),
      };
    }
  }

  reportHealth(ctx: ConnectorExecutionContext): Promise<ConnectorHealthReport> {
    return this.validateConnection(ctx);
  }

  async disconnect(ctx: ConnectorExecutionContext): Promise<void> {
    if (ctx.credentials) {
      await this.oauthService.revokeCredentialsBestEffort(ctx.credentials);
    }
  }

  private async resolveAccessibleFolderScope(
    accessToken: string,
    config: GoogleDriveConfig,
    warnings: string[],
  ): Promise<Set<string>> {
    const allowedFolders = new Set<string>(config.folderAllowList);
    if (!config.includeSubfolders) {
      return allowedFolders;
    }

    const queue = [...config.folderAllowList];
    const visited = new Set<string>(queue);
    while (queue.length > 0 && allowedFolders.size < 500) {
      const folderId = queue.shift();
      if (!folderId) continue;
      let pageToken: string | undefined;
      do {
        const page = await this.driveClient.listFolders({
          accessToken,
          parentFolderId: folderId,
          includeSharedDrives: config.includeSharedDrives,
          ...(pageToken ? { pageToken } : {}),
          pageSize: 100,
        });
        for (const child of page.folders) {
          if (!visited.has(child.id)) {
            visited.add(child.id);
            allowedFolders.add(child.id);
            queue.push(child.id);
          }
        }
        pageToken = page.nextPageToken ?? undefined;
      } while (pageToken && allowedFolders.size < 500);
    }

    if (allowedFolders.size >= 500) {
      warnings.push("Subfolder traversal capped at 500 directories to bound sync scope.");
    }
    return allowedFolders;
  }

  private async checkParentInScope(input: {
    accessToken: string;
    parents: readonly string[];
    allowedFolderIds: Set<string>;
    config: GoogleDriveConfig;
  }): Promise<boolean> {
    if (input.parents.some((p) => input.allowedFolderIds.has(p))) {
      return true;
    }
    if (!input.config.includeSubfolders || input.parents.length === 0) {
      return false;
    }

    // Walk up ancestor folders (bounded depth) in case a change occurred inside a new nested subfolder
    let frontier = [...input.parents];
    const visited = new Set<string>(frontier);
    for (let depth = 0; depth < 6 && frontier.length > 0; depth += 1) {
      const nextFrontier: string[] = [];
      for (const folderId of frontier) {
        try {
          const folderMeta = await this.driveClient.getFolderMetadata({
            accessToken: input.accessToken,
            folderId,
            includeSharedDrives: input.config.includeSharedDrives,
          });
          if (folderMeta.parents.some((p) => input.allowedFolderIds.has(p))) {
            input.allowedFolderIds.add(folderMeta.id);
            return true;
          }
          for (const grandParent of folderMeta.parents) {
            if (!visited.has(grandParent)) {
              visited.add(grandParent);
              nextFrontier.push(grandParent);
            }
          }
        } catch {
          // Folder inaccessible or outside OAuth grant: fail closed
        }
      }
      frontier = nextFrontier;
    }
    return false;
  }

  private async downloadOrExportFile(
    accessToken: string,
    file: DriveFileMetadata,
    config: GoogleDriveConfig,
    warnings: string[],
  ): Promise<{ bytes: Buffer; mimeType: string; filename: string } | null> {
    if (file.capabilities?.canDownload === false) {
      warnings.push(
        `Skipped "${sanitizeExternalText(file.name, 80)}": download disabled by source permissions`,
      );
      return null;
    }

    if (file.mimeType === GOOGLE_DOC_MIME) {
      const pref = DOC_EXPORT_MIME[config.exportFormats.googleDoc];
      try {
        const bytes = await this.driveClient.exportWorkspaceFileBytes({
          accessToken,
          fileId: file.id,
          mimeType: pref.mime,
          maxBytes: this.maxUploadBytes,
        });
        return {
          bytes,
          mimeType: pref.mime,
          filename: normalizeExportFilename(file.name, pref.ext),
        };
      } catch (err: unknown) {
        if (err instanceof GoogleDriveExportLimitError && pref.mime !== "text/plain") {
          warnings.push(
            `Export of "${sanitizeExternalText(file.name, 80)}" exceeded 10 MiB as ${pref.ext}; falling back to plain text`,
          );
          const bytes = await this.driveClient.exportWorkspaceFileBytes({
            accessToken,
            fileId: file.id,
            mimeType: "text/plain",
            maxBytes: this.maxUploadBytes,
          });
          return {
            bytes,
            mimeType: "text/plain",
            filename: normalizeExportFilename(file.name, "txt"),
          };
        }
        throw err;
      }
    }

    if (file.mimeType === GOOGLE_SHEET_MIME) {
      const pref = SHEET_EXPORT_MIME[config.exportFormats.googleSheets];
      try {
        const bytes = await this.driveClient.exportWorkspaceFileBytes({
          accessToken,
          fileId: file.id,
          mimeType: pref.mime,
          maxBytes: this.maxUploadBytes,
        });
        return {
          bytes,
          mimeType: pref.mime,
          filename: normalizeExportFilename(file.name, pref.ext),
        };
      } catch (err: unknown) {
        if (err instanceof GoogleDriveExportLimitError && pref.mime !== "text/csv") {
          warnings.push(
            `Export of "${sanitizeExternalText(file.name, 80)}" exceeded 10 MiB as pdf; falling back to CSV`,
          );
          const bytes = await this.driveClient.exportWorkspaceFileBytes({
            accessToken,
            fileId: file.id,
            mimeType: "text/csv",
            maxBytes: this.maxUploadBytes,
          });
          return {
            bytes,
            mimeType: "text/csv",
            filename: normalizeExportFilename(file.name, "csv"),
          };
        }
        throw err;
      }
    }

    if (file.mimeType === GOOGLE_SLIDE_MIME) {
      const pref = SLIDE_EXPORT_MIME[config.exportFormats.googleSlides];
      try {
        const bytes = await this.driveClient.exportWorkspaceFileBytes({
          accessToken,
          fileId: file.id,
          mimeType: pref.mime,
          maxBytes: this.maxUploadBytes,
        });
        return {
          bytes,
          mimeType: pref.mime,
          filename: normalizeExportFilename(file.name, pref.ext),
        };
      } catch (err: unknown) {
        if (err instanceof GoogleDriveExportLimitError && pref.mime !== "text/plain") {
          warnings.push(
            `Export of "${sanitizeExternalText(file.name, 80)}" exceeded 10 MiB as pdf; falling back to plain text`,
          );
          const bytes = await this.driveClient.exportWorkspaceFileBytes({
            accessToken,
            fileId: file.id,
            mimeType: "text/plain",
            maxBytes: this.maxUploadBytes,
          });
          return {
            bytes,
            mimeType: "text/plain",
            filename: normalizeExportFilename(file.name, "txt"),
          };
        }
        throw err;
      }
    }

    const binaryExt = BINARY_MIME_EXTENSION[file.mimeType];
    if (!binaryExt) {
      warnings.push(
        `Unsupported Drive MIME type skipped: "${sanitizeExternalText(file.name, 80)}" (${file.mimeType})`,
      );
      return null;
    }

    const declaredSize = file.size ? Number(file.size) : 0;
    if (Number.isFinite(declaredSize) && declaredSize > this.maxUploadBytes) {
      throw new AppError(
        413,
        "GOOGLE_DRIVE_FILE_TOO_LARGE",
        `File "${sanitizeExternalText(file.name, 80)}" (${String(declaredSize)} bytes) exceeds max upload size`,
      );
    }

    const bytes = await this.driveClient.downloadFileBytes({
      accessToken,
      fileId: file.id,
      maxBytes: this.maxUploadBytes,
    });
    return {
      bytes,
      mimeType: file.mimeType,
      filename: normalizeExportFilename(file.name, binaryExt),
    };
  }

  private async buildResourceFromDriveFile(input: {
    accessToken: string;
    file: DriveFileMetadata;
    config: GoogleDriveConfig;
    warnings: string[];
    resolveShortcuts?: boolean;
  }): Promise<NormalizedExternalResource | null> {
    let targetFile = input.file;

    if (targetFile.mimeType === GOOGLE_SHORTCUT_MIME && input.resolveShortcuts !== false) {
      const targetId = targetFile.shortcutDetails?.targetId;
      if (!targetId) {
        input.warnings.push(
          `Shortcut "${sanitizeExternalText(targetFile.name, 80)}" has no targetId; skipped`,
        );
        return null;
      }
      targetFile = await this.driveClient.getFileMetadata({
        accessToken: input.accessToken,
        fileId: targetId,
        includeSharedDrives: input.config.includeSharedDrives,
      });
    }

    if (targetFile.mimeType === GOOGLE_FOLDER_MIME) {
      return null;
    }

    if (targetFile.trashed) {
      return {
        externalResourceId: targetFile.id,
        externalResourceType: classifyExternalResourceType(
          targetFile.mimeType,
          targetFile.mimeType,
        ),
        title: sanitizeExternalText(targetFile.name, 255),
        canonicalUri: resolveCanonicalUri(targetFile.webViewLink),
        mimeType: targetFile.mimeType,
        externalRevision: targetFile.headRevisionId ?? targetFile.version ?? null,
        sourceModifiedAt: targetFile.modifiedTime ? new Date(targetFile.modifiedTime) : null,
        deleted: true,
        aclPrincipals: [],
        metadata: { driveId: targetFile.driveId ?? null, trashed: true },
      };
    }

    const exported = await this.downloadOrExportFile(
      input.accessToken,
      targetFile,
      input.config,
      input.warnings,
    );
    if (!exported) {
      return null;
    }

    const perms = await this.driveClient.listFilePermissions({
      accessToken: input.accessToken,
      fileId: targetFile.id,
      includeSharedDrives: input.config.includeSharedDrives,
    });

    const revisionToken =
      targetFile.headRevisionId ??
      targetFile.version ??
      targetFile.md5Checksum ??
      targetFile.modifiedTime ??
      null;

    return {
      externalResourceId: targetFile.id,
      externalResourceType: classifyExternalResourceType(targetFile.mimeType, exported.mimeType),
      title: exported.filename,
      canonicalUri: resolveCanonicalUri(targetFile.webViewLink),
      mimeType: exported.mimeType,
      externalRevision: revisionToken,
      sourceModifiedAt: targetFile.modifiedTime ? new Date(targetFile.modifiedTime) : null,
      contentBytes: exported.bytes,
      aclPrincipals: perms.failClosed ? [] : perms.aclPrincipals,
      metadata: {
        driveFileName: sanitizeExternalText(targetFile.name, 255),
        driveMimeType: targetFile.mimeType,
        driveId: targetFile.driveId ?? null,
        parents: targetFile.parents ?? [],
        permissionLookupFailClosed: perms.failClosed,
      },
    };
  }

  async runInitialSync(
    ctx: ConnectorExecutionContext,
    _checkpoint: SyncCheckpointPayload | null,
  ): Promise<IntegrationSyncResult> {
    const config = this.parseConfig(ctx.config);
    if (config.folderAllowList.length === 0) {
      throw new AppError(
        400,
        "FOLDER_SELECTION_REQUIRED",
        "Select at least one authorized Google Drive folder before running initial sync",
      );
    }

    const warnings: string[] = [];
    let itemsSeen = 0;
    let itemsIngested = 0;
    let itemsSkipped = 0;
    let itemsFailed = 0;

    const startPageToken = await this.withValidAccessToken(ctx, async (accessToken) => {
      // Obtain startPageToken BEFORE crawling so changes made during initial sync are captured by incremental sync
      const baselineStartToken = await this.driveClient.getStartPageToken({
        accessToken,
        includeSharedDrives: config.includeSharedDrives,
      });

      const allowedFolderIds = await this.resolveAccessibleFolderScope(
        accessToken,
        config,
        warnings,
      );

      for (const folderId of allowedFolderIds) {
        if (itemsSeen >= this.maxSyncFiles) {
          warnings.push(`Initial sync capped at ${String(this.maxSyncFiles)} files`);
          break;
        }

        let pageToken: string | undefined;
        do {
          const page = await this.driveClient.listFilesInFolder({
            accessToken,
            folderId,
            includeSharedDrives: config.includeSharedDrives,
            ...(pageToken ? { pageToken } : {}),
            pageSize: 100,
          });

          for (const file of page.files) {
            if (itemsSeen >= this.maxSyncFiles) break;
            if (file.mimeType === GOOGLE_FOLDER_MIME) continue;
            itemsSeen += 1;

            try {
              const resource = await this.buildResourceFromDriveFile({
                accessToken,
                file,
                config,
                warnings,
              });
              if (!resource) {
                itemsSkipped += 1;
                continue;
              }
              if (ctx.onResource) {
                const outcome = await ctx.onResource(resource);
                if (outcome.skippedUnchanged) {
                  itemsSkipped += 1;
                } else {
                  itemsIngested += 1;
                }
              } else {
                itemsIngested += 1;
              }
            } catch (fileErr: unknown) {
              if (
                fileErr instanceof GoogleOAuthRevokedError ||
                fileErr instanceof GoogleDriveAuthExpiredError
              ) {
                throw fileErr;
              }
              itemsFailed += 1;
              warnings.push(
                `Failed importing "${sanitizeExternalText(file.name, 80)}": ${redactSecretText(
                  fileErr instanceof Error ? fileErr.message : "Unknown error",
                )}`,
              );
            }
          }

          pageToken = page.nextPageToken ?? undefined;
        } while (pageToken && itemsSeen < this.maxSyncFiles);
      }

      return baselineStartToken;
    });

    if (itemsSeen === 0 && config.oauthScopeProfile === "drive.file") {
      warnings.push(
        "No visible files found in the selected folder(s). With the drive.file OAuth scope, Google Drive only exposes files created or opened by Tessivra. Reconnect with drive.readonly or re-authorize files to import pre-existing Drive documents.",
      );
    }

    const nextCheckpoints: SyncCheckpointPayload[] =
      itemsFailed === 0
        ? [
            {
              scopeKey: CHANGES_SCOPE_KEY,
              checkpointType: "drive_changes_page_token",
              cursorState: {
                startPageToken,
                folderAllowList: config.folderAllowList,
              },
            },
          ]
        : [];

    return {
      itemsSeen,
      itemsIngested,
      itemsSkipped,
      itemsFailed,
      nextCheckpoints,
      warnings,
    };
  }

  async runIncrementalSync(
    ctx: ConnectorExecutionContext,
    checkpoint: SyncCheckpointPayload | null,
  ): Promise<IntegrationSyncResult> {
    const config = this.parseConfig(ctx.config);
    if (config.folderAllowList.length === 0) {
      throw new AppError(
        400,
        "FOLDER_SELECTION_REQUIRED",
        "Select at least one authorized Google Drive folder before syncing changes",
      );
    }

    const storedToken =
      typeof checkpoint?.cursorState.startPageToken === "string"
        ? checkpoint.cursorState.startPageToken.trim()
        : "";
    if (!storedToken) {
      return this.runInitialSync(ctx, checkpoint);
    }

    const warnings: string[] = [];
    let itemsSeen = 0;
    let itemsIngested = 0;
    let itemsSkipped = 0;
    let itemsFailed = 0;
    let latestSafeToken: string | null = null;
    let cursorExpired410 = false;

    try {
      latestSafeToken = await this.withValidAccessToken<string | null>(ctx, async (accessToken) => {
        const allowedFolderIds = await this.resolveAccessibleFolderScope(
          accessToken,
          config,
          warnings,
        );
        let safeToken: string | null = null;

        let pageToken: string | undefined = storedToken;
        while (pageToken) {
          const currentPage = await this.driveClient.listChanges({
            accessToken,
            pageToken,
            includeSharedDrives: config.includeSharedDrives,
            pageSize: 100,
          });

          let pageHadFailure = false;
          const coalescedByFileId = new Map<string, (typeof currentPage.changes)[number]>();
          for (const ch of currentPage.changes) {
            const fid = ch.fileId ?? ch.file?.id;
            if (fid) {
              coalescedByFileId.set(fid, ch);
            }
          }

          for (const [fileId, ch] of coalescedByFileId.entries()) {
            itemsSeen += 1;
            try {
              const fileMeta = ch.file;
              if (ch.removed || fileMeta?.trashed) {
                if (ctx.onResource) {
                  await ctx.onResource({
                    externalResourceId: fileId,
                    externalResourceType: classifyExternalResourceType(
                      fileMeta?.mimeType ?? "text/plain",
                      fileMeta?.mimeType ?? "text/plain",
                    ),
                    title: sanitizeExternalText(fileMeta?.name ?? fileId, 255),
                    canonicalUri: resolveCanonicalUri(fileMeta?.webViewLink),
                    mimeType: fileMeta?.mimeType ?? "text/plain",
                    externalRevision: fileMeta?.headRevisionId ?? fileMeta?.version ?? null,
                    sourceModifiedAt: fileMeta?.modifiedTime
                      ? new Date(fileMeta.modifiedTime)
                      : null,
                    deleted: true,
                    aclPrincipals: [],
                    metadata: {
                      removed: ch.removed,
                      trashed: Boolean(fileMeta?.trashed),
                    },
                  });
                }
                itemsIngested += 1;
                continue;
              }

              if (!fileMeta) {
                itemsSkipped += 1;
                continue;
              }

              if (fileMeta.mimeType === GOOGLE_FOLDER_MIME) {
                itemsSkipped += 1;
                continue;
              }

              const inScope = await this.checkParentInScope({
                accessToken,
                parents: fileMeta.parents ?? [],
                allowedFolderIds,
                config,
              });

              if (!inScope) {
                // Exclude / ignore items outside configured scope without importing outside data
                if (ctx.onResource) {
                  await ctx.onResource({
                    externalResourceId: fileId,
                    externalResourceType: classifyExternalResourceType(
                      fileMeta.mimeType,
                      fileMeta.mimeType,
                    ),
                    title: sanitizeExternalText(fileMeta.name, 255),
                    canonicalUri: resolveCanonicalUri(fileMeta.webViewLink),
                    mimeType: fileMeta.mimeType,
                    externalRevision: fileMeta.headRevisionId ?? fileMeta.version ?? null,
                    sourceModifiedAt: fileMeta.modifiedTime
                      ? new Date(fileMeta.modifiedTime)
                      : null,
                    aclPrincipals: [],
                    excluded: true,
                    metadata: { movedOutOfScope: true, excluded: true },
                  });
                }
                itemsSkipped += 1;
                continue;
              }

              const resource = await this.buildResourceFromDriveFile({
                accessToken,
                file: fileMeta,
                config,
                warnings,
              });
              if (!resource) {
                itemsSkipped += 1;
                continue;
              }

              if (ctx.onResource) {
                const outcome = await ctx.onResource(resource);
                if (outcome.skippedUnchanged) {
                  itemsSkipped += 1;
                } else {
                  itemsIngested += 1;
                }
              } else {
                itemsIngested += 1;
              }
            } catch (itemErr: unknown) {
              if (
                itemErr instanceof GoogleOAuthRevokedError ||
                itemErr instanceof GoogleDriveAuthExpiredError
              ) {
                throw itemErr;
              }
              pageHadFailure = true;
              itemsFailed += 1;
              warnings.push(
                `Failed processing Drive change for "${fileId}": ${redactSecretText(
                  itemErr instanceof Error ? itemErr.message : "Unknown error",
                )}`,
              );
            }
          }

          if (pageHadFailure) {
            // Stop advancing cursor on partial page failure so failed changes can retry safely
            break;
          }

          const candidateNext = currentPage.newStartPageToken ?? currentPage.nextPageToken;
          if (candidateNext && ctx.onCheckpoint) {
            await ctx.onCheckpoint({
              scopeKey: CHANGES_SCOPE_KEY,
              checkpointType: "drive_changes_page_token",
              cursorState: {
                startPageToken: candidateNext,
                folderAllowList: config.folderAllowList,
              },
            });
          }
          safeToken = candidateNext;
          pageToken = currentPage.nextPageToken ?? undefined;
        }
        return safeToken;
      });
    } catch (err: unknown) {
      if (err instanceof GoogleDriveCursorExpiredError) {
        cursorExpired410 = true;
      } else {
        throw err;
      }
    }

    if (cursorExpired410) {
      const recovery = await this.runInitialSync(ctx, null);
      recovery.warnings.unshift(
        "Google Drive change token expired (HTTP 410); executed full resynchronization and refreshed cursor.",
      );
      return recovery;
    }

    const nextCheckpoints: SyncCheckpointPayload[] = latestSafeToken
      ? [
          {
            scopeKey: CHANGES_SCOPE_KEY,
            checkpointType: "drive_changes_page_token",
            cursorState: {
              startPageToken: latestSafeToken,
              folderAllowList: config.folderAllowList,
            },
          },
        ]
      : [];

    return {
      itemsSeen,
      itemsIngested,
      itemsSkipped,
      itemsFailed,
      nextCheckpoints,
      warnings,
    };
  }

  async retrieveResource(
    ctx: ConnectorExecutionContext,
    externalResourceId: string,
    _revision?: string | null,
  ): Promise<NormalizedExternalResource> {
    const config = this.parseConfig(ctx.config);
    const warnings: string[] = [];

    return this.withValidAccessToken(ctx, async (accessToken) => {
      const allowedFolderIds = await this.resolveAccessibleFolderScope(
        accessToken,
        config,
        warnings,
      );
      const file = await this.driveClient.getFileMetadata({
        accessToken,
        fileId: externalResourceId,
        includeSharedDrives: config.includeSharedDrives,
      });

      if (file.trashed) {
        return {
          externalResourceId: file.id,
          externalResourceType: classifyExternalResourceType(file.mimeType, file.mimeType),
          title: sanitizeExternalText(file.name, 255),
          canonicalUri: resolveCanonicalUri(file.webViewLink),
          mimeType: file.mimeType,
          externalRevision: file.headRevisionId ?? file.version ?? null,
          sourceModifiedAt: file.modifiedTime ? new Date(file.modifiedTime) : null,
          deleted: true,
          aclPrincipals: [],
          metadata: { trashed: true },
        };
      }

      const inScope = await this.checkParentInScope({
        accessToken,
        parents: file.parents ?? [],
        allowedFolderIds,
        config,
      });
      if (!inScope) {
        throw new AppError(
          403,
          "RESOURCE_OUTSIDE_ALLOWED_FOLDERS",
          "Requested Google Drive file is outside configured allowlisted folders",
        );
      }

      const resource = await this.buildResourceFromDriveFile({
        accessToken,
        file,
        config,
        warnings,
      });
      if (!resource) {
        throw new AppError(
          422,
          "UNSUPPORTED_DRIVE_RESOURCE",
          warnings[0] ?? "Unsupported Google Drive resource type",
        );
      }
      return resource;
    });
  }

  async retrievePermissions(
    ctx: ConnectorExecutionContext,
    externalResourceId: string,
  ): Promise<{ aclPrincipals: string[]; failClosed: boolean }> {
    const config = this.parseConfig(ctx.config);
    return this.withValidAccessToken(ctx, (accessToken) =>
      this.driveClient.listFilePermissions({
        accessToken,
        fileId: externalResourceId,
        includeSharedDrives: config.includeSharedDrives,
      }),
    );
  }

  normalizeAndVerifyEvent(input: {
    headers: Record<string, string>;
    rawBody: Buffer;
    secretOrToken: string;
    connectionId: string;
    organizationId: string;
  }): Promise<NormalizedIntegrationEventInput | null> {
    const channelId = input.headers["x-goog-channel-id"] ?? "";
    const resourceId = input.headers["x-goog-resource-id"] ?? "";
    const resourceState = (input.headers["x-goog-resource-state"] ?? "").toLowerCase();
    const messageNumber = input.headers["x-goog-message-number"] ?? String(Date.now());
    const channelToken = input.headers["x-goog-channel-token"] ?? "";

    const expectedHash = input.secretOrToken;
    const providedHash = crypto.createHash("sha256").update(channelToken, "utf-8").digest("hex");
    if (
      expectedHash.length !== providedHash.length ||
      !crypto.timingSafeEqual(
        Buffer.from(expectedHash, "utf-8"),
        Buffer.from(providedHash, "utf-8"),
      )
    ) {
      throw new AppError(401, "INVALID_WEBHOOK_TOKEN", "Invalid Google Drive channel token");
    }

    if (!channelId || !resourceId || resourceState === "sync") {
      return Promise.resolve(null);
    }

    const eventType =
      resourceState === "trash" || resourceState === "remove"
        ? "resource.deleted"
        : "resource.updated";

    return Promise.resolve({
      organizationId: input.organizationId,
      connectionId: input.connectionId,
      connectorType: "google_drive",
      externalEventId: `drive-watch:${channelId}:${messageNumber}`,
      externalResourceId: resourceId,
      eventType,
      sourceRevision: messageNumber,
      sourceOccurredAt: new Date(),
      coalesceKey: `drive-watch:${input.connectionId}`,
      verifiedMetadata: {
        channelId,
        resourceId,
        resourceState,
        messageNumber,
      },
    });
  }

  async processEvent(
    ctx: ConnectorExecutionContext,
    event: NormalizedIntegrationEventInput,
  ): Promise<{ handled: boolean; resource?: NormalizedExternalResource; warnings?: string[] }> {
    // Webhook notifications only trigger Changes API reconciliation against persisted cursor
    if (event.externalEventId.startsWith("drive-watch:")) {
      const resourceId = event.externalResourceId?.trim();
      if (resourceId) {
        return { handled: true, warnings: [] };
      }
    }
    if (event.externalResourceId) {
      try {
        const resource = await this.retrieveResource(
          ctx,
          event.externalResourceId,
          event.sourceRevision,
        );
        return { handled: true, resource };
      } catch (err: unknown) {
        if (err instanceof AppError && err.code === "RESOURCE_OUTSIDE_ALLOWED_FOLDERS") {
          return {
            handled: true,
            warnings: [err.message],
          };
        }
        throw err;
      }
    }
    return { handled: true };
  }

  async ensureWatchChannel(
    ctx: ConnectorExecutionContext,
    existing: SyncCheckpointPayload | null,
  ): Promise<SyncCheckpointPayload> {
    const config = this.parseConfig(ctx.config);
    const rawWebhookUrl =
      config.watchCallbackUrl?.trim() ||
      (this.webhookBaseUrl
        ? `${this.webhookBaseUrl.replace(/\/$/, "")}/api/integrations/google-drive/webhook`
        : "");

    if (!rawWebhookUrl) {
      throw new AppError(
        400,
        "WEBHOOK_URL_NOT_CONFIGURED",
        "Configure watchCallbackUrl or GOOGLE_WEBHOOK_BASE_URL before registering Google Drive push notifications",
      );
    }

    const validatedWebhookUrl = validateExternalResourceUrl(rawWebhookUrl, {
      requireHttps: true,
    }).toString();

    return this.withValidAccessToken(ctx, async (accessToken) => {
      if (existing?.channelId && existing.resourceId) {
        await this.driveClient.stopChannel({
          accessToken,
          channelId: existing.channelId,
          resourceId: existing.resourceId,
        });
      }

      const startPageToken =
        typeof existing?.cursorState.startPageToken === "string" &&
        existing.cursorState.startPageToken.trim()
          ? existing.cursorState.startPageToken.trim()
          : await this.driveClient.getStartPageToken({
              accessToken,
              includeSharedDrives: config.includeSharedDrives,
            });

      const channelId = crypto.randomUUID();
      const rawToken = crypto.randomBytes(32).toString("base64url");
      const tokenHash = crypto.createHash("sha256").update(rawToken, "utf-8").digest("hex");
      const expirationMs = Date.now() + DEFAULT_WATCH_TTL_MS;

      const registered = await this.driveClient.watchChanges({
        accessToken,
        pageToken: startPageToken,
        channelId,
        webhookAddress: validatedWebhookUrl,
        webhookToken: rawToken,
        expirationMs,
        includeSharedDrives: config.includeSharedDrives,
      });

      return {
        scopeKey: WATCH_SCOPE_KEY,
        checkpointType: "channel_watch",
        cursorState: {
          startPageToken,
          webhookAddress: validatedWebhookUrl,
        },
        channelId: registered.channelId,
        resourceId: registered.resourceId,
        webhookTokenHash: tokenHash,
        channelExpiresAt: new Date(registered.expirationMs ?? expirationMs),
      };
    });
  }
}
