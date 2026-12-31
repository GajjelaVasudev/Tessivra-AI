import { GitHubApiError, type GitHubAppAuthService } from "./app-auth.js";

export interface GitHubInstallationSummary {
  id: number;
  appId?: number;
  accountLogin: string;
  accountType: string;
  repositorySelection: "all" | "selected";
  suspendedAt: string | null;
  permissions: Record<string, string>;
}

export interface GitHubRepositorySummary {
  id: number;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  visibility: "public" | "private" | "internal";
  htmlUrl: string;
  archived: boolean;
  pushedAt: string | null;
}

export interface GitHubTreeEntry {
  path: string;
  type: "blob" | "tree" | "commit";
  sha: string;
  size: number;
}

export interface GitHubFileContent {
  path: string;
  sha: string;
  size: number;
  content: Buffer;
  htmlUrl: string;
}

export interface GitHubPullRequest {
  id: number;
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  mergedAt: string | null;
  draft: boolean;
  authorLogin: string;
  baseRef: string;
  headRef: string;
  headSha: string;
  mergeCommitSha: string | null;
  htmlUrl: string;
  createdAt: string;
  updatedAt: string;
  labels: string[];
}

export interface GitHubIssue {
  id: number;
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  authorLogin: string;
  htmlUrl: string;
  createdAt: string;
  updatedAt: string;
  labels: string[];
}

export interface GitHubCommitSummary {
  sha: string;
  message: string;
  authorName: string;
  authorEmail: string | null;
  committedAt: string;
  htmlUrl: string;
  files: string[];
}

export interface GitHubApiClient {
  getInstallation(installationId: string): Promise<GitHubInstallationSummary>;
  listInstallationRepositories(
    installationId: string,
    page: number,
    perPage: number,
  ): Promise<{ repositories: GitHubRepositorySummary[]; totalCount: number; hasMore: boolean }>;
  listRepositoryTree(
    installationId: string,
    owner: string,
    repo: string,
    ref: string,
  ): Promise<{ entries: GitHubTreeEntry[]; truncated: boolean }>;
  getFileContent(
    installationId: string,
    owner: string,
    repo: string,
    filePath: string,
    ref: string,
    maxBytes: number,
  ): Promise<GitHubFileContent>;
  listPullRequests(
    installationId: string,
    owner: string,
    repo: string,
    opts: { page: number; perPage: number; state?: "all" | "open" | "closed" },
  ): Promise<{ pullRequests: GitHubPullRequest[]; hasMore: boolean }>;
  getPullRequest(
    installationId: string,
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<GitHubPullRequest>;
  getPullRequestFiles(
    installationId: string,
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<string[]>;
  listIssues(
    installationId: string,
    owner: string,
    repo: string,
    opts: { page: number; perPage: number; since?: string | null },
  ): Promise<{ issues: GitHubIssue[]; hasMore: boolean }>;
  getIssue(
    installationId: string,
    owner: string,
    repo: string,
    issueNumber: number,
  ): Promise<GitHubIssue>;
  listCommits(
    installationId: string,
    owner: string,
    repo: string,
    opts: { sha: string; since?: string | null; page: number; perPage: number },
  ): Promise<{ commits: GitHubCommitSummary[]; hasMore: boolean }>;
}

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".svg",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".wasm",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".mp4",
  ".mov",
  ".mp3",
  ".wav",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
]);

export function isSafeRepositoryPath(filePath: string): boolean {
  if (!filePath || filePath.length > 512) return false;
  if (filePath.includes("\0") || filePath.includes("\\")) return false;
  if (filePath.startsWith("/") || /^[a-zA-Z]:/.test(filePath)) return false;
  const segments = filePath.split("/");
  if (segments.some((seg) => seg === ".." || seg === "." || seg.length === 0)) {
    return false;
  }
  return true;
}

export function isDocumentationPathAllowed(input: {
  filePath: string;
  docExtensions: string[];
  includePaths: string[];
  excludePaths: string[];
}): boolean {
  if (!isSafeRepositoryPath(input.filePath)) return false;
  const normalized = input.filePath.toLowerCase();
  const baseName = normalized.split("/").pop() ?? normalized;

  // Always block binary extensions and obvious secret filenames
  for (const ext of BINARY_EXTENSIONS) {
    if (normalized.endsWith(ext)) return false;
  }
  if (
    baseName === ".env" ||
    baseName.startsWith(".env.") ||
    baseName.endsWith(".pem") ||
    baseName.endsWith(".key") ||
    baseName.endsWith(".p12") ||
    baseName.endsWith(".pfx") ||
    baseName === "id_rsa" ||
    baseName === "id_ed25519"
  ) {
    return false;
  }

  for (const pattern of input.excludePaths) {
    const p = pattern.toLowerCase();
    if (p.endsWith("/")) {
      if (normalized.startsWith(p) || normalized.includes(`/${p}`)) return false;
    } else if (normalized === p || normalized.startsWith(`${p}/`) || normalized.includes(`/${p}`)) {
      return false;
    }
  }

  if (input.includePaths.length > 0) {
    const matchedInclude = input.includePaths.some((prefix) =>
      normalized.startsWith(prefix.toLowerCase()),
    );
    if (!matchedInclude) return false;
  }

  const hasAllowedExt = input.docExtensions.some((ext) => normalized.endsWith(ext.toLowerCase()));
  const isWellKnownDoc = [
    "readme",
    "license",
    "contributing",
    "security",
    "changelog",
    "codeowners",
  ].includes(baseName);
  return hasAllowedExt || isWellKnownDoc;
}

function parseLinkHasNext(linkHeader: string | null): boolean {
  if (!linkHeader) return false;
  return /rel="next"/i.test(linkHeader);
}

export class HttpGitHubApiClient implements GitHubApiClient {
  private readonly auth: GitHubAppAuthService;
  private readonly apiBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly maxRetries: number;
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(options: {
    auth: GitHubAppAuthService;
    apiBaseUrl?: string;
    fetchFn?: typeof fetch;
    maxRetries?: number;
    sleepFn?: (ms: number) => Promise<void>;
  }) {
    this.auth = options.auth;
    this.apiBaseUrl = (options.apiBaseUrl ?? "https://api.github.com").replace(/\/+$/g, "");
    this.fetchFn = options.fetchFn ?? fetch;
    this.maxRetries = options.maxRetries ?? 2;
    this.sleepFn =
      options.sleepFn ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 2000))));
  }

  private async requestJson(input: {
    path: string;
    authorization: string;
    attempt?: number;
  }): Promise<{ data: unknown; headers: Headers }> {
    const attempt = input.attempt ?? 0;
    const response = await this.fetchFn(`${this.apiBaseUrl}${input.path}`, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: input.authorization,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Tessivra-AI-Connector/0.1",
      },
      signal: AbortSignal.timeout(20_000),
    });

    if (!response.ok) {
      const remaining = response.headers.get("x-ratelimit-remaining");
      const resetHeader = response.headers.get("x-ratelimit-reset");
      const resetAt =
        resetHeader && /^\d+$/.test(resetHeader) ? new Date(Number(resetHeader) * 1000) : null;
      const isSecondaryRateLimit = response.status === 403 && remaining === "0";
      const isRetryable = response.status === 429 || isSecondaryRateLimit || response.status >= 500;

      if (isRetryable && attempt < this.maxRetries) {
        const jitter = Math.floor(Math.random() * 150);
        const backoffMs = 250 * 2 ** attempt + jitter;
        await this.sleepFn(backoffMs);
        return this.requestJson({ ...input, attempt: attempt + 1 });
      }

      const code =
        response.status === 404
          ? "GITHUB_NOT_FOUND"
          : response.status === 401
            ? "GITHUB_UNAUTHORIZED"
            : response.status === 429 || isSecondaryRateLimit
              ? "GITHUB_RATE_LIMITED"
              : response.status === 403
                ? "GITHUB_FORBIDDEN"
                : "GITHUB_API_ERROR";

      throw new GitHubApiError({
        message: `GitHub API GET ${input.path} failed (HTTP ${String(response.status)})`,
        status: response.status,
        code,
        retryable: isRetryable,
        rateLimitResetAt: resetAt,
      });
    }

    const data: unknown = await response.json();
    return { data, headers: response.headers };
  }

  private async installationAuthHeader(installationId: string): Promise<string> {
    const token = await this.auth.getInstallationAccessToken(installationId);
    return `Bearer ${token.token}`;
  }

  public async getInstallation(installationId: string): Promise<GitHubInstallationSummary> {
    const jwt = this.auth.createAppJwt();
    const raw = await this.requestJson({
      path: `/app/installations/${encodeURIComponent(installationId)}`,
      authorization: `Bearer ${jwt}`,
    });
    const data = raw.data as {
      id: number;
      app_id?: number;
      account?: { login?: string; type?: string };
      repository_selection?: "all" | "selected";
      suspended_at?: string | null;
      permissions?: Record<string, string>;
    };

    return {
      id: data.id,
      ...(typeof data.app_id === "number" ? { appId: data.app_id } : {}),
      accountLogin: data.account?.login ?? "unknown",
      accountType: data.account?.type ?? "Organization",
      repositorySelection: data.repository_selection ?? "selected",
      suspendedAt: data.suspended_at ?? null,
      permissions: data.permissions ?? {},
    };
  }

  public async listInstallationRepositories(
    installationId: string,
    page: number,
    perPage: number,
  ): Promise<{ repositories: GitHubRepositorySummary[]; totalCount: number; hasMore: boolean }> {
    const authorization = await this.installationAuthHeader(installationId);
    const raw = await this.requestJson({
      path: `/installation/repositories?per_page=${String(perPage)}&page=${String(page)}`,
      authorization,
    });
    const headers = raw.headers;
    const data = raw.data as {
      total_count: number;
      repositories: Array<{
        id: number;
        name: string;
        full_name: string;
        owner: { login: string };
        default_branch?: string;
        private?: boolean;
        visibility?: "public" | "private" | "internal";
        html_url: string;
        archived?: boolean;
        pushed_at?: string | null;
      }>;
    };

    const repositories: GitHubRepositorySummary[] = data.repositories.map((r) => ({
      id: r.id,
      owner: r.owner.login,
      name: r.name,
      fullName: r.full_name,
      defaultBranch: r.default_branch ?? "main",
      private: Boolean(r.private),
      visibility: r.visibility ?? (r.private ? "private" : "public"),
      htmlUrl: r.html_url,
      archived: Boolean(r.archived),
      pushedAt: r.pushed_at ?? null,
    }));

    return {
      repositories,
      totalCount: data.total_count,
      hasMore: parseLinkHasNext(headers.get("link")) || page * perPage < data.total_count,
    };
  }

  public async listRepositoryTree(
    installationId: string,
    owner: string,
    repo: string,
    ref: string,
  ): Promise<{ entries: GitHubTreeEntry[]; truncated: boolean }> {
    const authorization = await this.installationAuthHeader(installationId);
    const raw = await this.requestJson({
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
      authorization,
    });
    const data = raw.data as {
      tree?: Array<{ path: string; type: "blob" | "tree" | "commit"; sha: string; size?: number }>;
      truncated?: boolean;
    };

    return {
      entries: (data.tree ?? []).map((e) => ({
        path: e.path,
        type: e.type,
        sha: e.sha,
        size: e.size ?? 0,
      })),
      truncated: Boolean(data.truncated),
    };
  }

  public async getFileContent(
    installationId: string,
    owner: string,
    repo: string,
    filePath: string,
    ref: string,
    maxBytes: number,
  ): Promise<GitHubFileContent> {
    if (!isSafeRepositoryPath(filePath)) {
      throw new GitHubApiError({
        message: `Unsafe repository path rejected: ${filePath}`,
        status: 400,
        code: "GITHUB_UNSAFE_PATH",
        retryable: false,
      });
    }
    const authorization = await this.installationAuthHeader(installationId);
    const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
    const raw = await this.requestJson({
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`,
      authorization,
    });
    const data = raw.data as {
      path: string;
      sha: string;
      size: number;
      encoding?: string;
      content?: string;
      html_url?: string;
    };

    if (data.size > maxBytes) {
      throw new GitHubApiError({
        message: `File ${filePath} exceeds max size limit (${String(data.size)} > ${String(maxBytes)} bytes)`,
        status: 413,
        code: "GITHUB_FILE_TOO_LARGE",
        retryable: false,
      });
    }
    const content =
      data.encoding === "base64" && data.content
        ? Buffer.from(data.content.replace(/\s+/g, ""), "base64")
        : Buffer.from(data.content ?? "", "utf8");
    if (content.length > maxBytes) {
      throw new GitHubApiError({
        message: `Decoded file ${filePath} exceeds max size limit (${String(content.length)} > ${String(maxBytes)} bytes)`,
        status: 413,
        code: "GITHUB_FILE_TOO_LARGE",
        retryable: false,
      });
    }

    return {
      path: data.path,
      sha: data.sha,
      size: content.length,
      content,
      htmlUrl:
        data.html_url ??
        `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/blob/${encodeURIComponent(ref)}/${encodedPath}`,
    };
  }

  private mapPullRequest(pr: {
    id: number;
    number: number;
    title: string;
    body?: string | null;
    state: "open" | "closed";
    merged_at?: string | null;
    draft?: boolean;
    user?: { login?: string } | null;
    base?: { ref?: string };
    head?: { ref?: string; sha?: string };
    merge_commit_sha?: string | null;
    html_url: string;
    created_at: string;
    updated_at: string;
    labels?: Array<{ name?: string }>;
  }): GitHubPullRequest {
    return {
      id: pr.id,
      number: pr.number,
      title: pr.title,
      body: pr.body ?? "",
      state: pr.state,
      mergedAt: pr.merged_at ?? null,
      draft: Boolean(pr.draft),
      authorLogin: pr.user?.login ?? "unknown",
      baseRef: pr.base?.ref ?? "main",
      headRef: pr.head?.ref ?? "",
      headSha: pr.head?.sha ?? "",
      mergeCommitSha: pr.merge_commit_sha ?? null,
      htmlUrl: pr.html_url,
      createdAt: pr.created_at,
      updatedAt: pr.updated_at,
      labels: (pr.labels ?? []).map((l) => l.name ?? "").filter(Boolean),
    };
  }

  public async listPullRequests(
    installationId: string,
    owner: string,
    repo: string,
    opts: { page: number; perPage: number; state?: "all" | "open" | "closed" },
  ): Promise<{ pullRequests: GitHubPullRequest[]; hasMore: boolean }> {
    const authorization = await this.installationAuthHeader(installationId);
    const state = opts.state ?? "all";
    const raw = await this.requestJson({
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=${state}&sort=updated&direction=desc&per_page=${String(opts.perPage)}&page=${String(opts.page)}`,
      authorization,
    });
    const headers = raw.headers;
    const data = raw.data as Array<Parameters<HttpGitHubApiClient["mapPullRequest"]>[0]>;
    return {
      pullRequests: data.map((p) => this.mapPullRequest(p)),
      hasMore: parseLinkHasNext(headers.get("link")),
    };
  }

  public async getPullRequest(
    installationId: string,
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<GitHubPullRequest> {
    const authorization = await this.installationAuthHeader(installationId);
    const raw = await this.requestJson({
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${String(pullNumber)}`,
      authorization,
    });
    const data = raw.data as Parameters<HttpGitHubApiClient["mapPullRequest"]>[0];
    return this.mapPullRequest(data);
  }

  public async getPullRequestFiles(
    installationId: string,
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<string[]> {
    const authorization = await this.installationAuthHeader(installationId);
    const raw = await this.requestJson({
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${String(pullNumber)}/files?per_page=100`,
      authorization,
    });
    const data = raw.data as Array<{ filename: string }>;
    return data.map((f) => f.filename).filter(isSafeRepositoryPath);
  }

  private mapIssue(i: {
    id: number;
    number: number;
    title: string;
    body?: string | null;
    state: "open" | "closed";
    user?: { login?: string } | null;
    html_url: string;
    created_at: string;
    updated_at: string;
    labels?: Array<string | { name?: string }>;
  }): GitHubIssue {
    return {
      id: i.id,
      number: i.number,
      title: i.title,
      body: i.body ?? "",
      state: i.state,
      authorLogin: i.user?.login ?? "unknown",
      htmlUrl: i.html_url,
      createdAt: i.created_at,
      updatedAt: i.updated_at,
      labels: (i.labels ?? [])
        .map((l) => (typeof l === "string" ? l : (l.name ?? "")))
        .filter(Boolean),
    };
  }

  public async listIssues(
    installationId: string,
    owner: string,
    repo: string,
    opts: { page: number; perPage: number; since?: string | null },
  ): Promise<{ issues: GitHubIssue[]; hasMore: boolean }> {
    const authorization = await this.installationAuthHeader(installationId);
    const sinceParam = opts.since ? `&since=${encodeURIComponent(opts.since)}` : "";
    const raw = await this.requestJson({
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=all&sort=updated&direction=desc&per_page=${String(opts.perPage)}&page=${String(opts.page)}${sinceParam}`,
      authorization,
    });
    const headers = raw.headers;
    const data = raw.data as Array<
      Parameters<HttpGitHubApiClient["mapIssue"]>[0] & { pull_request?: unknown }
    >;
    const issues = data.filter((item) => !item.pull_request).map((i) => this.mapIssue(i));
    return { issues, hasMore: parseLinkHasNext(headers.get("link")) };
  }

  public async getIssue(
    installationId: string,
    owner: string,
    repo: string,
    issueNumber: number,
  ): Promise<GitHubIssue> {
    const authorization = await this.installationAuthHeader(installationId);
    const raw = await this.requestJson({
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${String(issueNumber)}`,
      authorization,
    });
    const data = raw.data as Parameters<HttpGitHubApiClient["mapIssue"]>[0];
    return this.mapIssue(data);
  }

  public async listCommits(
    installationId: string,
    owner: string,
    repo: string,
    opts: { sha: string; since?: string | null; page: number; perPage: number },
  ): Promise<{ commits: GitHubCommitSummary[]; hasMore: boolean }> {
    const authorization = await this.installationAuthHeader(installationId);
    const sinceParam = opts.since ? `&since=${encodeURIComponent(opts.since)}` : "";
    const raw = await this.requestJson({
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?sha=${encodeURIComponent(opts.sha)}&per_page=${String(opts.perPage)}&page=${String(opts.page)}${sinceParam}`,
      authorization,
    });
    const headers = raw.headers;
    const data = raw.data as Array<{
      sha: string;
      html_url: string;
      commit: {
        message: string;
        author?: { name?: string; email?: string; date?: string };
      };
    }>;
    return {
      commits: data.map((c) => ({
        sha: c.sha,
        message: c.commit.message,
        authorName: c.commit.author?.name ?? "unknown",
        authorEmail: c.commit.author?.email ?? null,
        committedAt: c.commit.author?.date ?? new Date().toISOString(),
        htmlUrl: c.html_url,
        files: [],
      })),
      hasMore: parseLinkHasNext(headers.get("link")),
    };
  }
}
