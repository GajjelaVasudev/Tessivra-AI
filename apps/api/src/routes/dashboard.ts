import { Router } from "express";
import { runAuthenticatedRoute, type TenantTransactionRunner } from "../middleware/auth.js";
import type { DashboardService } from "../services/dashboard-service.js";

export interface DashboardRouterOptions {
  dashboardService: DashboardService;
  tenantRunner?: TenantTransactionRunner;
}

export function createDashboardRouter({
  dashboardService,
  tenantRunner,
}: DashboardRouterOptions): Router {
  const router = Router();

  router.get("/summary", async (req, res) => {
    const summary = await runAuthenticatedRoute(req, tenantRunner, (auth) =>
      dashboardService.getSummary({
        organizationId: auth.organizationId,
        role: auth.role,
      }),
    );
    res.status(200).json(summary);
  });

  return router;
}
