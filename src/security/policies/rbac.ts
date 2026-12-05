import { AuthorizationError } from '../../core/errors';
import type { Permission, UserRole } from '../../core/types';

export const ROLE_PERMISSIONS: Readonly<Record<UserRole, ReadonlySet<Permission>>> = Object.freeze({
  Viewer: new Set<Permission>(['system:read', 'analytics:read']),
  Analyst: new Set<Permission>(['system:read', 'analytics:read', 'security:read']),
  Operator: new Set<Permission>([
    'system:read',
    'analytics:read',
    'strategy:configure',
    'simulation:control',
    'killswitch:activate',
    'failurelab:run',
  ]),
  Administrator: new Set<Permission>([
    'system:read',
    'analytics:read',
    'strategy:configure',
    'simulation:control',
    'risk:configure',
    'users:manage',
    'killswitch:activate',
    'killswitch:reset',
    'security:read',
    'failurelab:run',
  ]),
});

export function hasPermission(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

export function assertPermission(
  role: UserRole,
  permission: Permission,
  correlationId?: string,
): void {
  if (!hasPermission(role, permission)) {
    throw new AuthorizationError(
      `Role ${role} lacks required permission ${permission}`,
      correlationId,
    );
  }
}

export function getPermissionsForRole(role: UserRole): Permission[] {
  return Array.from(ROLE_PERMISSIONS[role]);
}
