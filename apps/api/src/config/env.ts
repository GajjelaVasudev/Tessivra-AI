import path from "node:path";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import { parseCustomModelPricing, type ModelPricingRate } from "../ai/gemini-pricing.js";

export const DEFAULT_MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MiB strict cap
const WORKSPACE_ROOT = path.resolve(import.meta.dirname, "../../../..");

export const GEMINI_MODES = ["mock", "disabled", "live"] as const;
export type GeminiMode = (typeof GEMINI_MODES)[number];

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    CORS_ORIGIN: z.url("CORS_ORIGIN must be a valid URL").default("http://localhost:5173"),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
    DATABASE_URL: z
      .string()
      .min(1, "DATABASE_URL is required")
      .refine(
        (val) => val.startsWith("postgres://") || val.startsWith("postgresql://"),
        "DATABASE_URL must use postgres:// or postgresql:// scheme",
      ),
    DATABASE_APP_URL: z
      .string()
      .trim()
      .optional()
      .default("")
      .refine(
        (val) => !val || val.startsWith("postgres://") || val.startsWith("postgresql://"),
        "DATABASE_APP_URL must use postgres:// or postgresql:// scheme",
      ),
    BETTER_AUTH_SECRET: z
      .string()
      .trim()
      .min(32, "BETTER_AUTH_SECRET must be at least 32 characters")
      .default("tessivra_local_dev_better_auth_secret_change_me_32c"),
    BETTER_AUTH_URL: z.url("BETTER_AUTH_URL must be a valid URL").default("http://localhost:4000"),
    INTEGRATION_ENCRYPTION_KEY: z
      .string()
      .trim()
      .optional()
      .default("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"),
    INTEGRATION_ACTIVE_KEY_ID: z.string().trim().min(1).max(32).default("v1"),
    INTEGRATION_ENCRYPTION_KEYS_JSON: z.string().trim().optional().default(""),
    GOOGLE_CLIENT_ID: z.string().trim().optional().default(""),
    GOOGLE_CLIENT_SECRET: z.string().trim().optional().default(""),
    GOOGLE_OAUTH_REDIRECT_URI: z
      .string()
      .trim()
      .optional()
      .default("http://localhost:4000/api/integrations/google-drive/oauth/callback")
      .refine((val) => {
        if (!val) return true;
        try {
          const u = new URL(val);
          return u.protocol === "http:" || u.protocol === "https:";
        } catch {
          return false;
        }
      }, "GOOGLE_OAUTH_REDIRECT_URI must be a valid HTTP or HTTPS URL"),
    GOOGLE_OAUTH_STATE_SECRET: z
      .string()
      .trim()
      .optional()
      .default("")
      .refine(
        (val) => !val || val.length >= 32,
        "GOOGLE_OAUTH_STATE_SECRET must be at least 32 characters when provided",
      ),
    GOOGLE_WEBHOOK_BASE_URL: z
      .string()
      .trim()
      .optional()
      .default("")
      .refine((val) => {
        if (!val) return true;
        try {
          const u = new URL(val);
          return u.protocol === "https:" || u.protocol === "http:";
        } catch {
          return false;
        }
      }, "GOOGLE_WEBHOOK_BASE_URL must be a valid URL"),
    GOOGLE_DRIVE_MAX_SYNC_FILES: z.coerce.number().int().min(1).max(5000).default(250),
    GITHUB_APP_ID: z.string().trim().optional().default(""),
    GITHUB_APP_SLUG: z.string().trim().optional().default(""),
    GITHUB_APP_PRIVATE_KEY: z.string().trim().optional().default(""),
    GITHUB_WEBHOOK_SECRET: z.string().trim().optional().default(""),
    GITHUB_APP_CALLBACK_URL: z
      .string()
      .trim()
      .optional()
      .default("http://localhost:4000/api/integrations/github/install/callback")
      .refine((val) => {
        if (!val) return true;
        try {
          const u = new URL(val);
          return u.protocol === "http:" || u.protocol === "https:";
        } catch {
          return false;
        }
      }, "GITHUB_APP_CALLBACK_URL must be a valid HTTP or HTTPS URL"),
    GITHUB_STATE_SECRET: z
      .string()
      .trim()
      .optional()
      .default("")
      .refine(
        (val) => val.length === 0 || val.length >= 32,
        "GITHUB_STATE_SECRET must be at least 32 characters when provided",
      ),
    GITHUB_API_BASE_URL: z
      .string()
      .trim()
      .optional()
      .default("https://api.github.com")
      .refine((val) => {
        if (!val) return true;
        try {
          const u = new URL(val);
          return u.protocol === "https:" || u.protocol === "http:";
        } catch {
          return false;
        }
      }, "GITHUB_API_BASE_URL must be a valid HTTP or HTTPS URL"),
    GITHUB_MAX_SYNC_ITEMS: z.coerce.number().int().min(1).max(2000).default(200),
    GITHUB_MAX_FILE_BYTES: z.coerce
      .number()
      .int()
      .min(1024)
      .max(5 * 1024 * 1024)
      .default(1024 * 1024),
    UPLOAD_STORAGE_DIR: z
      .string()
      .trim()
      .min(1, "UPLOAD_STORAGE_DIR must not be empty")
      .default("./data/uploads"),
    MAX_UPLOAD_BYTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(DEFAULT_MAX_UPLOAD_BYTES)
      .default(DEFAULT_MAX_UPLOAD_BYTES),
    DOCLING_BASE_URL: z
      .url("DOCLING_BASE_URL must be a valid URL")
      .default("http://127.0.0.1:8001"),
    DOCLING_INTERNAL_TOKEN: z
      .string()
      .trim()
      .min(16, "DOCLING_INTERNAL_TOKEN must be at least 16 characters")
      .default("tessivra_internal_docling_dev_change_me"),
    DOCLING_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(120000),
    DOCLING_MAX_PAGES: z.coerce.number().int().min(1).max(1000).default(200),
    GEMINI_MODE: z.enum(GEMINI_MODES).default("mock"),
    GEMINI_API_KEY: z.string().trim().optional().default(""),
    GEMINI_MODEL: z
      .string()
      .trim()
      .min(1, "GEMINI_MODEL must not be empty")
      .default("gemini-3.5-flash-lite"),
    GEMINI_EMBEDDING_MODEL: z
      .string()
      .trim()
      .min(1, "GEMINI_EMBEDDING_MODEL must not be empty")
      .default("gemini-embedding-001"),
    GEMINI_EMBEDDING_DIMENSIONS: z.coerce.number().int().min(128).max(3072).default(1536),
    GEMINI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(60000),
    GEMINI_MAX_INPUT_TOKENS: z.coerce.number().int().min(256).max(1000000).default(32000),
    GEMINI_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(128).max(65536).default(8192),
    GEMINI_PRICING_JSON: z.string().trim().optional().default(""),
  })
  .superRefine((data, ctx) => {
    if (data.GEMINI_MODE === "live" && data.GEMINI_API_KEY.length < 10) {
      ctx.addIssue({
        code: "custom",
        path: ["GEMINI_API_KEY"],
        message: "GEMINI_API_KEY must be set when GEMINI_MODE=live",
      });
    }
    if (
      data.NODE_ENV === "production" &&
      data.BETTER_AUTH_SECRET === "tessivra_local_dev_better_auth_secret_change_me_32c"
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["BETTER_AUTH_SECRET"],
        message: "BETTER_AUTH_SECRET must be explicitly configured in production",
      });
    }
    if (
      data.NODE_ENV === "production" &&
      data.INTEGRATION_ENCRYPTION_KEY ===
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["INTEGRATION_ENCRYPTION_KEY"],
        message: "INTEGRATION_ENCRYPTION_KEY must be explicitly configured in production",
      });
    }
    const hasGoogleClientId = data.GOOGLE_CLIENT_ID.length > 0;
    const hasGoogleClientSecret = data.GOOGLE_CLIENT_SECRET.length > 0;
    if (hasGoogleClientId !== hasGoogleClientSecret) {
      ctx.addIssue({
        code: "custom",
        path: [hasGoogleClientId ? "GOOGLE_CLIENT_SECRET" : "GOOGLE_CLIENT_ID"],
        message: "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must both be set together",
      });
    }
    if (hasGoogleClientId && !data.GOOGLE_OAUTH_REDIRECT_URI) {
      ctx.addIssue({
        code: "custom",
        path: ["GOOGLE_OAUTH_REDIRECT_URI"],
        message: "GOOGLE_OAUTH_REDIRECT_URI is required when Google OAuth is configured",
      });
    }
    if (
      data.NODE_ENV === "production" &&
      hasGoogleClientId &&
      data.GOOGLE_OAUTH_STATE_SECRET.length < 32
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["GOOGLE_OAUTH_STATE_SECRET"],
        message:
          "GOOGLE_OAUTH_STATE_SECRET must be explicitly configured (>=32 chars) in production when Google OAuth is enabled",
      });
    }
    const hasGithubAppId = data.GITHUB_APP_ID.length > 0;
    const hasGithubSlug = data.GITHUB_APP_SLUG.length > 0;
    const hasGithubKey = data.GITHUB_APP_PRIVATE_KEY.length > 0;
    if (
      (hasGithubAppId || hasGithubSlug || hasGithubKey) &&
      !(hasGithubAppId && hasGithubSlug && hasGithubKey)
    ) {
      ctx.addIssue({
        code: "custom",
        path: [
          !hasGithubAppId
            ? "GITHUB_APP_ID"
            : !hasGithubSlug
              ? "GITHUB_APP_SLUG"
              : "GITHUB_APP_PRIVATE_KEY",
        ],
        message: "GITHUB_APP_ID, GITHUB_APP_SLUG, and GITHUB_APP_PRIVATE_KEY must be set together",
      });
    }
    if (data.NODE_ENV === "production" && hasGithubAppId) {
      if (data.GITHUB_STATE_SECRET.length < 32) {
        ctx.addIssue({
          code: "custom",
          path: ["GITHUB_STATE_SECRET"],
          message:
            "GITHUB_STATE_SECRET must be explicitly configured (>=32 chars) in production when GitHub App is enabled",
        });
      }
      if (data.GITHUB_WEBHOOK_SECRET.length < 16) {
        ctx.addIssue({
          code: "custom",
          path: ["GITHUB_WEBHOOK_SECRET"],
          message:
            "GITHUB_WEBHOOK_SECRET must be configured in production when GitHub App is enabled",
        });
      }
    }
  });

export type AppEnv = z.infer<typeof EnvSchema> & {
  RESOLVED_UPLOAD_STORAGE_DIR: string;
  GEMINI_PRICING_OVERRIDES: Record<string, ModelPricingRate>;
};

export function parseEnv(rawEnv: Record<string, string | undefined>): AppEnv {
  const result = EnvSchema.safeParse(rawEnv);
  if (!result.success) {
    const issueSummary = result.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${issueSummary}`);
  }

  let pricingOverrides: Record<string, ModelPricingRate> = {};
  if (result.data.GEMINI_PRICING_JSON) {
    pricingOverrides = parseCustomModelPricing(result.data.GEMINI_PRICING_JSON);
  }

  const resolvedStorageDir = path.isAbsolute(result.data.UPLOAD_STORAGE_DIR)
    ? path.resolve(result.data.UPLOAD_STORAGE_DIR)
    : path.resolve(WORKSPACE_ROOT, result.data.UPLOAD_STORAGE_DIR);

  const webRoot = path.resolve(WORKSPACE_ROOT, "apps/web");
  if (resolvedStorageDir === webRoot || resolvedStorageDir.startsWith(`${webRoot}${path.sep}`)) {
    throw new Error(
      "Invalid environment configuration: UPLOAD_STORAGE_DIR must be outside apps/web",
    );
  }

  return {
    ...result.data,
    RESOLVED_UPLOAD_STORAGE_DIR: resolvedStorageDir,
    GEMINI_PRICING_OVERRIDES: pricingOverrides,
  };
}

export function loadEnv(): AppEnv {
  // Load workspace root .env when running locally without overriding injected process env
  loadDotenv({ path: path.resolve(WORKSPACE_ROOT, ".env"), quiet: true });
  return parseEnv(process.env);
}
