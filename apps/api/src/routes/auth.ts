import { fromNodeHeaders } from "better-auth/node";
import { eq } from "drizzle-orm";
import { Router } from "express";
import type { TessivraAuth } from "../auth/auth.js";
import { listGrantedPermissions } from "../auth/permissions.js";
import { member, organization } from "../db/auth-schema.js";
import type { AppDatabase } from "../db/client.js";
import type { AuthContextResolver, RequestWithAuth } from "../middleware/auth.js";

export interface SessionContextRouterOptions {
  auth?: TessivraAuth;
  systemDb?: AppDatabase;
  authResolver?: AuthContextResolver;
}

export function createSessionContextRouter({
  auth,
  systemDb,
  authResolver,
}: SessionContextRouterOptions): Router {
  const router = Router();

  router.get("/context", async (req, res) => {
    if (auth && systemDb) {
      const sessionData = await auth.api.getSession({
        headers: fromNodeHeaders(req.headers),
      });

      if (!sessionData) {
        res.status(200).json({
          authenticated: false,
          user: null,
          activeOrganization: null,
          memberships: [],
          permissions: {},
        });
        return;
      }

      const memberships = await systemDb
        .select({
          organizationId: organization.id,
          name: organization.name,
          slug: organization.slug,
          role: member.role,
        })
        .from(member)
        .innerJoin(organization, eq(organization.id, member.organizationId))
        .where(eq(member.userId, sessionData.user.id));

      const requestedOrgId =
        typeof req.headers["x-organization-id"] === "string"
          ? req.headers["x-organization-id"].trim()
          : "";

      const activeOrgId =
        requestedOrgId ||
        sessionData.session.activeOrganizationId ||
        (memberships.length === 1 ? memberships[0]?.organizationId : null);

      const activeMembership = activeOrgId
        ? (memberships.find((m) => m.organizationId === activeOrgId) ?? null)
        : null;

      res.status(200).json({
        authenticated: true,
        user: {
          id: sessionData.user.id,
          email: sessionData.user.email,
          name: sessionData.user.name,
        },
        activeOrganization: activeMembership
          ? {
              id: activeMembership.organizationId,
              name: activeMembership.name,
              slug: activeMembership.slug,
              role: activeMembership.role,
            }
          : null,
        memberships,
        permissions: activeMembership ? listGrantedPermissions(activeMembership.role) : {},
      });
      return;
    }

    if (authResolver) {
      const resolved = await authResolver(req);
      if (!resolved) {
        res.status(200).json({
          authenticated: false,
          user: null,
          activeOrganization: null,
          memberships: [],
          permissions: {},
        });
        return;
      }
      const authReq = req as RequestWithAuth;
      authReq.authContext = resolved;
      res.status(200).json({
        authenticated: true,
        user: {
          id: resolved.userId,
          email: resolved.userEmail,
          name: resolved.userName,
        },
        activeOrganization: {
          id: resolved.organizationId,
          name: resolved.organizationName,
          slug: resolved.organizationSlug,
          role: resolved.role,
        },
        memberships: [
          {
            organizationId: resolved.organizationId,
            name: resolved.organizationName,
            slug: resolved.organizationSlug,
            role: resolved.role,
          },
        ],
        permissions: listGrantedPermissions(resolved.role),
      });
      return;
    }

    res.status(200).json({
      authenticated: false,
      user: null,
      activeOrganization: null,
      memberships: [],
      permissions: {},
    });
  });

  return router;
}
