// Single source of truth for permissions. Humans and AI agents share the same role matrix.
const ALL = ['products:read', 'products:write', 'products:delete', 'inventory:adjust', 'data:import', 'data:export',
  'sales:read', 'dashboard:read', 'prompt:use', 'users:manage', 'agents:manage', 'audit:read'];

export const ROLES = {
  admin: ALL,
  inventory_manager: ['products:read', 'products:write', 'inventory:adjust', 'data:import', 'data:export', 'sales:read', 'dashboard:read', 'prompt:use'],
  analyst: ['products:read', 'sales:read', 'dashboard:read', 'data:export', 'prompt:use'],
  viewer: ['products:read', 'dashboard:read'],
};
export const can = (role, perm) => !!ROLES[role]?.includes(perm);
