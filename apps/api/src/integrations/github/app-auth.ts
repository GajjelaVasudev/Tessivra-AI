import crypto from "node:crypto";
import { z } from "zod";

export class GitHubApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly rateLimitResetAt: Date | null;

  constructor(options: {
    message: string;
    status: number;
    code: string;
    retryable: boolean;
    rateLimitResetAt?: Date | null;
  }) {
    super(options.message);
    this.name = "GitHubApiError";
    this.status = options.status;
    this.code = options.code;
    this.retryable = options.retryable;
    this.rateLimitResetAt = options.rateLimitResetAt ?? null;
  }
}

export interface GitHubInstallStatePayload {
  organizationId: string;
  userId: string;
  nonce: string;
  exp: number;
}

const GitHubInstallStateSchema = z.object({
  organizationId: z.string().min(1),
  userId: z.string().min(1),
  nonce: z.string().min(16),
  exp: z.number().int().positive(),
});

export interface GitHubInstallationToken {
  token: string;
  expiresAt: Date;
  permissions: Record<string, string>;
}

interface CachedToken extends GitHubInstallationToken {
  cachedAtMs: number;
}

export interface GitHubAppAuthConfig {
  appId: string;
  appSlug: string;
  privateKeyPem: string;
  callbackUrl: string;
  stateSecret: string;
  apiBaseUrl?: string;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
}

const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;
const STATE_TTL_MS = 10 * 60 * 1000;

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=+$/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64UrlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + "=".repeat(padLen), "base64");
}

export function normalizePrivateKeyPem(raw: string): string {
  return raw.replace(/\\n/g, "\n").trim();
}

export function verifyGitHubWebhookSignature(input: {
  rawBody: Buffer;
  signatureHeader: string | undefined;
  webhookSecret: string;
}): boolean {
  if (!input.webhookSecret || !input.signatureHeader) {
    return false;
  }
  const trimmed = input.signatureHeader.trim();
  if (!trimmed.startsWith("sha256=")) {
    return false;
  }
  const providedHex = trimmed.slice("sha256=".length);
  if (!/^[0-9a-f]{64}$/i.test(providedHex)) {
    return false;
  }
  const expectedHex = crypto
    .createHmac("sha256", input.webhookSecret)
    .update(input.rawBody)
    .digest("hex");
  const providedBuf = Buffer.from(providedHex.toLowerCase(), "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * GitHub App authentication service using RS256 App JWTs and short-lived installation access
 * tokens cached strictly in memory (never persisted to PostgreSQL).
 */
export class GitHubAppAuthService {
  private readonly appId: string;
  private readonly appSlug: string;
  private readonly privateKeyPem: string;
  private readonly callbackUrl: string;
  private readonly stateSecret: string;
  private readonly apiBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly nowFn: () => number;
  private readonly tokenCache = new Map<string, CachedToken>();

  constructor(config: GitHubAppAuthConfig) {
    this.appId = config.appId.trim();
    this.appSlug = config.appSlug.trim();
    this.privateKeyPem = normalizePrivateKeyPem(config.privateKeyPem);
    this.callbackUrl = config.callbackUrl.trim();
    this.stateSecret = config.stateSecret;
    this.apiBaseUrl = (config.apiBaseUrl ?? "https://api.github.com").replace(/\/+$/g, "");
    this.fetchFn = config.fetchFn ?? fetch;
    this.nowFn = config.nowFn ?? (() => Date.now());
  }

  public isConfigured(): boolean {
    return this.appId.length > 0 && this.appSlug.length > 0 && this.privateKeyPem.length > 0;
  }

  public getCallbackUrl(): string {
    return this.callbackUrl;
  }

  public getAppId(): string {
    return this.appId;
  }

  public getAppSlug(): string {
    return this.appSlug;
  }

  public createSignedInstallState(input: { organizationId: string; userId: string }): string {
    const payload: GitHubInstallStatePayload = {
      organizationId: input.organizationId,
      userId: input.userId,
      nonce: crypto.randomBytes(16).toString("hex"),
      exp: Math.floor((this.nowFn() + STATE_TTL_MS) / 1000),
    };
    const encoded = base64UrlEncode(JSON.stringify(payload));
    const sig = base64UrlEncode(
      crypto.createHmac("sha256", this.stateSecret).update(encoded).digest(),
    );
    return `${encoded}.${sig}`;
  }

  public verifySignedInstallState(state: string): GitHubInstallStatePayload {
    const parts = state.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new GitHubApiError({
        message: "Invalid GitHub installation state format",
        status: 400,
        code: "GITHUB_INVALID_STATE",
        retryable: false,
      });
    }
    const [encoded, sig] = parts;
    const expectedSig = base64UrlEncode(
      crypto.createHmac("sha256", this.stateSecret).update(encoded).digest(),
    );
    const sigBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      throw new GitHubApiError({
        message: "GitHub installation state signature verification failed",
        status: 403,
        code: "GITHUB_STATE_TAMPERED",
        retryable: false,
      });
    }

    let rawPayload: unknown;
    try {
      rawPayload = JSON.parse(base64UrlDecode(encoded).toString("utf8"));
    } catch {
      throw new GitHubApiError({
        message: "GitHub installation state payload could not be parsed",
        status: 400,
        code: "GITHUB_INVALID_STATE",
        retryable: false,
      });
    }

    const parsed = GitHubInstallStateSchema.safeParse(rawPayload);
    if (!parsed.success) {
      throw new GitHubApiError({
        message: "GitHub installation state payload failed validation",
        status: 400,
        code: "GITHUB_INVALID_STATE",
        retryable: false,
      });
    }

    const nowSec = Math.floor(this.nowFn() / 1000);
    if (parsed.data.exp < nowSec) {
      throw new GitHubApiError({
        message: "GitHub installation state has expired",
        status: 403,
        code: "GITHUB_STATE_EXPIRED",
        retryable: false,
      });
    }
    return parsed.data;
  }

  public buildInstallationUrl(input: { organizationId: string; userId: string }): {
    installUrl: string;
    state: string;
  } {
    if (!this.isConfigured()) {
      throw new GitHubApiError({
        message: "GitHub App is not configured on this server",
        status: 503,
        code: "GITHUB_NOT_CONFIGURED",
        retryable: false,
      });
    }
    const state = this.createSignedInstallState(input);
    const url = new URL(
      `https://github.com/apps/${encodeURIComponent(this.appSlug)}/installations/new`,
    );
    url.searchParams.set("state", state);
    return { installUrl: url.toString(), state };
  }

  public createAppJwt(): string {
    if (!this.appId || !this.privateKeyPem) {
      throw new GitHubApiError({
        message: "GitHub App credentials are missing",
        status: 503,
        code: "GITHUB_NOT_CONFIGURED",
        retryable: false,
      });
    }
    const nowSec = Math.floor(this.nowFn() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const payload = base64UrlEncode(
      JSON.stringify({
        iat: nowSec - 60,
        exp: nowSec + 9 * 60,
        iss: this.appId,
      }),
    );
    const signingInput = `${header}.${payload}`;
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(signingInput);
    signer.end();
    const signature = base64UrlEncode(signer.sign(this.privateKeyPem));
    return `${signingInput}.${signature}`;
  }

  public invalidateInstallationToken(installationId: string): void {
    this.tokenCache.delete(installationId);
  }

  public async getInstallationAccessToken(
    installationId: string,
  ): Promise<GitHubInstallationToken> {
    if (!/^\d+$/.test(installationId)) {
      throw new GitHubApiError({
        message: "Invalid GitHub installation ID",
        status: 400,
        code: "GITHUB_INVALID_INSTALLATION_ID",
        retryable: false,
      });
    }
    const cached = this.tokenCache.get(installationId);
    const nowMs = this.nowFn();
    if (cached && cached.expiresAt.getTime() - nowMs > TOKEN_REFRESH_BUFFER_MS) {
      return {
        token: cached.token,
        expiresAt: cached.expiresAt,
        permissions: cached.permissions,
      };
    }

    const appJwt = this.createAppJwt();
    const response = await this.fetchFn(
      `${this.apiBaseUrl}/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
      {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${appJwt}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "Tessivra-AI-Connector/0.1",
        },
        signal: AbortSignal.timeout(15_000),
      },
    );

    if (!response.ok) {
      const resetHeader = response.headers.get("x-ratelimit-reset");
      const resetAt =
        resetHeader && /^\d+$/.test(resetHeader) ? new Date(Number(resetHeader) * 1000) : null;
      const isRevoked =
        response.status === 404 || response.status === 403 || response.status === 401;
      const isRetryable = response.status === 429 || response.status >= 500;
      throw new GitHubApiError({
        message: isRevoked
          ? `GitHub installation ${installationId} is inaccessible or revoked (HTTP ${String(response.status)})`
          : `Failed to exchange GitHub installation token (HTTP ${String(response.status)})`,
        status: response.status,
        code:
          response.status === 404
            ? "GITHUB_INSTALLATION_NOT_FOUND"
            : response.status === 401 || response.status === 403
              ? "GITHUB_INSTALLATION_REVOKED"
              : response.status === 429
                ? "GITHUB_RATE_LIMITED"
                : "GITHUB_TOKEN_EXCHANGE_FAILED",
        retryable: isRetryable,
        rateLimitResetAt: resetAt,
      });
    }

    const body = (await response.json()) as {
      token?: string;
      expires_at?: string;
      permissions?: Record<string, string>;
    };
    if (!body.token || !body.expires_at) {
      throw new GitHubApiError({
        message: "GitHub installation token response was incomplete",
        status: 502,
        code: "GITHUB_TOKEN_RESPONSE_INVALID",
        retryable: false,
      });
    }

    const expiresAt = new Date(body.expires_at);
    const tokenObj: CachedToken = {
      token: body.token,
      expiresAt,
      permissions: body.permissions ?? {},
      cachedAtMs: nowMs,
    };
    this.tokenCache.set(installationId, tokenObj);
    return {
      token: tokenObj.token,
      expiresAt: tokenObj.expiresAt,
      permissions: tokenObj.permissions,
    };
  }
}
