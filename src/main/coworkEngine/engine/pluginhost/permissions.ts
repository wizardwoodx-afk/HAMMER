// Capability permission model. A manifest request is never a right; grants are
// the only authority the sandbox recognizes. Grants are concrete scopes that
// are always equal to or narrower than the request, carry a lifecycle status,
// and are rechecked lazily at evaluation time.

import { PLUGIN_ERROR_CODES, err, ok, pluginError } from './errors';
import type { PluginFailure, Result } from './errors';
import { isValidPluginId, keyInNamespace, pluginhostIdPrefix } from './ids';
import { prefixMatches, topicMatches } from './json';
import type {
  CapabilityDiff, CapabilityGrant, CapabilityName, CapabilityRequest,
  CapabilityScope, GrantStatus, GrantVerdict, PluginManifest
} from './types';
import { GRANT_VERDICTS } from './types';

export interface CapabilityMeta {
  readonly name: CapabilityName;
  readonly displayName: string;
  readonly description: string;
  readonly grantDoc: string;
  readonly riskClass: 'read' | 'write' | 'network';
  readonly requiresApproval: 'never' | 'once' | 'always';
}

export const CAPABILITY_CATALOG: Readonly<Record<CapabilityName, CapabilityMeta>> = Object.freeze({
  storage: {
    name: 'storage', displayName: 'Scoped storage',
    description: 'Persist JSON values under a plugin-owned key namespace.',
    grantDoc: 'Grants read/write of keys under the granted namespace prefix, capped at maxEntries.',
    riskClass: 'write', requiresApproval: 'once'
  },
  timer: {
    name: 'timer', displayName: 'Bounded delays',
    description: 'Schedule bounded delays inside operation graphs.',
    grantDoc: 'Grants delay descriptors up to maxDelayMs with at most maxPending entries.',
    riskClass: 'write', requiresApproval: 'never'
  },
  'net-loopback': {
    name: 'net-loopback', displayName: 'Loopback network',
    description: 'Make requests to loopback addresses only.',
    grantDoc: 'Grants loopback calls to URLs under the granted prefixes, capped per invocation.',
    riskClass: 'network', requiresApproval: 'once'
  },
  tools: {
    name: 'tools', displayName: 'Host tool whitelist',
    description: 'Call an explicit whitelist of host-provided tools.',
    grantDoc: 'Grants calls for exactly the listed host tool names.',
    riskClass: 'write', requiresApproval: 'once'
  },
  events: {
    name: 'events', displayName: 'Topic events',
    description: 'Publish and subscribe topics within granted patterns.',
    grantDoc: 'Grants publish patterns and delivery for subscribe patterns.',
    riskClass: 'write', requiresApproval: 'once'
  },
  'secrets-ref': {
    name: 'secrets-ref', displayName: 'Named secret refs',
    description: 'Resolve an explicit list of vault secret references.',
    grantDoc: 'Grants availability probes for exactly the listed refs; values never persist.',
    riskClass: 'write', requiresApproval: 'once'
  }
});

export const SCOPE_CLAMP_TABLE = Object.freeze({
  storage: { defaultMaxEntries: 1_000, maxMaxEntries: 50_000 },
  timer: { defaultMaxDelayMs: 5_000, maxMaxDelayMs: 60_000, defaultMaxPending: 4, maxMaxPending: 16 },
  'net-loopback': { defaultMaxRequests: 8, maxMaxRequests: 32 },
  events: { maxPatterns: 64 },
  tools: { maxTools: 64 },
  'secrets-ref': { maxRefs: 32 }
} as const);

export function narrowScope(request: CapabilityRequest): CapabilityScope {
  switch (request.capability) {
    case 'storage': {
      const clamp = SCOPE_CLAMP_TABLE.storage;
      const requested = request.maxEntries ?? clamp.defaultMaxEntries;
      return {
        capability: 'storage', namespace: request.namespace,
        maxEntries: Math.max(1, Math.min(Math.floor(requested), clamp.maxMaxEntries))
      };
    }
    case 'timer': {
      const clamp = SCOPE_CLAMP_TABLE.timer;
      return {
        capability: 'timer',
        maxDelayMs: Math.max(1, Math.min(Math.floor(request.maxDelayMs ?? clamp.defaultMaxDelayMs), clamp.maxMaxDelayMs)),
        maxPending: Math.max(1, Math.min(Math.floor(request.maxPending ?? clamp.defaultMaxPending), clamp.maxMaxPending))
      };
    }
    case 'net-loopback': {
      const clamp = SCOPE_CLAMP_TABLE['net-loopback'];
      return {
        capability: 'net-loopback',
        urlPrefixes: [...request.urlPrefixes],
        maxRequestsPerInvoke: Math.max(1, Math.min(Math.floor(request.maxRequestsPerInvoke ?? clamp.defaultMaxRequests), clamp.maxMaxRequests))
      };
    }
    case 'tools':
      return { capability: 'tools', allow: [...request.allow].slice(0, SCOPE_CLAMP_TABLE.tools.maxTools) };
    case 'events':
      return {
        capability: 'events',
        publish: [...request.publish].slice(0, SCOPE_CLAMP_TABLE.events.maxPatterns),
        subscribe: [...request.subscribe].slice(0, SCOPE_CLAMP_TABLE.events.maxPatterns)
      };
    case 'secrets-ref':
      return { capability: 'secrets-ref', refs: [...request.refs].slice(0, SCOPE_CLAMP_TABLE['secrets-ref'].maxRefs) };
  }
}

export function compareScopeToRequest(
  request: CapabilityRequest, scope: CapabilityScope
): { readonly verdict: 'exact' | 'narrowed' | 'broadened'; readonly detail: string } {
  if (request.capability !== scope.capability) {
    return { verdict: 'broadened', detail: `grant kind '${scope.capability}' does not match requested '${request.capability}'` };
  }
  switch (scope.capability) {
    case 'storage': {
      const req = request as Extract<CapabilityRequest, { capability: 'storage' }>;
      const reqMax = req.maxEntries ?? SCOPE_CLAMP_TABLE.storage.defaultMaxEntries;
      if (scope.namespace === req.namespace && scope.maxEntries === reqMax) {
        return { verdict: 'exact', detail: `namespace '${scope.namespace}' with ${scope.maxEntries} entries` };
      }
      const within = scope.namespace === req.namespace || req.namespace.startsWith(scope.namespace);
      if (within && scope.maxEntries <= reqMax) {
        return { verdict: 'narrowed', detail: `namespace '${scope.namespace}' within '${req.namespace}', ${scope.maxEntries} <= ${reqMax} entries` };
      }
      return { verdict: 'broadened', detail: `grant namespace '${scope.namespace}' is outside '${req.namespace}' or entries ${scope.maxEntries} > ${reqMax}` };
    }
    case 'timer': {
      const req = request as Extract<CapabilityRequest, { capability: 'timer' }>;
      const reqPending = req.maxPending ?? SCOPE_CLAMP_TABLE.timer.defaultMaxPending;
      const delayOk = scope.maxDelayMs <= req.maxDelayMs;
      const pendingOk = scope.maxPending <= reqPending;
      if (delayOk && pendingOk) {
        return scope.maxDelayMs === req.maxDelayMs && scope.maxPending === reqPending
          ? { verdict: 'exact', detail: `${scope.maxDelayMs}ms delays, ${scope.maxPending} pending` }
          : { verdict: 'narrowed', detail: `delays clamped to ${scope.maxDelayMs}ms, pending ${scope.maxPending}` };
      }
      return { verdict: 'broadened', detail: `grant allows ${scope.maxDelayMs}ms/${scope.maxPending} pending vs requested ${req.maxDelayMs}ms/${reqPending}` };
    }
    case 'net-loopback': {
      const req = request as Extract<CapabilityRequest, { capability: 'net-loopback' }>;
      const reqMax = req.maxRequestsPerInvoke ?? SCOPE_CLAMP_TABLE['net-loopback'].defaultMaxRequests;
      const prefixesOk = scope.urlPrefixes.every((prefix) => req.urlPrefixes.includes(prefix));
      const quotaOk = scope.maxRequestsPerInvoke <= reqMax;
      if (prefixesOk && quotaOk) {
        return scope.urlPrefixes.length === req.urlPrefixes.length && scope.maxRequestsPerInvoke === reqMax
          ? { verdict: 'exact', detail: `${scope.urlPrefixes.length} prefix(es), ${scope.maxRequestsPerInvoke} req/invoke` }
          : { verdict: 'narrowed', detail: `prefixes narrowed to ${scope.urlPrefixes.join(', ') || '(none)'}` };
      }
      return { verdict: 'broadened', detail: 'grant includes URL prefixes or quota beyond the request' };
    }
    case 'tools': {
      const req = request as Extract<CapabilityRequest, { capability: 'tools' }>;
      if (scope.allow.every((tool) => req.allow.includes(tool))) {
        return scope.allow.length === req.allow.length
          ? { verdict: 'exact', detail: `${scope.allow.length} host tool(s)` }
          : { verdict: 'narrowed', detail: `tool whitelist narrowed to: ${scope.allow.join(', ') || '(none)'}` };
      }
      return { verdict: 'broadened', detail: `grant whitelists tools outside the request: ${scope.allow.filter((t) => !req.allow.includes(t)).join(', ')}` };
    }
    case 'events': {
      const req = request as Extract<CapabilityRequest, { capability: 'events' }>;
      if (scope.publish.every((p) => req.publish.includes(p)) && scope.subscribe.every((p) => req.subscribe.includes(p))) {
        return scope.publish.length === req.publish.length && scope.subscribe.length === req.subscribe.length
          ? { verdict: 'exact', detail: `${scope.publish.length} publish + ${scope.subscribe.length} subscribe pattern(s)` }
          : { verdict: 'narrowed', detail: 'topics narrowed' };
      }
      return { verdict: 'broadened', detail: 'grant includes topic patterns outside the request' };
    }
    case 'secrets-ref': {
      const req = request as Extract<CapabilityRequest, { capability: 'secrets-ref' }>;
      if (scope.refs.every((ref) => req.refs.includes(ref))) {
        return scope.refs.length === req.refs.length
          ? { verdict: 'exact', detail: `${scope.refs.length} secret ref(s)` }
          : { verdict: 'narrowed', detail: `refs narrowed to ${scope.refs.length} of ${req.refs.length}` };
      }
      return { verdict: 'broadened', detail: `grant lists refs outside the request: ${scope.refs.filter((r) => !req.refs.includes(r)).join(', ')}` };
    }
  }
}

export interface GrantStorePort {
  listGrants(pluginId?: string): readonly CapabilityGrant[];
  insertGrant(grant: CapabilityGrant): void;
  updateGrantStatus(grantId: string, status: GrantStatus): void;
}

export function createMemoryGrantStore(): GrantStorePort {
  const grants: CapabilityGrant[] = [];
  return {
    listGrants(pluginId) {
      return grants.filter((grant) => pluginId === undefined || grant.pluginId === pluginId);
    },
    insertGrant(grant) { grants.push(grant); },
    updateGrantStatus(grantId, status) {
      const index = grants.findIndex((grant) => grant.id === grantId);
      if (index >= 0) grants[index] = { ...grants[index], status };
    }
  };
}

export interface GrantOptions {
  readonly grantedBy: string;
  readonly note?: string;
  readonly expiresAt?: number | null;
}

export interface PermissionReview {
  readonly pluginId: string;
  readonly checkedAt: number;
  readonly diffs: readonly CapabilityDiff[];
  readonly expiredGrantIds: readonly string[];
  readonly warnings: readonly string[];
  readonly summary: string;
}

export interface PermissionService {
  grant(pluginId: string, capability: CapabilityName, manifest: PluginManifest, options: GrantOptions): Result<CapabilityGrant, PluginFailure>;
  grantAllRequested(manifest: PluginManifest, options: GrantOptions): Result<readonly CapabilityGrant[], PluginFailure>;
  revoke(grantId: string): Result<CapabilityGrant, PluginFailure>;
  revokeAllFor(pluginId: string): readonly CapabilityGrant[];
  review(pluginId: string, manifest: PluginManifest | null): PermissionReview;
  activeGrants(pluginId: string): readonly CapabilityGrant[];
  byId(grantId: string): CapabilityGrant | null;
}

export function createPermissionService(deps: {
  readonly store: GrantStorePort;
  readonly now: () => number;
  readonly newId: (prefix: string) => string;
}): PermissionService {
  const { store, now, newId } = deps;

  const findRequest = (manifest: PluginManifest, capability: CapabilityName): CapabilityRequest | null =>
    manifest.capabilities.find((request) => request.capability === capability) ?? null;

  const sweepExpired = (): Set<string> => {
    const expired = new Set<string>();
    const time = now();
    for (const grant of store.listGrants()) {
      if (grant.status === 'active' && grant.expiresAt !== null && grant.expiresAt <= time) {
        store.updateGrantStatus(grant.id, 'expired');
        expired.add(grant.id);
      }
    }
    return expired;
  };

  const service: PermissionService = {
    grant(pluginId, capability, manifest, options) {
      if (!isValidPluginId(pluginId)) {
        return err(pluginError(PLUGIN_ERROR_CODES.manifestInvalid, `plugin id '${pluginId}' is not a valid slug`));
      }
      const request = findRequest(manifest, capability);
      if (request === null) {
        return err(pluginError(
          PLUGIN_ERROR_CODES.permissionMissing,
          `manifest does not request the '${capability}' capability — grants never exceed requests`
        ));
      }
      const grant: CapabilityGrant = {
        id: newId(pluginhostIdPrefix('grant')),
        pluginId,
        capability,
        scope: narrowScope(request),
        grantedAt: now(),
        expiresAt: options.expiresAt ?? null,
        status: 'active',
        grantedBy: options.grantedBy,
        note: options.note ?? null
      };
      store.insertGrant(grant);
      return ok(grant);
    },

    grantAllRequested(manifest, options) {
      const grants: CapabilityGrant[] = [];
      for (const request of manifest.capabilities) {
        const single = service.grant(manifest.id, request.capability, manifest, options);
        if (!single.ok) return single;
        grants.push(single.value);
      }
      return ok(grants);
    },

    revoke(grantId) {
      const grant = store.listGrants().find((item) => item.id === grantId);
      if (grant === undefined) {
        return err(pluginError(PLUGIN_ERROR_CODES.grantNotFound, `no grant with id '${grantId}'`));
      }
      if (grant.status === 'revoked') return ok(grant);
      store.updateGrantStatus(grantId, 'revoked');
      return ok({ ...grant, status: 'revoked' });
    },

    revokeAllFor(pluginId) {
      const revoked: CapabilityGrant[] = [];
      for (const grant of store.listGrants(pluginId)) {
        if (grant.status !== 'active') continue;
        store.updateGrantStatus(grant.id, 'revoked');
        revoked.push({ ...grant, status: 'revoked' });
      }
      return revoked;
    },

    review(pluginId, manifest) {
      const expired = sweepExpired();
      const grants = store.listGrants(pluginId);
      const active = grants.filter((grant) => grant.status === 'active');
      const diffs: CapabilityDiff[] = [];
      const warnings: string[] = [];
      const requested: CapabilityName[] = manifest !== null
        ? manifest.capabilities.map((request) => request.capability)
        : [...new Set(grants.map((grant) => grant.capability))];

      for (const capability of requested) {
        const request = manifest !== null ? findRequest(manifest, capability) : null;
        const grant = [...active].reverse().find((item) => item.capability === capability) ?? null;
        const historical = grants.filter((item) => item.capability === capability && item.status !== 'active');
        if (grant !== null && request !== null) {
          const comparison = compareScopeToRequest(request, grant.scope);
          if (comparison.verdict === 'broadened') warnings.push(`broadened grant for '${capability}': ${comparison.detail}`);
          diffs.push({ capability, verdict: comparison.verdict, requested: request, granted: grant, detail: comparison.detail });
          continue;
        }
        if (grant !== null && request === null) {
          diffs.push({
            capability, verdict: 'broadened', requested: null, granted: grant,
            detail: 'granted without a manifest request (stale grant after manifest change?)'
          });
          warnings.push(`grant for '${capability}' has no matching request — revoke or update the manifest`);
          continue;
        }
        const expiredGrant = historical.find((item) => expired.has(item.id) || item.status === 'expired');
        if (expiredGrant !== undefined) {
          diffs.push({ capability, verdict: 'expired', requested: request, granted: expiredGrant, detail: 'grant expired' });
          continue;
        }
        const revokedGrant = historical.find((item) => item.status === 'revoked');
        if (revokedGrant !== undefined) {
          diffs.push({ capability, verdict: 'revoked', requested: request, granted: revokedGrant, detail: 'grant was revoked' });
          continue;
        }
        diffs.push({
          capability, verdict: 'missing', requested: request, granted: null,
          detail: request === null ? 'no request and no grant' : 'requested but never granted'
        });
      }

      const blocked = diffs.filter((diff) => diff.verdict === 'missing' || diff.verdict === 'expired' || diff.verdict === 'revoked');
      const summary = manifest !== null
        ? `${diffs.length} requested capabilit${diffs.length === 1 ? 'y' : 'ies'}: ` +
          `${diffs.filter((d) => d.verdict === 'exact').length} exact, ` +
          `${diffs.filter((d) => d.verdict === 'narrowed').length} narrowed, ` +
          `${diffs.filter((d) => d.verdict === 'broadened').length} broadened, ` +
          `${blocked.length} not usable`
        : `${active.length} active grant(s) for '${pluginId}'`;
      return { pluginId, checkedAt: now(), diffs, expiredGrantIds: [...expired], warnings, summary };
    },

    activeGrants(pluginId) {
      sweepExpired();
      const time = now();
      return store.listGrants(pluginId).filter((grant) =>
        grant.status === 'active' && (grant.expiresAt === null || grant.expiresAt > time));
    },

    byId(grantId) {
      return store.listGrants().find((grant) => grant.id === grantId) ?? null;
    }
  };
  return service;
}

export function storageKeyAllowed(scope: Extract<CapabilityScope, { capability: 'storage' }>, key: string): boolean {
  return keyInNamespace(scope.namespace, key);
}

export function delayAllowed(scope: Extract<CapabilityScope, { capability: 'timer' }>, ms: number): boolean {
  return Number.isFinite(ms) && ms > 0 && ms <= scope.maxDelayMs;
}

export function loopbackUrlAllowed(scope: Extract<CapabilityScope, { capability: 'net-loopback' }>, url: string): boolean {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  if (!isLoopback || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return false;
  return prefixMatches(scope.urlPrefixes, url);
}

export function toolAllowed(scope: Extract<CapabilityScope, { capability: 'tools' }>, tool: string): boolean {
  return scope.allow.includes(tool);
}

export function publishAllowed(scope: Extract<CapabilityScope, { capability: 'events' }>, topic: string): boolean {
  return scope.publish.some((pattern) => topicMatches(pattern, topic));
}

export function subscribeAllowed(scope: Extract<CapabilityScope, { capability: 'events' }>, topic: string): boolean {
  return scope.subscribe.some((pattern) => topicMatches(pattern, topic));
}

export function secretAllowed(scope: Extract<CapabilityScope, { capability: 'secrets-ref' }>, ref: string): boolean {
  return scope.refs.includes(ref);
}

export function verdictWorst(a: GrantVerdict, b: GrantVerdict): GrantVerdict {
  const rank: Readonly<Record<GrantVerdict, number>> = Object.freeze({
    broadened: 0, missing: 1, expired: 2, revoked: 3, narrowed: 4, exact: 5
  });
  return rank[a] <= rank[b] ? a : b;
}

export const ALL_GRANT_VERDICTS: readonly GrantVerdict[] = GRANT_VERDICTS;
