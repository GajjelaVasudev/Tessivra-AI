import { z } from "zod";
import { validateExternalResourceUrl } from "../security.js";
import type {
  ConnectorDescriptor,
  ConnectorExecutionContext,
  ConnectorHealthReport,
  IntegrationConnector,
} from "../types.js";

export const GoogleDriveFolderSelectionSchema = z.object({
  id: z.string().trim().min(1).max(256),
  name: z.string().trim().min(1).max(255).optional(),
  driveId: z.string().trim().min(1).max(128).nullable().optional(),
});

export const GoogleDriveConfigSchema = z.object({
  oauthScopeProfile: z.enum(["drive.file", "drive.readonly"]).default("drive.file"),
  includeSharedDrives: z.boolean().default(true),
  includeSubfolders: z.boolean().default(true),
  sharedDriveIds: z.array(z.string().trim().min(1).max(128)).max(50).default([]),
  folderAllowList: z.array(z.string().trim().min(1).max(256)).max(100).default([]),
  selectedFolders: z.array(GoogleDriveFolderSelectionSchema).max(100).default([]),
  exportFormats: z
    .object({
      googleDoc: z.enum(["docx", "pdf", "txt"]).default("docx"),
      googleSheets: z.enum(["csv", "pdf"]).default("csv"),
      googleSlides: z.enum(["pdf", "txt"]).default("pdf"),
    })
    .default({ googleDoc: "docx", googleSheets: "csv", googleSlides: "pdf" }),
  watchCallbackUrl: z
    .string()
    .trim()
    .optional()
    .refine((val) => {
      if (!val) return true;
      try {
        validateExternalResourceUrl(val, { requireHttps: true });
        return true;
      } catch {
        return false;
      }
    }, "watchCallbackUrl must be a valid public HTTPS URL"),
});

export type GoogleDriveConfig = z.infer<typeof GoogleDriveConfigSchema>;

export const googleDriveDescriptor: ConnectorDescriptor<GoogleDriveConfig> = {
  id: "google_drive",
  displayName: "Google Drive",
  description:
    "Syncs PDFs, DOCX, DOC, TXT, CSV, Google Docs, Google Sheets, and Google Slides from authorized folders via Drive v3 API, Changes API cursors, and watch webhooks.",
  authType: "oauth2",
  supportedCapabilities: [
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
  ],
  supportedResourceTypes: [
    "google_doc",
    "google_sheets",
    "google_slides",
    "pdf",
    "docx",
    "doc",
    "csv",
    "text",
    "shared_drive_file",
  ],
  supportedMimeTypes: [
    "application/vnd.google-apps.document",
    "application/vnd.google-apps.spreadsheet",
    "application/vnd.google-apps.presentation",
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/msword",
    "text/plain",
    "text/csv",
  ],
  configSchema: GoogleDriveConfigSchema,
  oauthScopeNotes: {
    recommendedMvpScopes: ["https://www.googleapis.com/auth/drive.file"],
    broadOrgScopes: [
      "https://www.googleapis.com/auth/drive.readonly",
      "https://www.googleapis.com/auth/drive.metadata.readonly",
    ],
    verificationSummary:
      "MVP defaults to non-restricted `drive.file` (user explicitly grants/selects specific policy folders or files; it does NOT grant unrestricted access to existing org Drive content). Broad `drive.readonly` is restricted by Google and requires OAuth app verification + CASA assessment before general rollout.",
  },
  implementedInRuntime: true,
};

/**
 * M0 Google Drive readiness adapter implementing only descriptor, config validation, and
 * structural readiness reporting. Live Google OAuth & Drive v3 API requests belong strictly to M1.
 */
export class GoogleDriveReadinessConnector implements IntegrationConnector<GoogleDriveConfig> {
  public readonly descriptor = {
    ...googleDriveDescriptor,
    implementedInRuntime: false,
  };

  validateConnection(ctx: ConnectorExecutionContext): Promise<ConnectorHealthReport> {
    const parsed = GoogleDriveConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      return Promise.resolve({
        healthy: false,
        status: "error",
        checkedAt: new Date().toISOString(),
        message: "Google Drive connection configuration is invalid",
      });
    }

    return Promise.resolve({
      healthy: true,
      status: ctx.credentials?.refreshToken || ctx.credentials?.accessToken ? "active" : "pending",
      checkedAt: new Date().toISOString(),
      message:
        "Google Drive readiness contract verified; live OAuth and Changes API execution is scheduled for M1.",
      details: {
        oauthScopeProfile: parsed.data.oauthScopeProfile,
        includeSharedDrives: parsed.data.includeSharedDrives,
        implementedInRuntime: false,
      },
    });
  }

  reportHealth(ctx: ConnectorExecutionContext): Promise<ConnectorHealthReport> {
    return this.validateConnection(ctx);
  }
}
