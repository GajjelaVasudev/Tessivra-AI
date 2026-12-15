import crypto from "node:crypto";
import { z } from "zod";
import {
  GitHubConfigSchema,
  githubDescriptor,
  type GitHubConnectorConfig,
  type GitHubRepoSelection,
} from "../descriptors/github.js";
import { sanitizeExternalText } from "../security.js";
import type {
  ConnectorExecutionContext,
  ConnectorHealthReport,
  EventProcessingCapable,
  IncrementalSyncCapable,
  InitialSyncCapable,
  IntegrationConnector,
  IntegrationEventType,
  IntegrationSyncResult,
  NormalizedExternalResource,
  NormalizedIntegrationEventInput,
  ResourceRetrievalCapable,
  SyncCheckpointPayload,
} from "../types.js";
import {
  GitHubApiError,
  verifyGitHubWebhookSignature,
  type GitHubAppAuthService,
} from "./app-auth.js";
import {
  isDocumentationPathAllowed,
  isSafeRepositoryPath,
  type GitHubApiClient,
  type GitHubCommitSummary,
  type GitHubIssue,
  type GitHubPullRequest,
} from "./client.js";

const SUPPORTED_WEBHOOK_EVENTS = new Set([
  "installation",
  "installation_repositories",
  "push",
  "pull_request",
  "issues",
  "issue_comment",
]);

const MAX_WEBHOOK_PAYLOAD_BYTES = 2 * 1024 * 1024;

export const GitHubCursorSchema = z.object({
  lastSyncedAt: z.string().nullable().optional(),
  lastCommitSha: z.string().nullable().optional(),
  prUpdatedAt: z.string().nullable().optional(),
  issueUpdatedAt: z.string().nullable().optional(),
});

export type GitHubCursorState = z.infer<typeof GitHubCursorSchema>;

export function normalizeGitHubResourceFilename(prefix: string, name: string): string {
  const cleanPrefix = prefix
    .replace(/\.{2,}/g, "-")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 80);
  const stem = name.replace(/\.md$/i, "");
  const cleanStem = stem
    .replace(/\.{2,}/g, "-")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  const hashSuffix = crypto
    .createHash("sha256")
    .update(`${prefix}\0${name}`)
    .digest("hex")
    .slice(0, 8);
  const truncatedStem = cleanStem.slice(0, 120).replace(/^[-.]+|[-.]+$/g, "");
  const basePrefix = cleanPrefix || "github";
  const baseStem = truncatedStem || "item";
  const needsDisambiguation =
    cleanStem !== stem || cleanStem.length > 120 || `${basePrefix}-${baseStem}.md`.length > 255;
  const candidateBase = needsDisambiguation
    ? `${basePrefix}-${baseStem}-${hashSuffix}`
    : `${basePrefix}-${baseStem}`;
  return `${candidateBase.slice(0, 251)}.md`;
}

function formatDocResource(input: {
  repo: GitHubRepoSelection;
  filePath: string;
  sha: string;
  htmlUrl: string;
  rawContent: Buffer;
  sourceModifiedAt: Date | null;
}): NormalizedExternalResource {
  const text = input.rawContent.toString("utf8");
  const wrapped = [
    "---",
    `source: github`,
    `resource_type: repository_doc`,
    `repository: ${input.repo.fullName}`,
    `branch: ${input.repo.defaultBranch}`,
    `path: ${input.filePath}`,
    `commit_sha: ${input.sha}`,
    `url: ${input.htmlUrl}`,
    `trust_boundary: untrusted_external_content`,
    "---",
    "",
    text,
  ].join("\n");

  return {
    externalResourceId: `github://${input.repo.fullName}/${input.filePath}`,
    externalResourceType: "repository_doc",
    title: normalizeGitHubResourceFilename(input.repo.name, input.filePath),
    canonicalUri: input.htmlUrl,
    mimeType: "text/markdown",
    externalRevision: input.sha,
    sourceModifiedAt: input.sourceModifiedAt,
    aclPrincipals: [],
    contentBytes: Buffer.from(wrapped, "utf8"),
    metadata: {
      provider: "github",
      logicalTitle: `${input.repo.fullName}/${input.filePath}`,
      repositoryId: input.repo.id,
      repositoryFullName: input.repo.fullName,
      repositoryVisibility: input.repo.visibility,
      branch: input.repo.defaultBranch,
      path: input.filePath,
      commitSha: input.sha,
      htmlUrl: input.htmlUrl,
      statusClassification: "implemented_source",
    },
  };
}

function formatPullRequestResource(input: {
  repo: GitHubRepoSelection;
  pr: GitHubPullRequest;
  changedFiles: string[];
}): NormalizedExternalResource {
  const isMerged = Boolean(input.pr.mergedAt);
  const statusClassification = isMerged ? "merged_change" : "proposed_change";
  const commitRef = input.pr.mergeCommitSha ?? input.pr.headSha;
  const wrapped = [
    "---",
    `source: github`,
    `resource_type: pull_request`,
    `repository: ${input.repo.fullName}`,
    `pr_number: ${String(input.pr.number)}`,
    `state: ${input.pr.state}`,
    `merged: ${String(isMerged)}`,
    `change_status: ${statusClassification}`,
    `base_branch: ${input.pr.baseRef}`,
    `head_branch: ${input.pr.headRef}`,
    `commit_sha: ${commitRef}`,
    `author: ${sanitizeExternalText(input.pr.authorLogin, 100)}`,
    `url: ${input.pr.htmlUrl}`,
    `trust_boundary: untrusted_external_content`,
    "---",
    "",
    `# PR #${String(input.pr.number)}: ${sanitizeExternalText(input.pr.title, 240)}`,
    "",
    isMerged
      ? `Status: MERGED at ${input.pr.mergedAt ?? "unknown"} into ${input.pr.baseRef}.`
      : `Status: ${input.pr.state.toUpperCase()} (${input.pr.draft ? "DRAFT — " : ""}UNMERGED proposed change; NOT implemented organizational truth).`,
    "",
    input.pr.body.trim() || "(No description provided.)",
    "",
    input.changedFiles.length > 0
      ? ["## Changed Files", ...input.changedFiles.slice(0, 100).map((f) => `- ${f}`)].join("\n")
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  return {
    externalResourceId: `github://${input.repo.fullName}/pull/${String(input.pr.number)}`,
    externalResourceType: "pull_request",
    title: normalizeGitHubResourceFilename(
      `${input.repo.name}-pr-${String(input.pr.number)}`,
      input.pr.title,
    ),
    canonicalUri: input.pr.htmlUrl,
    mimeType: "text/markdown",
    externalRevision: `${commitRef}:${input.pr.updatedAt}`,
    sourceModifiedAt: new Date(input.pr.updatedAt),
    aclPrincipals: [],
    contentBytes: Buffer.from(wrapped, "utf8"),
    metadata: {
      provider: "github",
      logicalTitle: `${input.repo.fullName}/pull/${String(input.pr.number)}`,
      repositoryId: input.repo.id,
      repositoryFullName: input.repo.fullName,
      repositoryVisibility: input.repo.visibility,
      pullNumber: input.pr.number,
      prState: input.pr.state,
      merged: isMerged,
      mergedAt: input.pr.mergedAt,
      draft: input.pr.draft,
      baseRef: input.pr.baseRef,
      headRef: input.pr.headRef,
      commitSha: commitRef,
      changedFiles: input.changedFiles.slice(0, 100),
      htmlUrl: input.pr.htmlUrl,
      statusClassification,
    },
  };
}

function formatIssueResource(input: {
  repo: GitHubRepoSelection;
  issue: GitHubIssue;
}): NormalizedExternalResource {
  const wrapped = [
    "---",
    `source: github`,
    `resource_type: issue`,
    `repository: ${input.repo.fullName}`,
    `issue_number: ${String(input.issue.number)}`,
    `state: ${input.issue.state}`,
    `labels: ${input.issue.labels.join(", ")}`,
    `author: ${sanitizeExternalText(input.issue.authorLogin, 100)}`,
    `url: ${input.issue.htmlUrl}`,
    `trust_boundary: untrusted_external_content`,
    "---",
    "",
    `# Issue #${String(input.issue.number)}: ${sanitizeExternalText(input.issue.title, 240)}`,
    "",
    input.issue.body.trim() || "(No description provided.)",
  ].join("\n");

  return {
    externalResourceId: `github://${input.repo.fullName}/issues/${String(input.issue.number)}`,
    externalResourceType: "issue",
    title: normalizeGitHubResourceFilename(
      `${input.repo.name}-issue-${String(input.issue.number)}`,
      input.issue.title,
    ),
    canonicalUri: input.issue.htmlUrl,
    mimeType: "text/markdown",
    externalRevision: input.issue.updatedAt,
    sourceModifiedAt: new Date(input.issue.updatedAt),
    aclPrincipals: [],
    contentBytes: Buffer.from(wrapped, "utf8"),
    metadata: {
      provider: "github",
      logicalTitle: `${input.repo.fullName}/issues/${String(input.issue.number)}`,
      repositoryId: input.repo.id,
      repositoryFullName: input.repo.fullName,
      repositoryVisibility: input.repo.visibility,
      issueNumber: input.issue.number,
      issueState: input.issue.state,
      labels: input.issue.labels,
      htmlUrl: input.issue.htmlUrl,
      statusClassification: "reported_requirement",
    },
  };
}

function formatCommitResource(input: {
  repo: GitHubRepoSelection;
  commit: GitHubCommitSummary;
}): NormalizedExternalResource {
  const shortSha = input.commit.sha.slice(0, 7);
  const firstLine = input.commit.message.split("\n")[0] ?? shortSha;
  const wrapped = [
    "---",
    `source: github`,
    `resource_type: commit`,
    `repository: ${input.repo.fullName}`,
    `commit_sha: ${input.commit.sha}`,
    `author: ${sanitizeExternalText(input.commit.authorName, 120)}`,
    `committed_at: ${input.commit.committedAt}`,
    `url: ${input.commit.htmlUrl}`,
    `trust_boundary: untrusted_external_content`,
    "---",
    "",
    `# Commit ${shortSha}: ${sanitizeExternalText(firstLine, 200)}`,
    "",
    input.commit.message.trim(),
    input.commit.files.length > 0
      ? ["", "## Changed Files", ...input.commit.files.slice(0, 100).map((f) => `- ${f}`)].join(
          "\n",
        )
      : "",
  ].join("\n");

  return {
    externalResourceId: `github://${input.repo.fullName}/commit/${input.commit.sha}`,
    externalResourceType: "commit",
    title: normalizeGitHubResourceFilename(`${input.repo.name}-commit-${shortSha}`, firstLine),
    canonicalUri: input.commit.htmlUrl,
    mimeType: "text/markdown",
    externalRevision: input.commit.sha,
    sourceModifiedAt: new Date(input.commit.committedAt),
    aclPrincipals: [],
    contentBytes: Buffer.from(wrapped, "utf8"),
    metadata: {
      provider: "github",
      logicalTitle: `${input.repo.fullName}/commit/${input.commit.sha}`,
      repositoryId: input.repo.id,
      repositoryFullName: input.repo.fullName,
      repositoryVisibility: input.repo.visibility,
      commitSha: input.commit.sha,
      htmlUrl: input.commit.htmlUrl,
      changedFiles: input.commit.files.slice(0, 100),
      statusClassification: "committed_change",
    },
  };
}

export class GitHubConnector
  implements
    IntegrationConnector<GitHubConnectorConfig>,
    InitialSyncCapable,
    IncrementalSyncCapable,
    ResourceRetrievalCapable,
    EventProcessingCapable
{
  public readonly descriptor = githubDescriptor;
  private readonly auth: GitHubAppAuthService;
  private readonly client: GitHubApiClient;
  private readonly maxSyncItems: number;
  private readonly maxFileBytes: number;

  constructor(options: {
    auth: GitHubAppAuthService;
    client: GitHubApiClient;
    maxSyncItems?: number;
    maxFileBytes?: number;
  }) {
    this.auth = options.auth;
    this.client = options.client;
    this.maxSyncItems = options.maxSyncItems ?? 200;
    this.maxFileBytes = options.maxFileBytes ?? 1024 * 1024;
  }

  private parseConfig(ctx: ConnectorExecutionContext): GitHubConnectorConfig {
    const parsed = GitHubConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      throw new GitHubApiError({
        message: "GitHub connection configuration failed validation",
        status: 400,
        code: "GITHUB_INVALID_CONFIG",
        retryable: false,
      });
    }
    return parsed.data;
  }

  private resolveInstallationId(
    config: GitHubConnectorConfig,
    ctx: ConnectorExecutionContext,
  ): string {
    const id = config.installationId ?? ctx.credentials?.metadata?.installationId;
    if (!id || !/^\d+$/.test(id)) {
      throw new GitHubApiError({
        message: "GitHub installation ID is missing from connection configuration",
        status: 400,
        code: "GITHUB_MISSING_INSTALLATION_ID",
        retryable: false,
      });
    }
    return id;
  }

  public async validateConnection(ctx: ConnectorExecutionContext): Promise<ConnectorHealthReport> {
    const checkedAt = new Date().toISOString();
    if (!this.auth.isConfigured()) {
      return {
        healthy: false,
        status: "pending",
        checkedAt,
        message: "GitHub App environment credentials are not configured.",
      };
    }

    try {
      const config = this.parseConfig(ctx);
      const installationId = this.resolveInstallationId(config, ctx);
      const installation = await this.client.getInstallation(installationId);

      if (installation.suspendedAt) {
        return {
          healthy: false,
          status: "suspended",
          checkedAt,
          message: `GitHub App installation ${installationId} is suspended.`,
          details: { accountLogin: installation.accountLogin, suspended: true },
        };
      }

      return {
        healthy: true,
        status: "active",
        checkedAt,
        message: `Connected to GitHub installation ${installation.accountLogin} (${String(config.selectedRepositories.length)} selected repo(s)).`,
        details: {
          installationId: installation.id,
          accountLogin: installation.accountLogin,
          selectedRepositories: config.selectedRepositories.length,
        },
      };
    } catch (err: unknown) {
      if (err instanceof GitHubApiError) {
        const revoked = err.status === 404 || err.status === 401;
        if (revoked && ctx.onCredentialsRevoked) {
          await ctx.onCredentialsRevoked(err.message);
        }
        return {
          healthy: false,
          status: revoked ? "revoked" : "error",
          checkedAt,
          message: err.message,
        };
      }
      return {
        healthy: false,
        status: "error",
        checkedAt,
        message: err instanceof Error ? err.message : "GitHub validation failed",
      };
    }
  }

  public reportHealth(ctx: ConnectorExecutionContext): Promise<ConnectorHealthReport> {
    return this.validateConnection(ctx);
  }

  public disconnect(ctx: ConnectorExecutionContext): Promise<void> {
    const config = GitHubConfigSchema.safeParse(ctx.config);
    if (config.success && config.data.installationId) {
      this.auth.invalidateInstallationToken(config.data.installationId);
    }
    return Promise.resolve();
  }

  public async runInitialSync(
    ctx: ConnectorExecutionContext,
    checkpoint: SyncCheckpointPayload | null,
  ): Promise<IntegrationSyncResult> {
    return this.runSyncInternal(ctx, checkpoint, "initial");
  }

  public async runIncrementalSync(
    ctx: ConnectorExecutionContext,
    checkpoint: SyncCheckpointPayload | null,
  ): Promise<IntegrationSyncResult> {
    return this.runSyncInternal(ctx, checkpoint, "incremental");
  }

  private async runSyncInternal(
    ctx: ConnectorExecutionContext,
    checkpoint: SyncCheckpointPayload | null,
    mode: "initial" | "incremental",
  ): Promise<IntegrationSyncResult> {
    const config = this.parseConfig(ctx);
    const installationId = this.resolveInstallationId(config, ctx);
    const cursorMap = (checkpoint?.cursorState.repos ?? {}) as Record<string, GitHubCursorState>;

    let itemsSeen = 0;
    let itemsIngested = 0;
    let itemsSkipped = 0;
    let itemsFailed = 0;
    const warnings: string[] = [];
    const nextRepoCursors: Record<string, GitHubCursorState> = { ...cursorMap };

    if (config.selectedRepositories.length === 0) {
      warnings.push("No GitHub repositories are selected for synchronization.");
      return { itemsSeen, itemsIngested, itemsSkipped, itemsFailed, nextCheckpoints: [], warnings };
    }

    const effectiveMaxBytes = Math.min(config.maxFileBytes, this.maxFileBytes);
    const sinceDefault = new Date(
      Date.now() - config.historyWindowDays * 24 * 60 * 60 * 1000,
    ).toISOString();

    for (const repo of config.selectedRepositories) {
      if (itemsSeen >= this.maxSyncItems) {
        warnings.push(`Reached max sync items limit (${String(this.maxSyncItems)}).`);
        break;
      }
      const prevCursor = GitHubCursorSchema.safeParse(cursorMap[repo.fullName] ?? {}).data ?? {};
      const sinceIso =
        mode === "incremental" && prevCursor.lastSyncedAt ? prevCursor.lastSyncedAt : sinceDefault;
      const nowIso = new Date().toISOString();

      let latestPrUpdated = prevCursor.prUpdatedAt ?? null;
      let latestIssueUpdated = prevCursor.issueUpdatedAt ?? null;
      let latestCommitSha = prevCursor.lastCommitSha ?? null;

      // 1. Repository documentation
      if (config.sourceTypes.includes("docs")) {
        try {
          const tree = await this.client.listRepositoryTree(
            installationId,
            repo.owner,
            repo.name,
            repo.defaultBranch,
          );
          if (tree.truncated) {
            warnings.push(`Repository tree for ${repo.fullName} was truncated by GitHub API.`);
          }
          for (const entry of tree.entries) {
            if (itemsSeen >= this.maxSyncItems) break;
            if (entry.type !== "blob") continue;
            if (
              !isDocumentationPathAllowed({
                filePath: entry.path,
                docExtensions: config.docExtensions,
                includePaths: config.includePaths,
                excludePaths: config.excludePaths,
              })
            ) {
              continue;
            }
            if (entry.size > effectiveMaxBytes) {
              itemsSkipped += 1;
              warnings.push(`Skipped oversized file ${repo.fullName}/${entry.path}`);
              continue;
            }
            itemsSeen += 1;
            try {
              const file = await this.client.getFileContent(
                installationId,
                repo.owner,
                repo.name,
                entry.path,
                repo.defaultBranch,
                effectiveMaxBytes,
              );
              const resource = formatDocResource({
                repo,
                filePath: file.path,
                sha: file.sha,
                htmlUrl: file.htmlUrl,
                rawContent: file.content,
                sourceModifiedAt: null,
              });
              const result = ctx.onResource
                ? await ctx.onResource(resource)
                : { skippedUnchanged: false };
              if (result.skippedUnchanged) itemsSkipped += 1;
              else itemsIngested += 1;
            } catch (err: unknown) {
              itemsFailed += 1;
              warnings.push(
                `Failed doc ${repo.fullName}/${entry.path}: ${err instanceof Error ? err.message : "unknown"}`,
              );
            }
          }
        } catch (err: unknown) {
          if (err instanceof GitHubApiError && (err.status === 404 || err.status === 401)) {
            if (ctx.onCredentialsRevoked) {
              await ctx.onCredentialsRevoked(err.message);
            }
            throw err;
          }
          itemsFailed += 1;
          warnings.push(
            `Failed doc tree for ${repo.fullName}: ${err instanceof Error ? err.message : "unknown"}`,
          );
        }
      }

      // 2. Pull requests
      if (config.sourceTypes.includes("pull_requests") && itemsSeen < this.maxSyncItems) {
        try {
          let page = 1;
          let hasMore = true;
          while (hasMore && page <= 5 && itemsSeen < this.maxSyncItems) {
            const resp = await this.client.listPullRequests(installationId, repo.owner, repo.name, {
              page,
              perPage: 30,
              state: "all",
            });
            for (const pr of resp.pullRequests) {
              if (itemsSeen >= this.maxSyncItems) break;
              if (
                mode === "incremental" &&
                prevCursor.prUpdatedAt &&
                pr.updatedAt <= prevCursor.prUpdatedAt
              ) {
                hasMore = false;
                break;
              }
              if (!latestPrUpdated || pr.updatedAt > latestPrUpdated) {
                latestPrUpdated = pr.updatedAt;
              }
              itemsSeen += 1;
              try {
                const changedFiles = await this.client.getPullRequestFiles(
                  installationId,
                  repo.owner,
                  repo.name,
                  pr.number,
                );
                const resource = formatPullRequestResource({ repo, pr, changedFiles });
                const result = ctx.onResource
                  ? await ctx.onResource(resource)
                  : { skippedUnchanged: false };
                if (result.skippedUnchanged) itemsSkipped += 1;
                else itemsIngested += 1;
              } catch (err: unknown) {
                itemsFailed += 1;
                warnings.push(
                  `Failed PR ${repo.fullName}#${String(pr.number)}: ${err instanceof Error ? err.message : "unknown"}`,
                );
              }
            }
            hasMore = resp.hasMore;
            page += 1;
          }
        } catch (err: unknown) {
          itemsFailed += 1;
          warnings.push(
            `Failed PR sync for ${repo.fullName}: ${err instanceof Error ? err.message : "unknown"}`,
          );
        }
      }

      // 3. Issues
      if (config.sourceTypes.includes("issues") && itemsSeen < this.maxSyncItems) {
        try {
          let page = 1;
          let hasMore = true;
          while (hasMore && page <= 5 && itemsSeen < this.maxSyncItems) {
            const resp = await this.client.listIssues(installationId, repo.owner, repo.name, {
              page,
              perPage: 30,
              since: sinceIso,
            });
            for (const issue of resp.issues) {
              if (itemsSeen >= this.maxSyncItems) break;
              if (!latestIssueUpdated || issue.updatedAt > latestIssueUpdated) {
                latestIssueUpdated = issue.updatedAt;
              }
              itemsSeen += 1;
              try {
                const resource = formatIssueResource({ repo, issue });
                const result = ctx.onResource
                  ? await ctx.onResource(resource)
                  : { skippedUnchanged: false };
                if (result.skippedUnchanged) itemsSkipped += 1;
                else itemsIngested += 1;
              } catch (err: unknown) {
                itemsFailed += 1;
                warnings.push(
                  `Failed issue ${repo.fullName}#${String(issue.number)}: ${err instanceof Error ? err.message : "unknown"}`,
                );
              }
            }
            hasMore = resp.hasMore;
            page += 1;
          }
        } catch (err: unknown) {
          itemsFailed += 1;
          warnings.push(
            `Failed issues sync for ${repo.fullName}: ${err instanceof Error ? err.message : "unknown"}`,
          );
        }
      }

      // 4. Recent commits (bounded)
      if (config.sourceTypes.includes("commits") && itemsSeen < this.maxSyncItems) {
        try {
          const perPage = Math.min(config.maxCommitsPerRepo, 50);
          const resp = await this.client.listCommits(installationId, repo.owner, repo.name, {
            sha: repo.defaultBranch,
            since: sinceIso,
            page: 1,
            perPage,
          });
          for (const commit of resp.commits) {
            if (itemsSeen >= this.maxSyncItems) break;
            if (mode === "incremental" && prevCursor.lastCommitSha === commit.sha) {
              break;
            }
            if (!latestCommitSha) {
              latestCommitSha = commit.sha;
            }
            itemsSeen += 1;
            try {
              const resource = formatCommitResource({ repo, commit });
              const result = ctx.onResource
                ? await ctx.onResource(resource)
                : { skippedUnchanged: false };
              if (result.skippedUnchanged) itemsSkipped += 1;
              else itemsIngested += 1;
            } catch (err: unknown) {
              itemsFailed += 1;
              warnings.push(
                `Failed commit ${repo.fullName}@${commit.sha.slice(0, 7)}: ${err instanceof Error ? err.message : "unknown"}`,
              );
            }
          }
          if (resp.commits[0]) {
            latestCommitSha = resp.commits[0].sha;
          }
        } catch (err: unknown) {
          itemsFailed += 1;
          warnings.push(
            `Failed commits sync for ${repo.fullName}: ${err instanceof Error ? err.message : "unknown"}`,
          );
        }
      }

      nextRepoCursors[repo.fullName] = {
        lastSyncedAt: nowIso,
        lastCommitSha: latestCommitSha,
        prUpdatedAt: latestPrUpdated,
        issueUpdatedAt: latestIssueUpdated,
      };
    }

    const nextCheckpoint: SyncCheckpointPayload = {
      scopeKey: "default",
      checkpointType: "cursor",
      cursorState: { repos: nextRepoCursors },
    };

    if (itemsFailed === 0 && ctx.onCheckpoint) {
      await ctx.onCheckpoint(nextCheckpoint);
    }

    return {
      itemsSeen,
      itemsIngested,
      itemsSkipped,
      itemsFailed,
      nextCheckpoints: itemsFailed === 0 ? [nextCheckpoint] : [],
      warnings,
    };
  }

  public async retrieveResource(
    ctx: ConnectorExecutionContext,
    externalResourceId: string,
    revision?: string | null,
  ): Promise<NormalizedExternalResource> {
    const config = this.parseConfig(ctx);
    const installationId = this.resolveInstallationId(config, ctx);

    const parsed = externalResourceId.match(/^github:\/\/([^/]+\/[^/]+)\/(.+)$/);
    if (!parsed || !parsed[1] || !parsed[2]) {
      throw new GitHubApiError({
        message: `Invalid GitHub external resource ID: ${externalResourceId}`,
        status: 400,
        code: "GITHUB_INVALID_RESOURCE_ID",
        retryable: false,
      });
    }
    const [, fullName, rest] = parsed;
    const repo = config.selectedRepositories.find(
      (r) => r.fullName.toLowerCase() === fullName.toLowerCase(),
    );
    if (!repo) {
      throw new GitHubApiError({
        message: `Repository ${fullName} is not selected for this connection`,
        status: 403,
        code: "GITHUB_REPO_NOT_SELECTED",
        retryable: false,
      });
    }

    const prMatch = rest.match(/^pull\/(\d+)$/);
    if (prMatch && prMatch[1]) {
      const prNum = Number(prMatch[1]);
      const pr = await this.client.getPullRequest(installationId, repo.owner, repo.name, prNum);
      const changedFiles = await this.client.getPullRequestFiles(
        installationId,
        repo.owner,
        repo.name,
        prNum,
      );
      return formatPullRequestResource({ repo, pr, changedFiles });
    }

    const issueMatch = rest.match(/^issues\/(\d+)$/);
    if (issueMatch && issueMatch[1]) {
      const issue = await this.client.getIssue(
        installationId,
        repo.owner,
        repo.name,
        Number(issueMatch[1]),
      );
      return formatIssueResource({ repo, issue });
    }

    if (!isSafeRepositoryPath(rest)) {
      throw new GitHubApiError({
        message: `Unsafe GitHub file path: ${rest}`,
        status: 400,
        code: "GITHUB_UNSAFE_PATH",
        retryable: false,
      });
    }
    const ref = revision ?? repo.defaultBranch;
    const file = await this.client.getFileContent(
      installationId,
      repo.owner,
      repo.name,
      rest,
      ref,
      Math.min(config.maxFileBytes, this.maxFileBytes),
    );
    return formatDocResource({
      repo,
      filePath: file.path,
      sha: file.sha,
      htmlUrl: file.htmlUrl,
      rawContent: file.content,
      sourceModifiedAt: null,
    });
  }

  public normalizeAndVerifyEvent(input: {
    headers: Record<string, string>;
    rawBody: Buffer;
    secretOrToken: string;
    connectionId: string;
    organizationId: string;
  }): Promise<NormalizedIntegrationEventInput | null> {
    if (input.rawBody.length > MAX_WEBHOOK_PAYLOAD_BYTES) {
      throw new GitHubApiError({
        message: "GitHub webhook payload exceeds maximum allowed size",
        status: 413,
        code: "GITHUB_WEBHOOK_TOO_LARGE",
        retryable: false,
      });
    }
    const normalizedHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.headers)) {
      normalizedHeaders[k.toLowerCase()] = v;
    }

    const eventName = normalizedHeaders["x-github-event"]?.trim();
    const deliveryId = normalizedHeaders["x-github-delivery"]?.trim();
    const signature = normalizedHeaders["x-hub-signature-256"];

    if (!eventName || !deliveryId) {
      throw new GitHubApiError({
        message: "Missing required GitHub webhook headers (X-GitHub-Event / X-GitHub-Delivery)",
        status: 400,
        code: "GITHUB_WEBHOOK_MISSING_HEADERS",
        retryable: false,
      });
    }

    if (
      !verifyGitHubWebhookSignature({
        rawBody: input.rawBody,
        signatureHeader: signature,
        webhookSecret: input.secretOrToken,
      })
    ) {
      throw new GitHubApiError({
        message: "Invalid GitHub webhook signature",
        status: 401,
        code: "GITHUB_WEBHOOK_INVALID_SIGNATURE",
        retryable: false,
      });
    }

    if (!SUPPORTED_WEBHOOK_EVENTS.has(eventName)) {
      return Promise.resolve(null);
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(input.rawBody.toString("utf8")) as Record<string, unknown>;
    } catch {
      throw new GitHubApiError({
        message: "GitHub webhook body is not valid JSON",
        status: 400,
        code: "GITHUB_WEBHOOK_INVALID_JSON",
        retryable: false,
      });
    }

    const action = typeof payload.action === "string" ? payload.action : "";
    const repoObj = payload.repository as { full_name?: string } | undefined;
    const repoFullName = typeof repoObj?.full_name === "string" ? repoObj.full_name : null;

    let eventType: IntegrationEventType = "resource.updated";
    let externalResourceId: string | null = repoFullName ? `github://${repoFullName}` : null;
    let sourceRevision: string | null = null;

    if (eventName === "installation") {
      if (action === "deleted") eventType = "source.connection_revoked";
      else if (action === "suspend") eventType = "source.connection_suspended";
      else if (action === "unsuspend") eventType = "resource.updated";
      else return Promise.resolve(null);
    } else if (eventName === "installation_repositories") {
      if (action === "removed") eventType = "resource.permission_changed";
      else if (action === "added") eventType = "resource.updated";
      else return Promise.resolve(null);
    } else if (eventName === "pull_request") {
      const prObj = payload.pull_request as
        { number?: number; updated_at?: string; head?: { sha?: string } } | undefined;
      if (typeof prObj?.number === "number" && repoFullName) {
        externalResourceId = `github://${repoFullName}/pull/${String(prObj.number)}`;
      }
      sourceRevision = prObj?.head?.sha ?? prObj?.updated_at ?? null;
      eventType = action === "opened" ? "resource.created" : "resource.updated";
    } else if (eventName === "issues" || eventName === "issue_comment") {
      const issueObj = payload.issue as { number?: number; updated_at?: string } | undefined;
      if (typeof issueObj?.number === "number" && repoFullName) {
        externalResourceId = `github://${repoFullName}/issues/${String(issueObj.number)}`;
      }
      sourceRevision = issueObj?.updated_at ?? null;
      eventType =
        eventName === "issues" && action === "deleted"
          ? "resource.deleted"
          : action === "opened"
            ? "resource.created"
            : "resource.updated";
    } else if (eventName === "push") {
      const afterSha = typeof payload.after === "string" ? payload.after : null;
      sourceRevision = afterSha;
      eventType = "resource.updated";
    }

    return Promise.resolve({
      organizationId: input.organizationId,
      connectionId: input.connectionId,
      connectorType: "github",
      externalEventId: `github-delivery:${deliveryId}`,
      externalResourceId,
      eventType,
      sourceRevision,
      sourceOccurredAt: new Date(),
      verifiedMetadata: {
        githubEvent: eventName,
        action,
        deliveryId,
        repositoryFullName: repoFullName,
      },
      coalesceKey: externalResourceId ? `${input.connectionId}:${externalResourceId}` : null,
    });
  }

  public async processEvent(
    ctx: ConnectorExecutionContext,
    event: NormalizedIntegrationEventInput,
  ): Promise<{ handled: boolean; resource?: NormalizedExternalResource; warnings?: string[] }> {
    const rawEvent = event.verifiedMetadata?.githubEvent;
    const githubEvent = typeof rawEvent === "string" ? rawEvent : "";
    if (event.eventType === "source.connection_revoked") {
      if (ctx.onCredentialsRevoked) {
        await ctx.onCredentialsRevoked("GitHub App installation was deleted/revoked.");
      }
      return { handled: true, warnings: ["GitHub installation revoked; sync stopped."] };
    }
    if (event.eventType === "source.connection_suspended") {
      return { handled: true, warnings: ["GitHub installation suspended."] };
    }
    if (
      githubEvent === "pull_request" ||
      githubEvent === "issues" ||
      githubEvent === "issue_comment"
    ) {
      if (!event.externalResourceId) return { handled: false };
      const resource = await this.retrieveResource(
        ctx,
        event.externalResourceId,
        event.sourceRevision,
      );
      return { handled: true, resource };
    }
    if (githubEvent === "push") {
      await this.runIncrementalSync(ctx, null);
      return { handled: true };
    }
    return { handled: true };
  }
}
