import { GitHubApiError, type GitHubAppAuthService } from "../integrations/github/app-auth.js";

export interface GitHubRepositoryInfo {
  owner: string;
  name: string;
  defaultBranch: string;
  private: boolean;
}

export interface GitHubRemoteFile {
  path: string;
  sha: string;
  content: string;
  size: number;
}

export interface GitHubPullRequestInfo {
  number: number;
  url: string;
  headRef: string;
  baseRef: string;
  draft: boolean;
  state: string;
}

export interface GitHubCommitResult {
  commitSha: string;
  contentSha: string;
  htmlUrl: string | null;
}

export interface GitHubExecutionClient {
  getRepository(input: {
    installationId: string;
    owner: string;
    repo: string;
  }): Promise<GitHubRepositoryInfo>;
  getBranchHeadSha(input: {
    installationId: string;
    owner: string;
    repo: string;
    branch: string;
  }): Promise<string>;
  getFileContent(input: {
    installationId: string;
    owner: string;
    repo: string;
    path: string;
    ref: string;
  }): Promise<GitHubRemoteFile>;
  branchExists(input: {
    installationId: string;
    owner: string;
    repo: string;
    branch: string;
  }): Promise<string | null>;
  createBranch(input: {
    installationId: string;
    owner: string;
    repo: string;
    branch: string;
    fromSha: string;
  }): Promise<{ ref: string; sha: string }>;
  commitFileOnBranch(input: {
    installationId: string;
    owner: string;
    repo: string;
    branch: string;
    path: string;
    content: string;
    message: string;
    existingFileSha: string;
  }): Promise<GitHubCommitResult>;
  findPullRequestByHead(input: {
    installationId: string;
    owner: string;
    repo: string;
    headBranch: string;
    baseBranch: string;
  }): Promise<GitHubPullRequestInfo | null>;
  createDraftPullRequest(input: {
    installationId: string;
    owner: string;
    repo: string;
    title: string;
    body: string;
    headBranch: string;
    baseBranch: string;
  }): Promise<GitHubPullRequestInfo>;
  getPullRequest(input: {
    installationId: string;
    owner: string;
    repo: string;
    pullNumber: number;
  }): Promise<GitHubPullRequestInfo>;
}

export interface HttpGitHubExecutionClientConfig {
  auth: Pick<GitHubAppAuthService, "getInstallationAccessToken">;
  apiBaseUrl?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

function encodePathSegments(filePath: string): string {
  return filePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function parseRateLimitReset(response: Response): Date | null {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter && /^\d+$/.test(retryAfter.trim())) {
    return new Date(Date.now() + Number(retryAfter.trim()) * 1000);
  }
  const resetHeader = response.headers.get("x-ratelimit-reset");
  if (resetHeader && /^\d+$/.test(resetHeader.trim())) {
    return new Date(Number(resetHeader.trim()) * 1000);
  }
  return null;
}

function isTimeoutOrNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  return (
    err.name === "TimeoutError" ||
    err.name === "AbortError" ||
    err.name === "TypeError" ||
    /timeout|network|fetch failed|econnreset|socket hang up/i.test(err.message)
  );
}

/**
 * Narrowly scoped GitHub REST execution client using short-lived installation access tokens
 * minted via GitHubAppAuthService. Never logs or stores tokens.
 */
export class HttpGitHubExecutionClient implements GitHubExecutionClient {
  private readonly auth: Pick<GitHubAppAuthService, "getInstallationAccessToken">;
  private readonly apiBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(config: HttpGitHubExecutionClientConfig) {
    this.auth = config.auth;
    this.apiBaseUrl = (config.apiBaseUrl ?? "https://api.github.com").replace(/\/+$/g, "");
    this.fetchFn = config.fetchFn ?? fetch;
    this.timeoutMs = config.timeoutMs ?? 20_000;
  }

  private async requestJson<T>(input: {
    installationId: string;
    method: "GET" | "POST" | "PUT";
    path: string;
    body?: Record<string, unknown>;
    isWrite?: boolean;
  }): Promise<T> {
    const { token } = await this.auth.getInstallationAccessToken(input.installationId);
    const url = `${this.apiBaseUrl}${input.path}`;
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: input.method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "Tessivra-AI-Execution/0.1",
          ...(input.body ? { "Content-Type": "application/json" } : {}),
        },
        ...(input.body ? { body: JSON.stringify(input.body) } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err: unknown) {
      if (input.isWrite && isTimeoutOrNetworkError(err)) {
        throw new GitHubApiError({
          message:
            "GitHub write request timed out or lost connection; remote outcome is uncertain and requires reconciliation.",
          status: 504,
          code: "GITHUB_OUTCOME_UNCERTAIN",
          retryable: false,
        });
      }
      throw new GitHubApiError({
        message: err instanceof Error ? err.message : "GitHub API request failed",
        status: 502,
        code: "GITHUB_NETWORK_ERROR",
        retryable: !input.isWrite,
      });
    }

    if (!response.ok) {
      const rateLimitResetAt = parseRateLimitReset(response);
      const isRateLimited =
        response.status === 429 ||
        (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0");
      const code = isRateLimited
        ? "GITHUB_RATE_LIMITED"
        : response.status === 401
          ? "GITHUB_UNAUTHORIZED"
          : response.status === 403
            ? "GITHUB_FORBIDDEN"
            : response.status === 404
              ? "GITHUB_NOT_FOUND"
              : response.status === 409 || response.status === 422
                ? "GITHUB_CONFLICT"
                : "GITHUB_API_ERROR";

      throw new GitHubApiError({
        message: `GitHub API ${input.method} ${input.path} failed (HTTP ${String(response.status)})`,
        status: response.status,
        code,
        retryable: isRateLimited || (!input.isWrite && response.status >= 500),
        rateLimitResetAt,
      });
    }

    return (await response.json()) as T;
  }

  async getRepository(input: {
    installationId: string;
    owner: string;
    repo: string;
  }): Promise<GitHubRepositoryInfo> {
    const data = await this.requestJson<{
      name: string;
      owner: { login: string };
      default_branch: string;
      private: boolean;
    }>({
      installationId: input.installationId,
      method: "GET",
      path: `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}`,
    });
    return {
      owner: data.owner.login,
      name: data.name,
      defaultBranch: data.default_branch,
      private: data.private,
    };
  }

  async getBranchHeadSha(input: {
    installationId: string;
    owner: string;
    repo: string;
    branch: string;
  }): Promise<string> {
    const data = await this.requestJson<{ object?: { sha?: string } }>({
      installationId: input.installationId,
      method: "GET",
      path: `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/git/ref/heads/${encodePathSegments(input.branch)}`,
    });
    if (!data.object?.sha) {
      throw new GitHubApiError({
        message: `GitHub branch ${input.branch} returned no head SHA`,
        status: 502,
        code: "GITHUB_INVALID_RESPONSE",
        retryable: false,
      });
    }
    return data.object.sha;
  }

  async branchExists(input: {
    installationId: string;
    owner: string;
    repo: string;
    branch: string;
  }): Promise<string | null> {
    try {
      return await this.getBranchHeadSha(input);
    } catch (err: unknown) {
      if (err instanceof GitHubApiError && err.status === 404) {
        return null;
      }
      throw err;
    }
  }

  async getFileContent(input: {
    installationId: string;
    owner: string;
    repo: string;
    path: string;
    ref: string;
  }): Promise<GitHubRemoteFile> {
    const data = await this.requestJson<{
      path: string;
      sha: string;
      size: number;
      type: string;
      encoding?: string;
      content?: string;
    }>({
      installationId: input.installationId,
      method: "GET",
      path: `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/contents/${encodePathSegments(input.path)}?ref=${encodeURIComponent(input.ref)}`,
    });
    if (data.type !== "file" || data.encoding !== "base64" || typeof data.content !== "string") {
      throw new GitHubApiError({
        message: `GitHub path ${input.path} is not a readable base64-encoded text file`,
        status: 422,
        code: "GITHUB_UNSUPPORTED_FILE",
        retryable: false,
      });
    }
    const decoded = Buffer.from(data.content.replace(/\s+/g, ""), "base64").toString("utf8");
    return {
      path: data.path,
      sha: data.sha,
      content: decoded,
      size: data.size,
    };
  }

  async createBranch(input: {
    installationId: string;
    owner: string;
    repo: string;
    branch: string;
    fromSha: string;
  }): Promise<{ ref: string; sha: string }> {
    const data = await this.requestJson<{ ref: string; object: { sha: string } }>({
      installationId: input.installationId,
      method: "POST",
      path: `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/git/refs`,
      body: {
        ref: `refs/heads/${input.branch}`,
        sha: input.fromSha,
      },
      isWrite: true,
    });
    return {
      ref: data.ref,
      sha: data.object.sha,
    };
  }

  async commitFileOnBranch(input: {
    installationId: string;
    owner: string;
    repo: string;
    branch: string;
    path: string;
    content: string;
    message: string;
    existingFileSha: string;
  }): Promise<GitHubCommitResult> {
    const data = await this.requestJson<{
      content?: { sha: string; html_url?: string };
      commit?: { sha: string; html_url?: string };
    }>({
      installationId: input.installationId,
      method: "PUT",
      path: `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/contents/${encodePathSegments(input.path)}`,
      body: {
        message: input.message,
        content: Buffer.from(input.content, "utf8").toString("base64"),
        sha: input.existingFileSha,
        branch: input.branch,
      },
      isWrite: true,
    });
    if (!data.commit?.sha || !data.content?.sha) {
      throw new GitHubApiError({
        message: "GitHub commit response was incomplete",
        status: 502,
        code: "GITHUB_OUTCOME_UNCERTAIN",
        retryable: false,
      });
    }
    return {
      commitSha: data.commit.sha,
      contentSha: data.content.sha,
      htmlUrl: data.commit.html_url ?? null,
    };
  }

  async findPullRequestByHead(input: {
    installationId: string;
    owner: string;
    repo: string;
    headBranch: string;
    baseBranch: string;
  }): Promise<GitHubPullRequestInfo | null> {
    const head = `${input.owner}:${input.headBranch}`;
    const data = await this.requestJson<
      Array<{
        number: number;
        html_url: string;
        draft?: boolean;
        state: string;
        head: { ref: string };
        base: { ref: string };
      }>
    >({
      installationId: input.installationId,
      method: "GET",
      path: `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls?state=all&head=${encodeURIComponent(head)}&base=${encodeURIComponent(input.baseBranch)}`,
    });
    const pr = data[0];
    if (!pr) {
      return null;
    }
    return {
      number: pr.number,
      url: pr.html_url,
      headRef: pr.head.ref,
      baseRef: pr.base.ref,
      draft: Boolean(pr.draft),
      state: pr.state,
    };
  }

  async createDraftPullRequest(input: {
    installationId: string;
    owner: string;
    repo: string;
    title: string;
    body: string;
    headBranch: string;
    baseBranch: string;
  }): Promise<GitHubPullRequestInfo> {
    const data = await this.requestJson<{
      number: number;
      html_url: string;
      draft?: boolean;
      state: string;
      head: { ref: string };
      base: { ref: string };
    }>({
      installationId: input.installationId,
      method: "POST",
      path: `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls`,
      body: {
        title: input.title,
        body: input.body,
        head: input.headBranch,
        base: input.baseBranch,
        draft: true,
      },
      isWrite: true,
    });
    return {
      number: data.number,
      url: data.html_url,
      headRef: data.head.ref,
      baseRef: data.base.ref,
      draft: Boolean(data.draft),
      state: data.state,
    };
  }

  async getPullRequest(input: {
    installationId: string;
    owner: string;
    repo: string;
    pullNumber: number;
  }): Promise<GitHubPullRequestInfo> {
    const data = await this.requestJson<{
      number: number;
      html_url: string;
      draft?: boolean;
      state: string;
      head: { ref: string };
      base: { ref: string };
    }>({
      installationId: input.installationId,
      method: "GET",
      path: `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls/${String(input.pullNumber)}`,
    });
    return {
      number: data.number,
      url: data.html_url,
      headRef: data.head.ref,
      baseRef: data.base.ref,
      draft: Boolean(data.draft),
      state: data.state,
    };
  }
}
