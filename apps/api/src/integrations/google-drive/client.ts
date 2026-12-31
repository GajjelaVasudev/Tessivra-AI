import { drive as createDriveV3, type drive_v3 } from "@googleapis/drive";
import { OAuth2Client } from "google-auth-library";
import { z } from "zod";
import { AppError } from "../../middleware/error-handler.js";
import { redactSecretText } from "../credentials.js";

export const GOOGLE_FOLDER_MIME = "application/vnd.google-apps.folder";
export const GOOGLE_DOC_MIME = "application/vnd.google-apps.document";
export const GOOGLE_SHEET_MIME = "application/vnd.google-apps.spreadsheet";
export const GOOGLE_SLIDE_MIME = "application/vnd.google-apps.presentation";
export const GOOGLE_SHORTCUT_MIME = "application/vnd.google-apps.shortcut";

export const GOOGLE_WORKSPACE_EXPORT_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB Google Workspace export limit

export class GoogleDriveCursorExpiredError extends AppError {
  constructor(message = "Google Drive change cursor expired (HTTP 410); full resync required") {
    super(410, "GOOGLE_DRIVE_CURSOR_EXPIRED", message);
  }
}

export class GoogleDriveAuthExpiredError extends AppError {
  constructor(message = "Google Drive access token rejected (HTTP 401)") {
    super(401, "GOOGLE_DRIVE_AUTH_EXPIRED", message);
  }
}

export class GoogleDriveExportLimitError extends AppError {
  constructor(message = "Google Workspace file exceeds 10 MiB files.export limit") {
    super(422, "GOOGLE_DRIVE_EXPORT_SIZE_LIMIT", message);
  }
}

export const DrivePermissionSchema = z.object({
  id: z.string().optional(),
  type: z.enum(["user", "group", "domain", "anyone"]).optional(),
  role: z.string().optional(),
  emailAddress: z.string().optional(),
  domain: z.string().optional(),
  deleted: z.boolean().optional(),
});

export const DriveFileSchema = z.object({
  id: z.string().min(1),
  name: z.string().default("untitled"),
  mimeType: z.string().default("application/octet-stream"),
  size: z.string().optional(),
  parents: z.array(z.string()).optional(),
  trashed: z.boolean().optional().default(false),
  modifiedTime: z.string().optional(),
  version: z.string().optional(),
  headRevisionId: z.string().optional(),
  md5Checksum: z.string().optional(),
  sha256Checksum: z.string().optional(),
  driveId: z.string().optional(),
  webViewLink: z.string().optional(),
  capabilities: z
    .object({
      canDownload: z.boolean().optional(),
      canCopy: z.boolean().optional(),
    })
    .optional(),
  shortcutDetails: z
    .object({
      targetId: z.string().optional(),
      targetMimeType: z.string().optional(),
    })
    .optional(),
  permissions: z.array(DrivePermissionSchema).optional(),
});

export type DriveFileMetadata = z.infer<typeof DriveFileSchema>;
export type DrivePermissionEntry = z.infer<typeof DrivePermissionSchema>;

const DriveFileListResponseSchema = z.object({
  nextPageToken: z.string().optional(),
  files: z.array(DriveFileSchema).default([]),
});

const DriveStartPageTokenResponseSchema = z.object({
  startPageToken: z.string().min(1),
});

const DriveChangeItemSchema = z.object({
  changeType: z.string().optional(),
  time: z.string().optional(),
  removed: z.boolean().optional().default(false),
  fileId: z.string().optional(),
  driveId: z.string().optional(),
  file: DriveFileSchema.optional(),
});

export type DriveChangeItem = z.infer<typeof DriveChangeItemSchema>;

const DriveChangesListResponseSchema = z.object({
  nextPageToken: z.string().optional(),
  newStartPageToken: z.string().optional(),
  changes: z.array(DriveChangeItemSchema).default([]),
});

const DrivePermissionsListResponseSchema = z.object({
  nextPageToken: z.string().optional(),
  permissions: z.array(DrivePermissionSchema).default([]),
});

const DriveWatchChannelResponseSchema = z.object({
  id: z.string().min(1),
  resourceId: z.string().min(1),
  resourceUri: z.string().optional(),
  expiration: z.string().optional(),
});

export interface DriveFolderItem {
  id: string;
  name: string;
  parents: string[];
  driveId: string | null;
  modifiedTime: string | null;
  webViewLink: string | null;
}

export interface DriveChangesPage {
  nextPageToken: string | null;
  newStartPageToken: string | null;
  changes: DriveChangeItem[];
}

export interface DriveWatchChannelResult {
  channelId: string;
  resourceId: string;
  expirationMs: number | null;
}

export interface GoogleDriveApiClient {
  listFolders(input: {
    accessToken: string;
    pageToken?: string;
    parentFolderId?: string;
    query?: string;
    includeSharedDrives: boolean;
    driveId?: string;
    pageSize?: number;
  }): Promise<{ folders: DriveFolderItem[]; nextPageToken: string | null }>;

  getFolderMetadata(input: {
    accessToken: string;
    folderId: string;
    includeSharedDrives: boolean;
  }): Promise<DriveFolderItem>;

  listFilesInFolder(input: {
    accessToken: string;
    folderId: string;
    pageToken?: string;
    includeSharedDrives: boolean;
    pageSize?: number;
  }): Promise<{ files: DriveFileMetadata[]; nextPageToken: string | null }>;

  getFileMetadata(input: {
    accessToken: string;
    fileId: string;
    includeSharedDrives: boolean;
  }): Promise<DriveFileMetadata>;

  listFilePermissions(input: {
    accessToken: string;
    fileId: string;
    includeSharedDrives: boolean;
  }): Promise<{ aclPrincipals: string[]; failClosed: boolean }>;

  downloadFileBytes(input: {
    accessToken: string;
    fileId: string;
    maxBytes: number;
  }): Promise<Buffer>;

  exportWorkspaceFileBytes(input: {
    accessToken: string;
    fileId: string;
    mimeType: string;
    maxBytes: number;
  }): Promise<Buffer>;

  getStartPageToken(input: {
    accessToken: string;
    includeSharedDrives: boolean;
    driveId?: string;
  }): Promise<string>;

  listChanges(input: {
    accessToken: string;
    pageToken: string;
    includeSharedDrives: boolean;
    driveId?: string;
    pageSize?: number;
  }): Promise<DriveChangesPage>;

  watchChanges(input: {
    accessToken: string;
    pageToken: string;
    channelId: string;
    webhookAddress: string;
    webhookToken: string;
    expirationMs: number;
    includeSharedDrives: boolean;
    driveId?: string;
  }): Promise<DriveWatchChannelResult>;

  stopChannel(input: { accessToken: string; channelId: string; resourceId: string }): Promise<void>;
}

const FILE_METADATA_FIELDS =
  "id,name,mimeType,size,parents,trashed,modifiedTime,version,headRevisionId,md5Checksum,sha256Checksum,driveId,webViewLink,capabilities(canDownload,canCopy),shortcutDetails(targetId,targetMimeType)";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeDriveQueryLiteral(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function extractHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  if ("code" in err && typeof err.code === "number") return err.code;
  if ("status" in err && typeof err.status === "number") return err.status;
  if ("response" in err && err.response && typeof err.response === "object") {
    const resp = err.response as { status?: unknown };
    if (typeof resp.status === "number") return resp.status;
  }
  return null;
}

function extractGoogleErrorReason(err: unknown): string {
  if (!err || typeof err !== "object") return "";
  if ("errors" in err && Array.isArray(err.errors) && err.errors[0]) {
    const first = err.errors[0] as { reason?: unknown };
    if (typeof first.reason === "string") return first.reason;
  }
  if ("response" in err && err.response && typeof err.response === "object") {
    const resp = err.response as { data?: { error?: { errors?: Array<{ reason?: string }> } } };
    const reason = resp.data?.error?.errors?.[0]?.reason;
    if (typeof reason === "string") return reason;
  }
  return "";
}

function extractRetryAfterMs(err: unknown): number | null {
  if (!err || typeof err !== "object" || !("response" in err)) return null;
  const resp = err.response as { headers?: Record<string, string | undefined> } | undefined;
  const raw = resp?.headers?.["retry-after"];
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(30_000, seconds * 1000);
  }
  return null;
}

function isRateLimitError(err: unknown, status: number | null, reason: string): boolean {
  if (status === 429) return true;
  if (
    status === 403 &&
    (reason === "rateLimitExceeded" ||
      reason === "userRateLimitExceeded" ||
      reason === "sharingRateLimitExceeded")
  ) {
    return true;
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : "";
  return msg.includes("ratelimitexceeded") || msg.includes("userratelimitexceeded");
}

function toArrayBufferPayload(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  if (typeof data === "string") return Buffer.from(data, "utf-8");
  throw new AppError(502, "GOOGLE_DRIVE_INVALID_BINARY", "Unexpected Drive binary payload type");
}

export function normalizeAclPrincipals(permissions: readonly DrivePermissionEntry[]): string[] {
  const principals = new Set<string>();
  for (const perm of permissions) {
    if (perm.deleted) continue;
    const type = perm.type ?? "unknown";
    if (type === "anyone") {
      principals.add("anyone");
    } else if (perm.emailAddress) {
      principals.add(`${type}:${perm.emailAddress.toLowerCase()}`);
    } else if (perm.domain) {
      principals.add(`${type}:${perm.domain.toLowerCase()}`);
    } else if (perm.id) {
      principals.add(`${type}:${perm.id}`);
    }
  }
  return Array.from(principals).sort();
}

export class DriveV3GoogleClient implements GoogleDriveApiClient {
  private readonly maxRetries: number;
  private readonly driveFactory: (accessToken: string) => drive_v3.Drive;

  constructor(options?: {
    maxRetries?: number;
    driveFactory?: (accessToken: string) => drive_v3.Drive;
  }) {
    this.maxRetries = options?.maxRetries ?? 3;
    this.driveFactory =
      options?.driveFactory ??
      ((accessToken: string) => {
        const oauth = new OAuth2Client();
        oauth.setCredentials({ access_token: accessToken });
        return createDriveV3({ version: "v3", auth: oauth });
      });
  }

  private async executeWithRetry<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        return await operation();
      } catch (err: unknown) {
        const status = extractHttpStatus(err);
        const reason = extractGoogleErrorReason(err);

        if (status === 401) {
          throw new GoogleDriveAuthExpiredError();
        }
        if (status === 410) {
          throw new GoogleDriveCursorExpiredError();
        }
        if (status === 403 && reason === "exportSizeLimitExceeded") {
          throw new GoogleDriveExportLimitError();
        }

        const retryable =
          isRateLimitError(err, status, reason) ||
          (status !== null && status >= 500 && status < 600);

        if (retryable && attempt < this.maxRetries) {
          const baseDelay = extractRetryAfterMs(err) ?? Math.min(10_000, 500 * 2 ** attempt);
          const jitter = Math.floor(Math.random() * 200);
          await sleep(baseDelay + jitter);
          continue;
        }

        if (err instanceof AppError) {
          throw err;
        }
        const safeMsg = redactSecretText(
          err instanceof Error ? err.message : "Google Drive API request failed",
        );
        throw new AppError(
          status && status >= 400 && status < 500 ? status : 502,
          status === 404
            ? "GOOGLE_DRIVE_NOT_FOUND"
            : status === 403
              ? "GOOGLE_DRIVE_FORBIDDEN"
              : "GOOGLE_DRIVE_API_ERROR",
          safeMsg,
        );
      }
    }
    throw new AppError(502, "GOOGLE_DRIVE_API_ERROR", "Google Drive request exhausted retries");
  }

  async listFolders(input: {
    accessToken: string;
    pageToken?: string;
    parentFolderId?: string;
    query?: string;
    includeSharedDrives: boolean;
    driveId?: string;
    pageSize?: number;
  }): Promise<{ folders: DriveFolderItem[]; nextPageToken: string | null }> {
    const drive = this.driveFactory(input.accessToken);
    const clauses = [`mimeType = '${GOOGLE_FOLDER_MIME}'`, "trashed = false"];
    if (input.parentFolderId) {
      clauses.push(`'${escapeDriveQueryLiteral(input.parentFolderId)}' in parents`);
    }
    if (input.query?.trim()) {
      clauses.push(`name contains '${escapeDriveQueryLiteral(input.query.trim())}'`);
    }

    const res = await this.executeWithRetry(() =>
      drive.files.list({
        q: clauses.join(" and "),
        pageSize: Math.min(100, Math.max(1, input.pageSize ?? 50)),
        ...(input.pageToken ? { pageToken: input.pageToken } : {}),
        supportsAllDrives: input.includeSharedDrives,
        includeItemsFromAllDrives: input.includeSharedDrives,
        ...(input.driveId ? { driveId: input.driveId, corpora: "drive" } : {}),
        fields: "nextPageToken,files(id,name,parents,driveId,modifiedTime,webViewLink)",
        orderBy: "name",
      }),
    );

    const parsed = DriveFileListResponseSchema.parse(res.data);
    return {
      folders: parsed.files.map((f) => ({
        id: f.id,
        name: f.name,
        parents: f.parents ?? [],
        driveId: f.driveId ?? null,
        modifiedTime: f.modifiedTime ?? null,
        webViewLink: f.webViewLink ?? null,
      })),
      nextPageToken: parsed.nextPageToken ?? null,
    };
  }

  async getFolderMetadata(input: {
    accessToken: string;
    folderId: string;
    includeSharedDrives: boolean;
  }): Promise<DriveFolderItem> {
    const drive = this.driveFactory(input.accessToken);
    const res = await this.executeWithRetry(() =>
      drive.files.get({
        fileId: input.folderId,
        supportsAllDrives: input.includeSharedDrives,
        fields: "id,name,mimeType,trashed,parents,driveId,modifiedTime,webViewLink",
      }),
    );
    const parsed = DriveFileSchema.parse(res.data);
    if (parsed.mimeType !== GOOGLE_FOLDER_MIME) {
      throw new AppError(
        400,
        "INVALID_DRIVE_FOLDER",
        `Drive item '${input.folderId}' is not a Google Drive folder`,
      );
    }
    if (parsed.trashed) {
      throw new AppError(400, "TRASHED_DRIVE_FOLDER", `Drive folder '${parsed.name}' is in Trash`);
    }
    return {
      id: parsed.id,
      name: parsed.name,
      parents: parsed.parents ?? [],
      driveId: parsed.driveId ?? null,
      modifiedTime: parsed.modifiedTime ?? null,
      webViewLink: parsed.webViewLink ?? null,
    };
  }

  async listFilesInFolder(input: {
    accessToken: string;
    folderId: string;
    pageToken?: string;
    includeSharedDrives: boolean;
    pageSize?: number;
  }): Promise<{ files: DriveFileMetadata[]; nextPageToken: string | null }> {
    const drive = this.driveFactory(input.accessToken);
    const res = await this.executeWithRetry(() =>
      drive.files.list({
        q: `'${escapeDriveQueryLiteral(input.folderId)}' in parents and trashed = false`,
        pageSize: Math.min(200, Math.max(1, input.pageSize ?? 100)),
        ...(input.pageToken ? { pageToken: input.pageToken } : {}),
        supportsAllDrives: input.includeSharedDrives,
        includeItemsFromAllDrives: input.includeSharedDrives,
        fields: `nextPageToken,files(${FILE_METADATA_FIELDS})`,
      }),
    );
    const parsed = DriveFileListResponseSchema.parse(res.data);
    return {
      files: parsed.files,
      nextPageToken: parsed.nextPageToken ?? null,
    };
  }

  async getFileMetadata(input: {
    accessToken: string;
    fileId: string;
    includeSharedDrives: boolean;
  }): Promise<DriveFileMetadata> {
    const drive = this.driveFactory(input.accessToken);
    const res = await this.executeWithRetry(() =>
      drive.files.get({
        fileId: input.fileId,
        supportsAllDrives: input.includeSharedDrives,
        fields: FILE_METADATA_FIELDS,
      }),
    );
    return DriveFileSchema.parse(res.data);
  }

  async listFilePermissions(input: {
    accessToken: string;
    fileId: string;
    includeSharedDrives: boolean;
  }): Promise<{ aclPrincipals: string[]; failClosed: boolean }> {
    const drive = this.driveFactory(input.accessToken);
    try {
      const collected: DrivePermissionEntry[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const res = await this.executeWithRetry(() =>
          drive.permissions.list({
            fileId: input.fileId,
            supportsAllDrives: input.includeSharedDrives,
            pageSize: 100,
            ...(pageToken ? { pageToken } : {}),
            fields: "nextPageToken,permissions(id,type,role,emailAddress,domain,deleted)",
          }),
        );
        const parsed = DrivePermissionsListResponseSchema.parse(res.data);
        collected.push(...parsed.permissions);
        if (!parsed.nextPageToken) {
          return {
            aclPrincipals: normalizeAclPrincipals(collected),
            failClosed: false,
          };
        }
        pageToken = parsed.nextPageToken;
      }
      // Fail closed if permission list exceeds safety bound
      return { aclPrincipals: [], failClosed: true };
    } catch (err: unknown) {
      if (err instanceof GoogleDriveAuthExpiredError) {
        throw err;
      }
      // Missing or forbidden permission metadata must fail closed
      return { aclPrincipals: [], failClosed: true };
    }
  }

  async downloadFileBytes(input: {
    accessToken: string;
    fileId: string;
    maxBytes: number;
  }): Promise<Buffer> {
    const drive = this.driveFactory(input.accessToken);
    const res = await this.executeWithRetry(() =>
      drive.files.get(
        {
          fileId: input.fileId,
          alt: "media",
          supportsAllDrives: true,
        },
        { responseType: "arraybuffer" },
      ),
    );
    const buf = toArrayBufferPayload(res.data);
    if (buf.length > input.maxBytes) {
      throw new AppError(
        413,
        "GOOGLE_DRIVE_FILE_TOO_LARGE",
        `Drive file exceeds maximum allowed size (${String(input.maxBytes)} bytes)`,
      );
    }
    return buf;
  }

  async exportWorkspaceFileBytes(input: {
    accessToken: string;
    fileId: string;
    mimeType: string;
    maxBytes: number;
  }): Promise<Buffer> {
    const drive = this.driveFactory(input.accessToken);
    const res = await this.executeWithRetry(() =>
      drive.files.export(
        {
          fileId: input.fileId,
          mimeType: input.mimeType,
        },
        { responseType: "arraybuffer" },
      ),
    );
    const buf = toArrayBufferPayload(res.data);
    if (buf.length > input.maxBytes) {
      throw new AppError(
        413,
        "GOOGLE_DRIVE_FILE_TOO_LARGE",
        `Exported Google Workspace file exceeds maximum size (${String(input.maxBytes)} bytes)`,
      );
    }
    return buf;
  }

  async getStartPageToken(input: {
    accessToken: string;
    includeSharedDrives: boolean;
    driveId?: string;
  }): Promise<string> {
    const drive = this.driveFactory(input.accessToken);
    const res = await this.executeWithRetry(() =>
      drive.changes.getStartPageToken({
        supportsAllDrives: input.includeSharedDrives,
        ...(input.driveId ? { driveId: input.driveId } : {}),
      }),
    );
    return DriveStartPageTokenResponseSchema.parse(res.data).startPageToken;
  }

  async listChanges(input: {
    accessToken: string;
    pageToken: string;
    includeSharedDrives: boolean;
    driveId?: string;
    pageSize?: number;
  }): Promise<DriveChangesPage> {
    const drive = this.driveFactory(input.accessToken);
    const res = await this.executeWithRetry(() =>
      drive.changes.list({
        pageToken: input.pageToken,
        pageSize: Math.min(200, Math.max(1, input.pageSize ?? 100)),
        supportsAllDrives: input.includeSharedDrives,
        includeItemsFromAllDrives: input.includeSharedDrives,
        includeRemoved: true,
        ...(input.driveId ? { driveId: input.driveId } : {}),
        fields: `nextPageToken,newStartPageToken,changes(changeType,time,removed,fileId,driveId,file(${FILE_METADATA_FIELDS}))`,
      }),
    );
    const parsed = DriveChangesListResponseSchema.parse(res.data);
    return {
      nextPageToken: parsed.nextPageToken ?? null,
      newStartPageToken: parsed.newStartPageToken ?? null,
      changes: parsed.changes,
    };
  }

  async watchChanges(input: {
    accessToken: string;
    pageToken: string;
    channelId: string;
    webhookAddress: string;
    webhookToken: string;
    expirationMs: number;
    includeSharedDrives: boolean;
    driveId?: string;
  }): Promise<DriveWatchChannelResult> {
    const drive = this.driveFactory(input.accessToken);
    const res = await this.executeWithRetry(() =>
      drive.changes.watch({
        pageToken: input.pageToken,
        supportsAllDrives: input.includeSharedDrives,
        includeItemsFromAllDrives: input.includeSharedDrives,
        ...(input.driveId ? { driveId: input.driveId } : {}),
        requestBody: {
          id: input.channelId,
          type: "web_hook",
          address: input.webhookAddress,
          token: input.webhookToken,
          expiration: String(input.expirationMs),
        },
      }),
    );
    const parsed = DriveWatchChannelResponseSchema.parse(res.data);
    return {
      channelId: parsed.id,
      resourceId: parsed.resourceId,
      expirationMs: parsed.expiration ? Number(parsed.expiration) : input.expirationMs,
    };
  }

  async stopChannel(input: {
    accessToken: string;
    channelId: string;
    resourceId: string;
  }): Promise<void> {
    const drive = this.driveFactory(input.accessToken);
    try {
      await this.executeWithRetry(() =>
        drive.channels.stop({
          requestBody: {
            id: input.channelId,
            resourceId: input.resourceId,
          },
        }),
      );
    } catch {
      // Best-effort channel stop during disconnect/renewal
    }
  }
}
