import { createAccessControl } from "better-auth/plugins/access";
import { adminAc, defaultStatements, ownerAc } from "better-auth/plugins/organization/access";

export const tessivraStatements = {
  ...defaultStatements,
  document: ["read", "write", "delete"],
  claim: ["read", "review"],
  change: ["read", "analyze", "review"],
  knowledge: ["read", "write", "review"],
  integration: ["read", "manage", "sync"],
  skill: ["run"],
  proposal: ["read", "approve", "reject", "apply"],
  execution: ["read", "run"],
} as const;

export const tessivraAc = createAccessControl(tessivraStatements);

export const ownerRole = tessivraAc.newRole({
  ...ownerAc.statements,
  document: ["read", "write", "delete"],
  claim: ["read", "review"],
  change: ["read", "analyze", "review"],
  knowledge: ["read", "write", "review"],
  integration: ["read", "manage", "sync"],
  skill: ["run"],
  proposal: ["read", "approve", "reject", "apply"],
  execution: ["read", "run"],
});

export const adminRole = tessivraAc.newRole({
  ...adminAc.statements,
  document: ["read", "write", "delete"],
  claim: ["read", "review"],
  change: ["read", "analyze", "review"],
  knowledge: ["read", "write", "review"],
  integration: ["read", "manage", "sync"],
  skill: ["run"],
  proposal: ["read", "approve", "reject", "apply"],
  execution: ["read", "run"],
});

export const reviewerRole = tessivraAc.newRole({
  document: ["read", "write"],
  claim: ["read", "review"],
  change: ["read", "analyze", "review"],
  knowledge: ["read", "write", "review"],
  integration: ["read"],
  skill: ["run"],
  proposal: ["read", "approve", "reject", "apply"],
  execution: ["read", "run"],
});

export const memberRole = tessivraAc.newRole({
  document: ["read", "write"],
  claim: ["read"],
  change: ["read", "analyze"],
  knowledge: ["read", "write"],
  integration: ["read"],
  skill: ["run"],
  proposal: ["read"],
  execution: ["read"],
});

export const viewerRole = tessivraAc.newRole({
  document: ["read"],
  claim: ["read"],
  change: ["read"],
  knowledge: ["read"],
  integration: ["read"],
  proposal: ["read"],
  execution: ["read"],
});

export const tessivraRoles = {
  owner: ownerRole,
  admin: adminRole,
  reviewer: reviewerRole,
  member: memberRole,
  viewer: viewerRole,
} as const;

export type TessivraRoleName = keyof typeof tessivraRoles;
export type PermissionResource = keyof typeof tessivraStatements;
export type PermissionAction<R extends PermissionResource> = (typeof tessivraStatements)[R][number];

const ROLE_INSTANCES: Record<
  string,
  { authorize: (req: Record<string, string[]>) => { success: boolean } }
> = tessivraRoles;

/**
 * Checks whether one or more comma-separated organization roles grant a given resource action.
 */
export function roleHasPermission<R extends PermissionResource>(
  rawRole: string,
  resource: R,
  action: PermissionAction<R>,
): boolean {
  const roleNames = rawRole
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);

  for (const roleName of roleNames) {
    const roleDef = ROLE_INSTANCES[roleName];
    if (!roleDef) continue;
    const check = roleDef.authorize({ [resource]: [action] });
    if (check.success) {
      return true;
    }
  }
  return false;
}

export function listGrantedPermissions(rawRole: string): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const [resource, actions] of Object.entries(tessivraStatements)) {
    const allowed = (actions as readonly string[]).filter((action) =>
      roleHasPermission(
        rawRole,
        resource as PermissionResource,
        action as PermissionAction<PermissionResource>,
      ),
    );
    if (allowed.length > 0) {
      result[resource] = allowed;
    }
  }
  return result;
}
