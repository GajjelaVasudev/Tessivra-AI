import { z } from "zod";
import { validateExternalResourceUrl } from "../security.js";
import type {
  ConnectorDescriptor,
  ConnectorExecutionContext,
  ConnectorHealthReport,
  IntegrationConnector,
} from "../types.js";

export const GoogleDriveConfigSchema = z.object({
  oauthScopeProfile: z.enum(["drive.file", "drive.readonly"]).default("drive.file"),
  includeSharedDrives: z.boolean().default(true),
  sharedDriveIds: z.array(z.string().trim().min(1).max(128)).max(50).default([]),
  folderAllowList: z.array(z.string().trim().min(1).max(256)).max(100).default([]),
  exportFormats: z
    .object({
      googleDoc: z.enum(["docx", "pdf", "txt"]).default("docx"),
      googleSlides: z.enum(["pdf"]).default("pdf"),
    })
    .default({ googleDoc: "docx", googleSlides: "pdf" }),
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
    "Syncs Google Docs, Slides, PDFs, and Word policies/SOPs from Google Drive and Shared Drives via Changes API & webhook watch channels (live Google API execution ships in M1).",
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
    "google_slides",
    "pdf",
    "docx",
    "text",
    "shared_drive_file",
  ],
  supportedMimeTypes: [
    "application/vnd.google-apps.document",
    "application/vnd.google-apps.presentation",
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "text/plain",
  ],
  configSchema: GoogleDriveConfigSchema,
  oauthScopeNotes: {
    recommendedMvpScopes: ["https://www.googleapis.com/auth/drive.file"],
    broadOrgScopes: [
      "https://www.googleapis.com/auth/drive.readonly",
      "https://www.googleapis.com/auth/drive.metadata.readonly",
    ],
    verificationSummary:
      "MVP uses non-restricted `drive.file` (user/admin explicitly picks policy folders or files; does NOT grant unrestricted org-wide Drive read). Broad `drive.readonly` is restricted by Google and requires OAuth app verification + CASA assessment before general rollout.",
  },
  implementedInRuntime: false,
};

/**
 * M0 Google Drive readiness adapter implementing only descriptor, config validation, and
 * structural readiness reporting. Live Google OAuth & Drive v3 API requests belong strictly to M1.
 */
export class GoogleDriveReadinessConnector implements IntegrationConnector<GoogleDriveConfig> {
  public readonly descriptor = googleDriveDescriptor;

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
