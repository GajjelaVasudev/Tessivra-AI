import { fromNodeHeaders } from "better-auth/node";
import { and, eq } from "drizzle-orm";
import type { NextFunction, Request, Response } from "express";
import type { TessivraAuth } from "../auth/auth.js";
import {
  roleHasPermission,
  type PermissionAction,
  type PermissionResource,
} from "../auth/permissions.js";
import { member, organization } from "../db/auth-schema.js";
import type { AppDatabase } from "../db/client.js";
import { runWithTenantTransaction } from "../db/tenant-context.js";
import { AppError } from "./error-handler.js";

export interface AuthContext {
  userId: string;
  userEmail: string;
  userName: string;
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  role: string;
  reviewerIdentity: string;
}

export interface RequestWithAuth extends Request {
  authContext?: AuthContext;
  runInTenantTx?: <T>(fn: () => Promise<T>) => Promise<T>;
}

export type AuthContextResolver = (req: Request) => Promise<AuthContext | null>;

export type TenantTransactionRunner = <T>(
  organizationId: string,
  fn: () => Promise<T>,
) => Promise<T>;

export function buildReviewerIdentity(user: { name: string; email: string }): string {
  const cleanName = user.name.trim();
  const cleanEmail = user.email.trim();
  return cleanName ? `${cleanName} <${cleanEmail}>` : cleanEmail;
}

/**
 * Resolves Better Auth session + verified organization membership on the primary (system) DB handle.
 * Fails closed (`401` / `403`) if unauthenticated or if caller attempts to access an organization
 * they do not belong to.
 */
export function createBetterAuthResolver(
  auth: TessivraAuth,
  systemDb: AppDatabase,
): AuthContextResolver {
  return async (req: Request): Promise<AuthContext | null> => {
    const sessionData = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });

    if (!sessionData) {
      return null;
    }

    const memberships = await systemDb
      .select({
        organizationId: organization.id,
        organizationName: organization.name,
        organizationSlug: organization.slug,
        role: member.role,
      })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(eq(member.userId, sessionData.user.id));

    if (memberships.length === 0) {
      throw new AppError(
        403,
        "NO_ORGANIZATION_MEMBERSHIP",
        "Authenticated user does not belong to any organization",
      );
    }

    const requestedOrgHeader =
      typeof req.headers["x-organization-id"] === "string"
        ? req.headers["x-organization-id"].trim()
        : "";

    const activeOrgId =
      requestedOrgHeader ||
      (typeof sessionData.session.activeOrganizationId === "string"
        ? sessionData.session.activeOrganizationId.trim()
        : "") ||
      (memberships.length === 1 ? (memberships[0]?.organizationId ?? "") : "");

    if (!activeOrgId) {
      throw new AppError(
        403,
        "ACTIVE_ORGANIZATION_REQUIRED",
        "Select an active organization before accessing tenant resources",
      );
    }

    const matched = memberships.find((m) => m.organizationId === activeOrgId);
    if (!matched) {
      throw new AppError(
        403,
        "ORGANIZATION_ACCESS_DENIED",
        "Authenticated user is not a member of the requested organization",
      );
    }

    return {
      userId: sessionData.user.id,
      userEmail: sessionData.user.email,
      userName: sessionData.user.name,
      organizationId: matched.organizationId,
      organizationName: matched.organizationName,
      organizationSlug: matched.organizationSlug,
      role: matched.role,
      reviewerIdentity: buildReviewerIdentity({
        name: sessionData.user.name,
        email: sessionData.user.email,
      }),
    };
  };
}

export function createDatabaseTenantRunner(baseDb: AppDatabase): TenantTransactionRunner {
  return async <T>(organizationId: string, fn: () => Promise<T>): Promise<T> =>
    runWithTenantTransaction(baseDb, organizationId, () => fn());
}

/**
 * Ensures any request reaches routes only after resolving verified authentication context.
 * Defaults fail-closed (`401`) if no `authResolver` is configured.
 */
export function requireAuth(authResolver?: AuthContextResolver) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    if (!authResolver) {
      next(new AppError(401, "AUTHENTICATION_REQUIRED", "Authentication is required"));
      return;
    }

    const authContext = await authResolver(req);
    if (!authContext) {
      next(new AppError(401, "AUTHENTICATION_REQUIRED", "Authentication is required"));
      return;
    }

    const authReq = req as RequestWithAuth;
    authReq.authContext = authContext;
    next();
  };
}

/**
 * Verifies the authenticated member holds an RBAC permission in their active organization
 * and rejects any caller-supplied cross-tenant `organizationId` parameter mismatches.
 */
export function requirePermission<R extends PermissionResource>(
  resource: R,
  action: PermissionAction<R>,
) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const authContext = (req as RequestWithAuth).authContext;
    if (!authContext) {
      next(new AppError(401, "AUTHENTICATION_REQUIRED", "Authentication is required"));
      return;
    }

    const queryOrgId =
      typeof req.query.organizationId === "string" ? req.query.organizationId.trim() : "";
    const bodyOrgId =
      req.body && typeof req.body === "object" && "organizationId" in req.body
        ? typeof (req.body as Record<string, unknown>).organizationId === "string"
          ? ((req.body as Record<string, unknown>).organizationId as string).trim()
          : ""
        : "";

    if (
      (queryOrgId && queryOrgId !== authContext.organizationId) ||
      (bodyOrgId && bodyOrgId !== authContext.organizationId)
    ) {
      next(
        new AppError(
          403,
          "ORGANIZATION_MISMATCH",
          "Cannot override authenticated organization scope",
        ),
      );
      return;
    }

    if (!roleHasPermission(authContext.role, resource, action)) {
      next(
        new AppError(
          403,
          "INSUFFICIENT_PERMISSIONS",
          `Role '${authContext.role}' lacks '${resource}:${action}' permission`,
        ),
      );
      return;
    }

    next();
  };
}

/**
 * Executes an async route handler cleanly inside a transaction-scoped Postgres RLS boundary
 * (`app.org_id` + `tessivra_app` role) when a tenant transaction runner is configured.
 */
export async function runAuthenticatedRoute<T>(
  req: Request,
  runner: TenantTransactionRunner | undefined,
  fn: (auth: AuthContext) => Promise<T>,
): Promise<T> {
  const authContext = (req as RequestWithAuth).authContext;
  if (!authContext) {
    throw new AppError(401, "AUTHENTICATION_REQUIRED", "Authentication is required");
  }

  if (runner) {
    return runner(authContext.organizationId, () => fn(authContext));
  }
  return fn(authContext);
}

/**
 * Helper to fetch user's verified memberships for `/api/session/context`.
 */
export async function listUserOrganizations(systemDb: AppDatabase, userId: string) {
  return systemDb
    .select({
      organizationId: organization.id,
      name: organization.name,
      slug: organization.slug,
      role: member.role,
    })
    .from(member)
    .innerJoin(organization, and(eq(organization.id, member.organizationId)))
    .where(eq(member.userId, userId));
}
