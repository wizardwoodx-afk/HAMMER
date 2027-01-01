/**
 * shared/rbac/engine.ts — The permission decision engine.
 *
 * Pure functions over grant sets: no I/O, no clock, no state.
 */

import type { PermissionGrant, PermissionSet, PermissionVerdict, RbacAction, RbacResource } from './permissions';

/** Wildcard scope constant. */
export const ANY_SCOPE = '*';

/** Build a permission set from grants (deduplicated, sorted). */
export function permissionSetOf(grants: readonly PermissionGrant[]): PermissionSet {
  const seen = new Set<string>();
  const unique: PermissionGrant[] = [];
  for (const grant of grants) {
    const key = `${grant.action}|${grant.resource}|${grant.scope}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(grant);
  }
  unique.sort((a, b) => (a.action + a.resource + a.scope).localeCompare(b.action + b.resource + b.scope));
  return { grants: unique };
}

/** Check one action against a set (scope-aware). */
export function checkPermission(set: PermissionSet, action: RbacAction, resource: RbacResource, scope: string = ANY_SCOPE): PermissionVerdict {
  let hasMatchingGrant = false;
  for (const grant of set.grants) {
    if (grant.action !== action || grant.resource !== resource) continue;
    if (grant.scope === ANY_SCOPE || grant.scope === scope) {
      hasMatchingGrant = true;
      continue;
    }
  }
  if (hasMatchingGrant) return { allowed: true };
  return { allowed: false, reason: 'no_grant' };
}

/**
 * Intersect two sets with wildcard narrowing: the result is never wider
 * than either input. For each (action, resource) pair present in both:
 * wildcard ∩ wildcard → wildcard; wildcard ∩ specifics → the specifics;
 * specifics ∩ specifics → the common specifics.
 */
export function intersectSets(parent: PermissionSet, extra: PermissionSet): PermissionSet {
  const keyOf = (g: PermissionGrant) => `${g.action}|${g.resource}`;
  const scoped = (set: PermissionSet) => {
    const map = new Map<string, { wildcards: number; scopes: Set<string> }>();
    for (const grant of set.grants) {
      const key = keyOf(grant);
      const entry = map.get(key) ?? { wildcards: 0, scopes: new Set<string>() };
      if (grant.scope === ANY_SCOPE) entry.wildcards += 1;
      else entry.scopes.add(grant.scope);
      map.set(key, entry);
    }
    return map;
  };
  const parentMap = scoped(parent);
  const extraMap = scoped(extra);
  const out: PermissionGrant[] = [];
  for (const [key, parentEntry] of parentMap) {
    const extraEntry = extraMap.get(key);
    if (extraEntry === undefined) continue;
    const scopes = new Set<string>();
    if (parentEntry.wildcards > 0 && extraEntry.wildcards === 0) {
      for (const scope of extraEntry.scopes) scopes.add(scope);
    } else if (extraEntry.wildcards > 0 && parentEntry.wildcards === 0) {
      for (const scope of parentEntry.scopes) scopes.add(scope);
    } else if (parentEntry.wildcards > 0 && extraEntry.wildcards > 0) {
      scopes.add(ANY_SCOPE);
    } else {
      for (const scope of parentEntry.scopes) if (extraEntry.scopes.has(scope)) scopes.add(scope);
    }
    const [action, resource] = key.split('|') as [PermissionGrant['action'], PermissionGrant['resource']];
    for (const scope of scopes) out.push({ action, resource, scope });
  }
  return permissionSetOf(out);
}

/** Union (for operators composing roles). */
export function unionSets(a: PermissionSet, b: PermissionSet): PermissionSet {
  return permissionSetOf([...a.grants, ...b.grants]);
}

/** Whether a set is empty (least privilege floor). */
export function isEmptySet(set: PermissionSet): boolean {
  return set.grants.length === 0;
}

/** Render a set for audit display. */
export function describeSet(set: PermissionSet): readonly string[] {
  return set.grants.map((g) => `${g.action} on ${g.resource}${g.scope === ANY_SCOPE ? '' : ` [${g.scope}]`}`);
}
