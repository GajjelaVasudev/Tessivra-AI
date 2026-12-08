import { Router } from "express";
import { z } from "zod";
import { INTEGRATION_SYNC_MODES } from "../integrations/types.js";
import {
  requirePermission,
  runAuthenticatedRoute,
  type TenantTransactionRunner,
} from "../middleware/auth.js";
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

const TriggerSyncBodySchema = z.object({
  mode: z.enum(INTEGRATION_SYNC_MODES).optional().default("validation"),
});

export interface IntegrationsRouterOptions {
  integrationService: IntegrationService;
  tenantRunner?: TenantTransactionRunner;
}

export function createIntegrationsRouter({
  integrationService,
  tenantRunner,
}: IntegrationsRouterOptions): Router {
  const router = Router();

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
