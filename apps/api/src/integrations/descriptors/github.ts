import { z } from "zod";
import type {
  ConnectorDescriptor,
  ConnectorExecutionContext,
  ConnectorHealthReport,
  IntegrationConnector,
} from "../types.js";

export const GITHUB_SOURCE_TYPES = ["docs", "pull_requests", "issues", "commits"] as const;
export type GitHubSourceType = (typeof GITHUB_SOURCE_TYPES)[number];

export const DEFAULT_GITHUB_DOC_EXTENSIONS = [".md", ".mdx", ".txt", ".rst"] as const;
export const DEFAULT_GITHUB_EXCLUDE_PATHS = [
  "node_modules/",
  "vendor/",
  "dist/",
  "build/",
  ".git/",
  "coverage/",
  ".next/",
  ".turbo/",
  "out/",
  "target/",
  "__pycache__/",
  ".env",
] as const;

export const GitHubRepoSelectionSchema = z.object({
  id: z.number().int().positive(),
  owner: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(100),
  fullName: z.string().trim().min(3).max(201),
  defaultBranch: z.string().trim().min(1).max(200).default("main"),
  private: z.boolean().default(false),
  visibility: z.enum(["public", "private", "internal"]).default("private"),
});

export type GitHubRepoSelection = z.infer<typeof GitHubRepoSelectionSchema>;

export const GitHubConfigSchema = z.object({
  installationId: z.string().trim().regex(/^\d+$/, "installationId must be numeric").optional(),
  selectedRepositories: z.array(GitHubRepoSelectionSchema).max(100).default([]),
  sourceTypes: z
    .array(z.enum(GITHUB_SOURCE_TYPES))
    .min(1)
    .default(["docs", "pull_requests", "issues"]),
  docExtensions: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^\.[a-z0-9]+$/, "docExtensions entries must start with '.'"),
    )
    .max(20)
    .default([...DEFAULT_GITHUB_DOC_EXTENSIONS]),
  includePaths: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  excludePaths: z
    .array(z.string().trim().min(1).max(200))
    .max(100)
    .default([...DEFAULT_GITHUB_EXCLUDE_PATHS]),
  historyWindowDays: z.coerce.number().int().min(1).max(365).default(30),
  maxFileBytes: z.coerce
    .number()
    .int()
    .min(1024)
    .max(5 * 1024 * 1024)
    .default(1024 * 1024),
  maxCommitsPerRepo: z.coerce.number().int().min(1).max(200).default(50),
});

export type GitHubConnectorConfig = z.infer<typeof GitHubConfigSchema>;

export const githubDescriptor: ConnectorDescriptor<GitHubConnectorConfig> = {
  id: "github",
  displayName: "GitHub",
  description:
    "Read-only GitHub App connector syncing repository documentation, pull requests, issues, and recent commits via checkpointed incremental sync and HMAC-verified webhooks.",
  authType: "app_installation",
  supportedCapabilities: [
    "validate",
    "initial_sync",
    "incremental_sync",
    "retrieve_resource",
    "process_event",
    "checkpoint_management",
  ],
  supportedResourceTypes: ["repository_doc", "pull_request", "issue", "commit"],
  supportedMimeTypes: ["text/markdown", "text/plain"],
  configSchema: GitHubConfigSchema,
  oauthScopeNotes: {
    recommendedMvpScopes: ["metadata:read", "contents:read", "pull_requests:read", "issues:read"],
    broadOrgScopes: [],
    verificationSummary:
      "Uses a least-privilege read-only GitHub App with short-lived installation access tokens. No write permissions are requested and no installation tokens are persisted to PostgreSQL. Only administrator-selected repositories are ingested.",
  },
  implementedInRuntime: true,
};

export class GitHubReadinessConnector implements IntegrationConnector<GitHubConnectorConfig> {
  public readonly descriptor = {
    ...githubDescriptor,
    implementedInRuntime: false,
  };

  validateConnection(ctx: ConnectorExecutionContext): Promise<ConnectorHealthReport> {
    const parsed = GitHubConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      return Promise.resolve({
        healthy: false,
        status: "error",
        checkedAt: new Date().toISOString(),
        message: "GitHub connection configuration is invalid",
      });
    }
    return Promise.resolve({
      healthy: false,
      status: "pending",
      checkedAt: new Date().toISOString(),
      message: "GitHub App environment credentials are not configured on this server.",
    });
  }

  reportHealth(ctx: ConnectorExecutionContext): Promise<ConnectorHealthReport> {
    return this.validateConnection(ctx);
  }
}
