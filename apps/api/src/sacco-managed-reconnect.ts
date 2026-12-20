import { ApiError, object, textField } from './backend.js';
import { staffPermissions, staffRoles } from './sacco-staff-sync.js';
export function verifyManagedReconnect(
  authValue: unknown,
  saved: Record<string, unknown>,
) {
  const auth = object(authValue),
    permissions = auth['permissions'],
    roles = saved['roles'];
  if (
    auth['authenticated'] !== true ||
    auth['userId'] !== saved['user_id'] ||
    auth['username'] !== saved['username'] ||
    auth['staffId'] !== saved['staff'] ||
    auth['officeId'] !== saved['office'] ||
    !Array.isArray(permissions) ||
    !permissions.every((p) => typeof p === 'string') ||
    new Set(permissions).size !== permissions.length ||
    !Array.isArray(roles) ||
    !roles.length ||
    !roles.every((r) => staffRoles.includes(r))
  )
    throw new ApiError(403, 'SACCO_MANAGED_IDENTITY_CHANGED');
  const expected = [
    ...new Set(roles.flatMap((r) => staffPermissions(r, new Set(permissions)))),
  ].sort();
  if (JSON.stringify([...permissions].sort()) !== JSON.stringify(expected))
    throw new ApiError(403, 'SACCO_MANAGED_IDENTITY_CHANGED');
  return {
    user: textField(saved, 'user_id'),
    username: textField(saved, 'username'),
  };
}
