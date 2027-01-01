/**
 * shared/rbac/matrix.ts — Standard permission profiles.
 */

import type { PermissionGrant, PermissionSet } from './permissions';
import { permissionSetOf } from './engine';

/** The platform/system actor: everything except operator-only approvals. */
export const PLATFORM_SET: PermissionSet = permissionSetOf([
  { action: 'tool.call', resource: 'tool', scope: '*' },
  { action: 'agent.spawn', resource: 'agent', scope: '*' },
  { action: 'agent.spawn.as', resource: 'agent', scope: '*' },
  { action: 'agent.terminate', resource: 'agent', scope: '*' },
  { action: 'agent.hibernate', resource: 'agent', scope: '*' },
  { action: 'agent.awaken', resource: 'agent', scope: '*' },
  { action: 'agent.inspect', resource: 'agent', scope: '*' },
  { action: 'task.submit', resource: 'task', scope: '*' },
  { action: 'task.cancel', resource: 'task', scope: '*' },
  { action: 'task.inspect', resource: 'task', scope: '*' },
  { action: 'template.register', resource: 'template', scope: '*' },
  { action: 'template.deprecate', resource: 'template', scope: '*' },
  { action: 'template.compile', resource: 'template', scope: '*' },
  { action: 'trigger.manage', resource: 'trigger', scope: '*' },
  { action: 'policy.read', resource: 'platform', scope: '*' },
  { action: 'policy.write', resource: 'platform', scope: '*' },
  { action: 'bus.replay', resource: 'bus', scope: '*' },
  { action: 'persistence.snapshot', resource: 'persistence', scope: '*' },
  { action: 'persistence.restore', resource: 'persistence', scope: '*' },
  { action: 'simulation.drive', resource: 'simulation', scope: '*' },
]);

/** The human operator: approvals, policy, kill switches, inspection. */
export const OPERATOR_SET: PermissionSet = permissionSetOf([
  { action: 'operator.approve', resource: 'operator', scope: '*' },
  { action: 'policy.read', resource: 'platform', scope: '*' },
  { action: 'policy.write', resource: 'platform', scope: '*' },
  { action: 'agent.inspect', resource: 'agent', scope: '*' },
  { action: 'agent.terminate', resource: 'agent', scope: '*' },
  { action: 'agent.hibernate', resource: 'agent', scope: '*' },
  { action: 'agent.awaken', resource: 'agent', scope: '*' },
  { action: 'task.submit', resource: 'task', scope: '*' },
  { action: 'task.cancel', resource: 'task', scope: '*' },
  { action: 'task.inspect', resource: 'task', scope: '*' },
  { action: 'trigger.manage', resource: 'trigger', scope: '*' },
  { action: 'template.register', resource: 'template', scope: '*' },
  { action: 'template.deprecate', resource: 'template', scope: '*' },
  { action: 'bus.replay', resource: 'bus', scope: '*' },
  { action: 'persistence.snapshot', resource: 'persistence', scope: '*' },
  { action: 'persistence.restore', resource: 'persistence', scope: '*' },
]);

/** Base agent set: inspect self, inspect tasks. */
export const AGENT_BASE_SET: PermissionSet = permissionSetOf([
  { action: 'agent.inspect', resource: 'agent', scope: 'self' },
  { action: 'task.inspect', resource: 'task', scope: '*' },
]);

/** Build an agent's tool-calling set from its allowed tool ids. */
export function agentToolSet(toolIds: readonly string[]): PermissionSet {
  return permissionSetOf(toolIds.map((toolId) => ({ action: 'tool.call' as const, resource: 'tool' as const, scope: toolId })));
}

/** Build an agent's spawn set from allowed child template slugs. */
export function agentSpawnSet(childSlugs: readonly string[] | 'any'): PermissionSet {
  if (childSlugs === 'any') {
    return permissionSetOf([{ action: 'agent.spawn.as', resource: 'agent', scope: '*' }]);
  }
  return permissionSetOf(
    childSlugs.map((slug) => ({ action: 'agent.spawn.as' as const, resource: 'agent' as const, scope: slug })),
  );
}

/** The empty set (least privilege default). */
export const EMPTY_SET: PermissionSet = permissionSetOf([]);
