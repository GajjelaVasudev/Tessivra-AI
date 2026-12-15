import express, { Router } from "express";
import { z } from "zod";
import {
  requirePermission,
  runAuthenticatedRoute,
  type RequestWithAuth,
  type TenantTransactionRunner,
} from "../middleware/auth.js";
import { AppError } from "../middleware/error-handler.js";
import {
  UpdateGitHubRepositoriesSchema,
  type GitHubIntegrationService,
} from "../services/github-integration-service.js";

const ConnectionIdParamsSchema = z.object({
  connectionId: z.uuid(),
});

const SyncBodySchema = z.object({
  mode: z.enum(["initial", "incremental", "validation"]).default("initial"),
});

const LinkInstallationBodySchema = z.object({
  installationId: z.string().trim().regex(/^\d+$/),
});

/**
 * Public HMAC-SHA256 verified GitHub App webhook receiver.
 * Must be mounted BEFORE `express.json()` so `req.body` is the exact raw Buffer.
 */
export function createGitHubWebhookRouter(deps: {
  githubService: GitHubIntegrationService;
  tenantRunner?: TenantTransactionRunner;
}): Router {
  const router = Router();
  router.use(express.raw({ type: "application/json", limit: "2mb" }));

  router.post("/", (req, res, next) => {
    void (async () => {
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from("", "utf8");
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers[k] = v;
        else if (Array.isArray(v) && v[0]) headers[k] = v[0];
      }

      const tenantRunner = deps.tenantRunner;
      const result = await deps.githubService.handleWebhook({
        headers,
        rawBody,
        ...(tenantRunner
          ? {
              runInOrgScope: <T>(orgId: string, fn: () => Promise<T>) => tenantRunner(orgId, fn),
            }
          : {}),
      });

      res.status(result.ignored ? 202 : 200).json(result);
    })().catch(next);
  });

  return router;
}

/**
 * Public GitHub App installation callback validated strictly via HMAC-signed state token.
 */
export function createGitHubInstallCallbackRouter(deps: {
  githubService: GitHubIntegrationService;
  tenantRunner?: TenantTransactionRunner;
  frontendBaseUrl: string;
}): Router {
  const router = Router();

  router.get("/", (req, res, next) => {
    void (async () => {
      const installationId =
        typeof req.query.installation_id === "string" ? req.query.installation_id : "";
      const setupAction =
        typeof req.query.setup_action === "string" ? req.query.setup_action : undefined;
      const state = typeof req.query.state === "string" ? req.query.state : "";

      if (!installationId) {
        throw new AppError(
          400,
          "GITHUB_CALLBACK_MISSING_PARAMS",
          "Missing installation_id in GitHub callback.",
        );
      }
      if (!/^\d+$/.test(installationId)) {
        throw new AppError(
          400,
          "GITHUB_INVALID_INSTALLATION_ID",
          "Invalid GitHub installation ID.",
        );
      }

      // Installations completed directly on GitHub omit HMAC-signed state.
      // Never auto-bind an unsigned installation ID; redirect to an explicit
      // authenticated confirmation step on the Integrations page.
      if (!state) {
        const pendingUrl = new URL("/integrations", deps.frontendBaseUrl);
        pendingUrl.searchParams.set("github", "pending_link");
        pendingUrl.searchParams.set("installation_id", installationId);
        if (setupAction) {
          pendingUrl.searchParams.set("setup_action", setupAction);
        }
        res.redirect(302, pendingUrl.toString());
        return;
      }

      const tenantRunner = deps.tenantRunner;
      const connection = await deps.githubService.handleInstallCallback({
        installationId,
        ...(setupAction ? { setupAction } : {}),
        state,
        ...(tenantRunner
          ? {
              runInOrgScope: <T>(orgId: string, fn: () => Promise<T>) => tenantRunner(orgId, fn),
            }
          : {}),
      });

      const redirectUrl = new URL("/integrations", deps.frontendBaseUrl);
      redirectUrl.searchParams.set("github", "connected");
      redirectUrl.searchParams.set("connectionId", connection.id);
      res.redirect(302, redirectUrl.toString());
    })().catch(next);
  });

  return router;
}

/**
 * Authenticated, organization-scoped GitHub integration management routes.
 */
export function createGitHubIntegrationsRouter(deps: {
  githubService: GitHubIntegrationService;
  tenantRunner?: TenantTransactionRunner;
}): Router {
  const router = Router();

  router.get("/status", requirePermission("integration", "read"), (req, res, next) => {
    void runAuthenticatedRoute(req, deps.tenantRunner, async (auth) => {
      const status = await deps.githubService.getStatus(auth.organizationId);
      res.json(status);
    }).catch(next);
  });

  router.post("/install/start", requirePermission("integration", "manage"), (req, res, next) => {
    try {
      const auth = (req as RequestWithAuth).authContext;
      if (!auth) {
        throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
      }
      const result = deps.githubService.startInstallation({
        organizationId: auth.organizationId,
        userId: auth.userId,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/install/link", requirePermission("integration", "manage"), (req, res, next) => {
    void runAuthenticatedRoute(req, deps.tenantRunner, async (auth) => {
      const body = LinkInstallationBodySchema.safeParse(req.body);
      if (!body.success) {
        throw new AppError(
          400,
          "GITHUB_INVALID_INSTALLATION_ID",
          "A numeric installationId is required.",
        );
      }
      const connection = await deps.githubService.linkInstallation({
        organizationId: auth.organizationId,
        userId: auth.userId,
        installationId: body.data.installationId,
      });
      res.json({ connection });
    }).catch(next);
  });

  router.get(
    "/connections/:connectionId/repositories",
    requirePermission("integration", "read"),
    (req, res, next) => {
      void runAuthenticatedRoute(req, deps.tenantRunner, async (auth) => {
        const params = ConnectionIdParamsSchema.safeParse(req.params);
        if (!params.success) {
          throw new AppError(400, "INVALID_CONNECTION_ID", "Invalid connection ID.");
        }
        const repositories = await deps.githubService.listAvailableRepositories(
          auth.organizationId,
          params.data.connectionId,
        );
        res.json({ repositories });
      }).catch(next);
    },
  );

  router.put(
    "/connections/:connectionId/repositories",
    requirePermission("integration", "manage"),
    (req, res, next) => {
      void runAuthenticatedRoute(req, deps.tenantRunner, async (auth) => {
        const params = ConnectionIdParamsSchema.safeParse(req.params);
        if (!params.success) {
          throw new AppError(400, "INVALID_CONNECTION_ID", "Invalid connection ID.");
        }
        const body = UpdateGitHubRepositoriesSchema.safeParse(req.body);
        if (!body.success) {
          throw new AppError(400, "INVALID_GITHUB_CONFIG", "Invalid repository configuration.");
        }
        const connection = await deps.githubService.updateRepositorySelection(
          auth.organizationId,
          params.data.connectionId,
          body.data,
        );
        res.json({ connection });
      }).catch(next);
    },
  );

  router.post(
    "/connections/:connectionId/sync",
    requirePermission("integration", "manage"),
    (req, res, next) => {
      void (async () => {
        const auth = (req as RequestWithAuth).authContext;
        if (!auth) {
          throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
        }
        const params = ConnectionIdParamsSchema.safeParse(req.params);
        if (!params.success) {
          throw new AppError(400, "INVALID_CONNECTION_ID", "Invalid connection ID.");
        }
        const body = SyncBodySchema.safeParse(req.body ?? {});
        if (!body.success) {
          throw new AppError(400, "INVALID_SYNC_MODE", "Invalid sync mode.");
        }
        const tenantRunner = deps.tenantRunner;
        const run = await deps.githubService.triggerSync({
          organizationId: auth.organizationId,
          connectionId: params.data.connectionId,
          mode: body.data.mode,
          ...(tenantRunner
            ? {
                runInOrgScope: <T>(fn: () => Promise<T>) => tenantRunner(auth.organizationId, fn),
              }
            : {}),
        });
        res.status(202).json({ run });
      })().catch(next);
    },
  );

  router.post(
    "/connections/:connectionId/recover",
    requirePermission("integration", "manage"),
    (req, res, next) => {
      void (async () => {
        const auth = (req as RequestWithAuth).authContext;
        if (!auth) {
          throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
        }
        const params = ConnectionIdParamsSchema.safeParse(req.params);
        if (!params.success) {
          throw new AppError(400, "INVALID_CONNECTION_ID", "Invalid connection ID.");
        }
        const tenantRunner = deps.tenantRunner;
        const run = await deps.githubService.recoverConnection({
          organizationId: auth.organizationId,
          connectionId: params.data.connectionId,
          ...(tenantRunner
            ? {
                runInOrgScope: <T>(fn: () => Promise<T>) => tenantRunner(auth.organizationId, fn),
              }
            : {}),
        });
        res.status(202).json({ run });
      })().catch(next);
    },
  );

  router.post(
    "/connections/:connectionId/disconnect",
    requirePermission("integration", "manage"),
    (req, res, next) => {
      void runAuthenticatedRoute(req, deps.tenantRunner, async (auth) => {
        const params = ConnectionIdParamsSchema.safeParse(req.params);
        if (!params.success) {
          throw new AppError(400, "INVALID_CONNECTION_ID", "Invalid connection ID.");
        }
        const connection = await deps.githubService.disconnectConnection(
          auth.organizationId,
          params.data.connectionId,
        );
        res.json({ connection });
      }).catch(next);
    },
  );

  return router;
}
