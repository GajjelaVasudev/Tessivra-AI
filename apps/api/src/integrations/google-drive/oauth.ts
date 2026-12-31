import crypto from "node:crypto";
import { CodeChallengeMethod, OAuth2Client, type Credentials } from "google-auth-library";
import { z } from "zod";
import { AppError } from "../../middleware/error-handler.js";
import { redactSecretText } from "../credentials.js";
import type { DecryptedCredentialPayload } from "../types.js";

export const GOOGLE_DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const GOOGLE_DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
export const GOOGLE_IDENTITY_SCOPES = ["openid", "email", "profile"] as const;

export type GoogleDriveScopeProfile = "drive.file" | "drive.readonly";

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  stateSecret: string;
  allowedRedirectOrigins: string[];
}

export interface GoogleOAuthTokenResult {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | null;
  grantedScopes: string[];
  tokenType: string;
  accountEmail: string | null;
  accountSubject: string | null;
  accountName: string | null;
}

export class GoogleOAuthRevokedError extends AppError {
  constructor(message = "Google account access was revoked or refresh token is no longer valid") {
    super(401, "GOOGLE_OAUTH_REVOKED", message);
  }
}

const GoogleUserInfoSchema = z.object({
  sub: z.string().min(1).optional(),
  email: z.email().optional(),
  email_verified: z.boolean().optional(),
  name: z.string().optional(),
});

const TOKEN_REFRESH_LEEWAY_MS = 120 * 1000;

export function buildRequestedScopes(scopeProfile: GoogleDriveScopeProfile): string[] {
  const driveScope =
    scopeProfile === "drive.readonly" ? GOOGLE_DRIVE_READONLY_SCOPE : GOOGLE_DRIVE_FILE_SCOPE;
  return [driveScope, ...GOOGLE_IDENTITY_SCOPES];
}

export function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf-8").digest("hex");
}

function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(48).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}

export interface GoogleOAuthClientAdapter {
  generateAuthUrl(opts: {
    access_type: "offline";
    scope: string[];
    state: string;
    include_granted_scopes: boolean;
    prompt: "consent";
    redirect_uri: string;
    code_challenge: string;
    code_challenge_method: CodeChallengeMethod;
  }): string;
  getToken(params: { code: string; codeVerifier: string; redirect_uri: string }): Promise<{
    tokens: Credentials;
  }>;
  setCredentials(tokens: Credentials): void;
  refreshAccessToken(): Promise<{ credentials: Credentials }>;
  revokeToken(token: string): Promise<unknown>;
  verifyIdToken?(opts: { idToken: string; audience: string }): Promise<{
    getPayload(): { sub?: string; email?: string; name?: string } | undefined;
  }>;
}

export interface GoogleOAuthServiceOptions {
  config: GoogleOAuthConfig;
  createOAuthClient?: (redirectUri: string) => GoogleOAuthClientAdapter;
  fetchUserInfo?: (accessToken: string) => Promise<{
    sub?: string | undefined;
    email?: string | undefined;
    name?: string | undefined;
  } | null>;
}

async function defaultFetchGoogleUserInfo(accessToken: string): Promise<{
  sub?: string | undefined;
  email?: string | undefined;
  name?: string | undefined;
} | null> {
  const res = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!res.ok) {
    return null;
  }
  const json: unknown = await res.json();
  const parsed = GoogleUserInfoSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

function parseScopesList(rawScope: string | undefined, fallback: string[]): string[] {
  if (!rawScope?.trim()) {
    return fallback;
  }
  return rawScope
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function isRevokedOAuthError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  const msg = "message" in err && typeof err.message === "string" ? err.message.toLowerCase() : "";
  if (
    msg.includes("invalid_grant") ||
    msg.includes("token has been expired or revoked") ||
    msg.includes("invalid_token")
  ) {
    return true;
  }
  const responseData =
    "response" in err && err.response && typeof err.response === "object" && "data" in err.response
      ? err.response.data
      : undefined;
  if (responseData && typeof responseData === "object" && "error" in responseData) {
    return responseData.error === "invalid_grant";
  }
  return false;
}

export class GoogleOAuthService {
  private readonly config: GoogleOAuthConfig;
  private readonly createOAuthClient: (redirectUri: string) => GoogleOAuthClientAdapter;
  private readonly fetchUserInfo: NonNullable<GoogleOAuthServiceOptions["fetchUserInfo"]>;

  constructor(options: GoogleOAuthServiceOptions) {
    this.config = options.config;
    this.createOAuthClient =
      options.createOAuthClient ??
      ((redirectUri: string) =>
        new OAuth2Client(this.config.clientId, this.config.clientSecret, redirectUri));
    this.fetchUserInfo = options.fetchUserInfo ?? defaultFetchGoogleUserInfo;
  }

  isConfigured(): boolean {
    return Boolean(
      this.config.clientId.trim() &&
      this.config.clientSecret.trim() &&
      this.config.redirectUri.trim(),
    );
  }

  assertConfigured(): void {
    if (!this.isConfigured()) {
      throw new AppError(
        503,
        "GOOGLE_OAUTH_NOT_CONFIGURED",
        "Google Drive OAuth is not configured on this server. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_OAUTH_REDIRECT_URI.",
      );
    }
  }

  validateRedirectUri(rawRedirectUri?: string): string {
    const candidate = (rawRedirectUri?.trim() || this.config.redirectUri).trim();
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new AppError(400, "INVALID_REDIRECT_URI", "Google OAuth redirect URI is invalid");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new AppError(400, "INVALID_REDIRECT_URI", "Redirect URI must use HTTP or HTTPS");
    }
    if (!parsed.pathname.includes("/oauth/callback")) {
      throw new AppError(
        400,
        "INVALID_REDIRECT_URI",
        "Redirect URI path must target /oauth/callback",
      );
    }
    const configuredOrigin = new URL(this.config.redirectUri).origin;
    const allowed = new Set<string>([configuredOrigin, ...this.config.allowedRedirectOrigins]);
    if (!allowed.has(parsed.origin)) {
      throw new AppError(
        400,
        "REDIRECT_URI_NOT_ALLOWED",
        "Redirect URI origin does not match allowed server origins",
      );
    }
    return parsed.toString();
  }

  signStateToken(stateId: string): { state: string; stateHash: string } {
    const nonce = crypto.randomBytes(16).toString("base64url");
    const payload = `${stateId}.${nonce}`;
    const sig = crypto
      .createHmac("sha256", this.config.stateSecret)
      .update(payload)
      .digest("base64url");
    const state = `${payload}.${sig}`;
    return { state, stateHash: sha256Hex(state) };
  }

  verifyStateToken(rawState: string): { stateId: string; stateHash: string } {
    const trimmed = rawState.trim();
    const parts = trimmed.split(".");
    if (parts.length !== 3) {
      throw new AppError(400, "INVALID_OAUTH_STATE", "Malformed Google OAuth state parameter");
    }
    const [stateId, nonce, providedSig] = parts;
    if (!stateId || !nonce || !providedSig) {
      throw new AppError(400, "INVALID_OAUTH_STATE", "Incomplete Google OAuth state parameter");
    }
    const expectedSig = crypto
      .createHmac("sha256", this.config.stateSecret)
      .update(`${stateId}.${nonce}`)
      .digest("base64url");

    const providedBuf = Buffer.from(providedSig, "utf-8");
    const expectedBuf = Buffer.from(expectedSig, "utf-8");
    if (
      providedBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      throw new AppError(403, "INVALID_OAUTH_STATE", "Google OAuth state signature mismatch");
    }
    return { stateId, stateHash: sha256Hex(trimmed) };
  }

  createAuthorizationRequest(input: {
    stateId: string;
    scopeProfile: GoogleDriveScopeProfile;
    redirectUri?: string;
  }): {
    authorizationUrl: string;
    state: string;
    stateHash: string;
    codeVerifier: string;
    requestedScopes: string[];
    redirectUri: string;
  } {
    this.assertConfigured();
    const redirectUri = this.validateRedirectUri(input.redirectUri);
    const requestedScopes = buildRequestedScopes(input.scopeProfile);
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const { state, stateHash } = this.signStateToken(input.stateId);

    const oauthClient = this.createOAuthClient(redirectUri);
    const authorizationUrl = oauthClient.generateAuthUrl({
      access_type: "offline",
      scope: requestedScopes,
      state,
      include_granted_scopes: true,
      prompt: "consent",
      redirect_uri: redirectUri,
      code_challenge: codeChallenge,
      code_challenge_method: CodeChallengeMethod.S256,
    });

    return {
      authorizationUrl,
      state,
      stateHash,
      codeVerifier,
      requestedScopes,
      redirectUri,
    };
  }

  async exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    fallbackScopes: string[];
  }): Promise<GoogleOAuthTokenResult> {
    this.assertConfigured();
    const redirectUri = this.validateRedirectUri(input.redirectUri);
    const oauthClient = this.createOAuthClient(redirectUri);

    let tokens: Credentials;
    try {
      const response = await oauthClient.getToken({
        code: input.code,
        codeVerifier: input.codeVerifier,
        redirect_uri: redirectUri,
      });
      tokens = response.tokens;
    } catch (err: unknown) {
      if (isRevokedOAuthError(err)) {
        throw new GoogleOAuthRevokedError("Authorization code expired or revoked");
      }
      const safeMsg = redactSecretText(
        err instanceof Error ? err.message : "OAuth token exchange failed",
      );
      throw new AppError(502, "GOOGLE_OAUTH_EXCHANGE_FAILED", safeMsg);
    }

    const accessToken = tokens.access_token?.trim();
    if (!accessToken) {
      throw new AppError(
        502,
        "GOOGLE_OAUTH_EXCHANGE_FAILED",
        "Google OAuth response omitted access token",
      );
    }

    let accountEmail: string | null = null;
    let accountSubject: string | null = null;
    let accountName: string | null = null;

    if (tokens.id_token && oauthClient.verifyIdToken) {
      try {
        const ticket = await oauthClient.verifyIdToken({
          idToken: tokens.id_token,
          audience: this.config.clientId,
        });
        const payload = ticket.getPayload();
        accountSubject = payload?.sub ?? null;
        accountEmail = payload?.email ?? null;
        accountName = payload?.name ?? null;
      } catch {
        // Fallback cleanly to OIDC userinfo endpoint below
      }
    }

    if (!accountEmail && !accountSubject) {
      try {
        const userInfo = await this.fetchUserInfo(accessToken);
        accountSubject = userInfo?.sub ?? null;
        accountEmail = userInfo?.email ?? null;
        accountName = userInfo?.name ?? null;
      } catch {
        // Identity enrichment is best-effort if userinfo fails
      }
    }

    return {
      accessToken,
      refreshToken: tokens.refresh_token?.trim() || null,
      expiresAt: tokens.expiry_date ? new Date(tokens.expiry_date).toISOString() : null,
      grantedScopes: parseScopesList(tokens.scope ?? undefined, input.fallbackScopes),
      tokenType: tokens.token_type ?? "Bearer",
      accountEmail,
      accountSubject,
      accountName,
    };
  }

  async ensureValidCredentials(
    credentials: DecryptedCredentialPayload,
    options?: { forceRefresh?: boolean },
  ): Promise<{ credentials: DecryptedCredentialPayload; refreshed: boolean }> {
    const expiresAtMs = credentials.expiresAt ? Date.parse(credentials.expiresAt) : Number.NaN;
    const isNearExpiry =
      !Number.isFinite(expiresAtMs) || expiresAtMs - Date.now() <= TOKEN_REFRESH_LEEWAY_MS;

    if (!options?.forceRefresh && credentials.accessToken && !isNearExpiry) {
      return { credentials, refreshed: false };
    }

    if (!credentials.refreshToken) {
      if (credentials.accessToken && !options?.forceRefresh) {
        return { credentials, refreshed: false };
      }
      throw new GoogleOAuthRevokedError(
        "Google OAuth access token expired and no refresh token is stored; reconnect Google Drive",
      );
    }

    this.assertConfigured();
    const oauthClient = this.createOAuthClient(this.config.redirectUri);
    oauthClient.setCredentials({
      refresh_token: credentials.refreshToken,
      ...(credentials.accessToken ? { access_token: credentials.accessToken } : {}),
    });

    try {
      const refreshed = await oauthClient.refreshAccessToken();
      const nextAccess = refreshed.credentials.access_token?.trim();
      if (!nextAccess) {
        throw new AppError(
          502,
          "GOOGLE_TOKEN_REFRESH_FAILED",
          "Google token refresh returned no access token",
        );
      }

      const nextPayload: DecryptedCredentialPayload = {
        ...credentials,
        accessToken: nextAccess,
        refreshToken: refreshed.credentials.refresh_token?.trim() || credentials.refreshToken,
        tokenType: refreshed.credentials.token_type ?? credentials.tokenType ?? "Bearer",
        ...(refreshed.credentials.expiry_date
          ? { expiresAt: new Date(refreshed.credentials.expiry_date).toISOString() }
          : {}),
        ...(refreshed.credentials.scope
          ? {
              scopes: parseScopesList(refreshed.credentials.scope, credentials.scopes ?? []),
            }
          : {}),
      };
      return { credentials: nextPayload, refreshed: true };
    } catch (err: unknown) {
      if (isRevokedOAuthError(err)) {
        throw new GoogleOAuthRevokedError();
      }
      if (err instanceof AppError) {
        throw err;
      }
      const safeMsg = redactSecretText(
        err instanceof Error ? err.message : "Failed to refresh Google OAuth token",
      );
      throw new AppError(502, "GOOGLE_TOKEN_REFRESH_FAILED", safeMsg);
    }
  }

  async revokeCredentialsBestEffort(
    credentials: DecryptedCredentialPayload | undefined,
  ): Promise<void> {
    const token = credentials?.refreshToken ?? credentials?.accessToken;
    if (!token || !this.isConfigured()) {
      return;
    }
    try {
      const oauthClient = this.createOAuthClient(this.config.redirectUri);
      await oauthClient.revokeToken(token);
    } catch {
      // Best-effort remote revocation; local vault wipe still succeeds
    }
  }
}
