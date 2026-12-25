/**
 * shared/rbac/permissions.ts — The permission vocabulary.
 */

/** Actions an actor can perform. */
export type RbacAction =
  | 'tool.call'
  | 'tool.call.irreversible'
  | 'agent.spawn'
  | 'agent.spawn.as'
  | 'agent.terminate'
  | 'agent.hibernate'
  | 'agent.awaken'
  | 'agent.inspect'
  | 'task.submit'
  | 'task.cancel'
  | 'task.inspect'
  | 'trigger.manage'
  | 'template.register'
  | 'template.deprecate'
  | 'template.compile'
  | 'policy.read'
  | 'policy.write'
  | 'operator.approve'
  | 'bus.replay'
  | 'persistence.snapshot'
  | 'persistence.restore'
  | 'simulation.drive';

/** Resource classes. */
export type RbacResource =
  | 'platform'
  | 'agent'
  | 'template'
  | 'task'
  | 'trigger'
  | 'tool'
  | 'budget'
  | 'bus'
  | 'persistence'
  | 'simulation'
  | 'operator';

/** One permission grant. */
export interface PermissionGrant {
  readonly action: RbacAction;
  readonly resource: RbacResource;
  readonly scope: string;
}

/** An actor's resolved permission set. */
export interface PermissionSet {
  readonly grants: readonly PermissionGrant[];
}

/** The result of a permission check. */
export type PermissionVerdict =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: 'no_grant' | 'scope_mismatch' | 'explicit_deny' };
