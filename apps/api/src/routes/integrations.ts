import { Router, type Request } from "express";
import { z } from "zod";
import { GoogleOAuthRevokedError } from "../integrations/google-drive/oauth.js";
import { INTEGRATION_SYNC_MODES } from "../integrations/types.js";
import {
  requirePermission,
  runAuthenticatedRoute,
  type AuthContext,
  type RequestWithAuth,
  type TenantTransactionRunner,
} from "../middleware/auth.js";
import { AppError } from "../middleware/error-handler.js";
import type { IntegrationService } from "../services/integration-service.js";

const ConnectionIdParamsSchema = z.object({
  id: z.uuid("Connection ID must be a valid UUID"),
});

const CreateConnectionBodySchema = z.object({
  connectorType: z.string().trim().min(1).max(64),
  connectionName: z.string().trim().min(1).max(120),
  externalAccountId: z.string().trim().min(1).max(255).optional(),
  grantedScopes: z.array(z.string().trim().min(1).max(256)).max(50).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});

const StartGoogleOAuthBodySchema = z.object({
  connectionId: z.uuid().optional(),
  connectionName: z.string().trim().min(1).max(120).optional(),
  scopeProfile: z.enum(["drive.file", "drive.readonly"]).optional(),
  redirectUri: z.string().trim().pipe(z.url()).optional(),
});

const GoogleOAuthCallbackQuerySchema = z.object({
  state: z.string().trim().min(1).optional(),
  code: z.string().trim().min(1).optional(),
  error: z.string().trim().min(1).optional(),
  format: z.enum(["json", "redirect"]).optional(),
});

const GoogleOAuthExchangeBodySchema = z.object({
  state: z.string().trim().min(1),
  code: z.string().trim().min(1),
});

const ListFoldersQuerySchema = z.object({
  parentFolderId: z.string().trim().min(1).max(256).optional(),
  query: z.string().trim().min(1).max(120).optional(),
  pageToken: z.string().trim().min(1).max(512).optional(),
});

const UpdateFoldersBodySchema = z.object({
  folderIds: z.array(z.string().trim().min(1).max(256)).min(1).max(100),
  includeSubfolders: z.boolean().optional(),
  mode: z.enum(["merge", "replace"]).optional(),
});

const TriggerSyncBodySchema = z.object({
  mode: z.enum(INTEGRATION_SYNC_MODES).optional().default("validation"),
});

export interface IntegrationsRouterOptions {
  integrationService: IntegrationService;
  tenantRunner?: TenantTransactionRunner;
  corsOrigin?: string;
}

function normalizeIncomingHeaders(
  rawHeaders: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (typeof v === "string") {
      out[k.toLowerCase()] = v;
    } else if (Array.isArray(v) && v[0]) {
      out[k.toLowerCase()] = v[0];
    }
  }
  return out;
}

export function createGoogleDriveWebhookRouter({
  integrationService,
}: {
  integrationService: IntegrationService;
}): Router {
  const router = Router();

  router.post("/", async (req, res) => {
    const rawBody = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(
          typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {}),
          "utf-8",
        );

    const result = await integrationService.handleGoogleDriveWebhook({
      headers: normalizeIncomingHeaders(req.headers),
      rawBody,
    });
    res.status(200).json(result);
  });

  return router;
}

export function createIntegrationsRouter({
  integrationService,
  tenantRunner,
  corsOrigin = "http://localhost:5173",
}: IntegrationsRouterOptions): Router {
  const router = Router();

  const runOAuthGuardedRoute = async <T>(
    req: Request,
    connectionId: string,
    fn: (auth: AuthContext) => Promise<T>,
  ): Promise<T> => {
    try {
      return await runAuthenticatedRoute(req, tenantRunner, fn);
    } catch (err: unknown) {
      const authReq = req as RequestWithAuth;
      if (err instanceof GoogleOAuthRevokedError && authReq.authContext) {
        const orgId = authReq.authContext.organizationId;
        if (tenantRunner) {
          await tenantRunner(orgId, () =>
            integrationService.markConnectionRevoked(connectionId, orgId, err.message),
          );
        } else {
          await integrationService.markConnectionRevoked(connectionId, orgId, err.message);
        }
      }
      throw err;
    }
  };

  router.get("/connectors", requirePermission("integration", "read"), (_req, res) => {
    const items = integrationService.listAvailableConnectors();
    res.status(200).json({ items });
  });

  router.get("/connections", requirePermission("integration", "read"), async (req, res) => {
    const items = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      integrationService.listConnections(auth.organizationId),
    );
    res.status(200).json({ items });
  });

  router.post("/connections", requirePermission("integration", "manage"), async (req, res) => {
    const body = CreateConnectionBodySchema.parse(req.body ?? {});
    const connection = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      integrationService.createConnection({
        organizationId: auth.organizationId,
        userId: auth.userId,
        connectorType: body.connectorType,
        connectionName: body.connectionName,
        ...(body.externalAccountId ? { externalAccountId: body.externalAccountId } : {}),
        ...(body.grantedScopes ? { grantedScopes: body.grantedScopes } : {}),
        ...(body.config ? { config: body.config } : {}),
      }),
    );
    res.status(201).json({ connection });
  });

  router.get("/connections/:id", requirePermission("integration", "read"), async (req, res) => {
    const { id } = ConnectionIdParamsSchema.parse(req.params);
    const detail = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      integrationService.getConnectionDetails(id, auth.organizationId),
    );
    res.status(200).json(detail);
  });

  router.get(
    "/connections/:id/status",
    requirePermission("integration", "read"),
    async (req, res) => {
      const { id } = ConnectionIdParamsSchema.parse(req.params);
      const status = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        integrationService.getConnectionStatus(id, auth.organizationId),
      );
      res.status(200).json(status);
    },
  );

  router.post(
    "/google-drive/oauth/start",
    requirePermission("integration", "manage"),
    async (req, res) => {
      const body = StartGoogleOAuthBodySchema.parse(req.body ?? {});
      const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        integrationService.startGoogleDriveOAuth({
          organizationId: auth.organizationId,
          userId: auth.userId,
          ...(body.connectionId ? { connectionId: body.connectionId } : {}),
          ...(body.connectionName ? { connectionName: body.connectionName } : {}),
          ...(body.scopeProfile ? { scopeProfile: body.scopeProfile } : {}),
          ...(body.redirectUri ? { redirectUri: body.redirectUri } : {}),
        }),
      );
      res.status(200).json(result);
    },
  );

  router.get(
    "/google-drive/oauth/callback",
    requirePermission("integration", "manage"),
    async (req, res) => {
      const query = GoogleOAuthCallbackQuerySchema.parse(req.query);
      const wantsJson =
        query.format === "json" ||
        (typeof req.headers.accept === "string" &&
          req.headers.accept.includes("application/json") &&
          !req.headers.accept.includes("text/html"));

      if (query.error) {
        if (wantsJson) {
          throw new AppError(
            400,
            "GOOGLE_OAUTH_DENIED",
            `Google OAuth authorization declined (${query.error})`,
          );
        }
        const errUrl = new URL(corsOrigin);
        errUrl.searchParams.set("tab", "integrations");
        errUrl.searchParams.set("oauth", "error");
        errUrl.searchParams.set("reason", query.error);
        res.redirect(302, errUrl.toString());
        return;
      }

      if (!query.state || !query.code) {
        throw new AppError(
          400,
          "INVALID_OAUTH_CALLBACK",
          "Google OAuth callback requires state and authorization code",
        );
      }

      const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        integrationService.completeGoogleDriveOAuth({
          organizationId: auth.organizationId,
          userId: auth.userId,
          state: query.state ?? "",
          code: query.code ?? "",
        }),
      );

      if (wantsJson) {
        res.status(200).json(result);
        return;
      }

      const okUrl = new URL(corsOrigin);
      okUrl.searchParams.set("tab", "integrations");
      okUrl.searchParams.set("oauth", "connected");
      okUrl.searchParams.set("connectionId", result.connection.id);
      res.redirect(302, okUrl.toString());
    },
  );

  router.post(
    "/google-drive/oauth/exchange",
    requirePermission("integration", "manage"),
    async (req, res) => {
      const body = GoogleOAuthExchangeBodySchema.parse(req.body ?? {});
      const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        integrationService.completeGoogleDriveOAuth({
          organizationId: auth.organizationId,
          userId: auth.userId,
          state: body.state,
          code: body.code,
        }),
      );
      res.status(200).json(result);
    },
  );

  router.get(
    "/connections/:id/folders",
    requirePermission("integration", "read"),
    async (req, res) => {
      const { id } = ConnectionIdParamsSchema.parse(req.params);
      const query = ListFoldersQuerySchema.parse(req.query);
      const result = await runOAuthGuardedRoute(req, id, (auth) =>
        integrationService.listGoogleDriveFolders({
          connectionId: id,
          organizationId: auth.organizationId,
          ...(query.parentFolderId ? { parentFolderId: query.parentFolderId } : {}),
          ...(query.query ? { query: query.query } : {}),
          ...(query.pageToken ? { pageToken: query.pageToken } : {}),
        }),
      );
      res.status(200).json(result);
    },
  );

  router.put(
    "/connections/:id/folders",
    requirePermission("integration", "manage"),
    async (req, res) => {
      const { id } = ConnectionIdParamsSchema.parse(req.params);
      const body = UpdateFoldersBodySchema.parse(req.body ?? {});
      const result = await runOAuthGuardedRoute(req, id, (auth) =>
        integrationService.updateGoogleDriveFolders({
          connectionId: id,
          organizationId: auth.organizationId,
          folderIds: body.folderIds,
          ...(body.includeSubfolders !== undefined
            ? { includeSubfolders: body.includeSubfolders }
            : {}),
          ...(body.mode ? { mode: body.mode } : {}),
        }),
      );
      res.status(200).json(result);
    },
  );

  router.post(
    "/connections/:id/watch",
    requirePermission("integration", "manage"),
    async (req, res) => {
      const { id } = ConnectionIdParamsSchema.parse(req.params);
      const result = await runOAuthGuardedRoute(req, id, (auth) =>
        integrationService.registerGoogleDriveWatchChannel(id, auth.organizationId),
      );
      res.status(200).json(result);
    },
  );

  router.post(
    "/connections/:id/disconnect",
    requirePermission("integration", "manage"),
    async (req, res) => {
      const { id } = ConnectionIdParamsSchema.parse(req.params);
      const connection = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        integrationService.disconnectConnection(id, auth.organizationId),
      );
      res.status(200).json({ connection });
    },
  );

  router.post(
    "/connections/:id/sync",
    requirePermission("integration", "sync"),
    async (req, res) => {
      const { id } = ConnectionIdParamsSchema.parse(req.params);
      const body = TriggerSyncBodySchema.parse(req.body ?? {});
      const result = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
        integrationService.triggerSync({
          connectionId: id,
          organizationId: auth.organizationId,
          mode: body.mode,
        }),
      );
      res.status(202).json(result);
    },
  );

  return router;
}
