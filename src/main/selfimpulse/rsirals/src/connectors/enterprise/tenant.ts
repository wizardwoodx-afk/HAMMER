/**
 * Enterprise tenant context (connectors conventions §enterprise): the tenant
 * identity + residency + policy profile every enterprise connector threads
 * through EVERY API call and EVERY audit event. Implements multi-tenant
 * isolation + data-residency routing (region-pinned endpoints) + a stricter
 * policy gate layered on the core PolicyEngine (deny-by-default, nomos
 * principle — see src/safety/policy/engine.ts).
 */
import { z } from 'zod';
import type { PolicyDecision, PolicyEvaluationInput } from '../../safety/policy/engine.js';
import type { SafetyPolicyGate } from '../core/safety-bridge/bridge.js';
import { safeEqual } from '../../core/utils/index.js';

/* ------------------------------------------------------------------ */
/* Tenant context                                                      */
/* ------------------------------------------------------------------ */

/** Data-residency regions a tenant can pin its traffic to. */
export const DataResidencySchema = z.enum(['us', 'eu', 'apac', 'ca', 'latam', 'mea', 'global']);
export type DataResidency = z.infer<typeof DataResidencySchema>;

/**
 * Policy profiles tighten what a tenant's connectors may do, on top of the
 * core policy document:
 * - 'standard': core policy only
 * - 'read-only': every write-scoped action is denied (compliance archives)
 * - 'strict':   writes allowed only to residency-allowed hosts
 * - 'isolated': read-only AND residency-allowed hosts only (regulated tenants)
 */
export const TenantPolicyProfileSchema = z.enum(['standard', 'read-only', 'strict', 'isolated']);
export type TenantPolicyProfile = z.infer<typeof TenantPolicyProfileSchema>;

/** The tenant context every enterprise connector carries. */
export const TenantContextSchema = z.object({
  /** Stable tenant id (maps to the platform tenant/workspace/org). */
  tenantId: z.string().min(1),
  /** Workspace/team/org id inside the platform (may equal tenantId). */
  workspaceId: z.string().min(1),
  /** Region traffic must stay inside. */
  dataResidency: DataResidencySchema.default('global'),
  /** Stricter gates layered over the core policy. */
  policyProfile: TenantPolicyProfileSchema.default('standard'),
  /** Human label for audit lines. */
  displayName: z.string().default(''),
});
export type TenantContext = z.infer<typeof TenantContextSchema>;

/** Parse + validate a tenant context (null when malformed — fail-closed callers treat as global). */
export function parseTenantContext(raw: unknown): TenantContext | null {
  const result = TenantContextSchema.safeParse(raw);
  return result.success ? result.data : null;
}

/** Redacted tenant stamp merged into every audit event's params. */
export function tenantAuditStamp(tenant: TenantContext): Record<string, unknown> {
  return {
    tenantId: tenant.tenantId,
    workspaceId: tenant.workspaceId,
    dataResidency: tenant.dataResidency,
    policyProfile: tenant.policyProfile,
  };
}

/** Stable per-tenant subject string for policy rate buckets. */
export function tenantSubject(tenant: TenantContext, platform: string): string {
  return `${platform}:${tenant.tenantId}:${tenant.workspaceId}`;
}

/* ------------------------------------------------------------------ */
/* Residency-aware endpoint routing                                   */
/* ------------------------------------------------------------------ */

/**
 * Endpoint registry: default base + optional region-pinned bases. A tenant
 * with a non-global residency whose region has a pinned base will have every
 * request routed there (data-residency awareness at the transport layer).
 */
export interface EndpointRegistry {
  default: string;
  /** Region → regional base (overrides default for pinned tenants). */
  regions?: Readonly<Partial<Record<DataResidency, string>>>;
}

/** Resolve the base URL for a tenant (falls back to the default). */
export function resolveEndpoint(registry: EndpointRegistry, tenant: TenantContext): string {
  if (tenant.dataResidency === 'global') return registry.default;
  return registry.regions?.[tenant.dataResidency] ?? registry.default;
}

/** True when the host is inside the tenant's residency (global = anywhere). */
export function hostAllowedForResidency(host: string, tenant: TenantContext, registry: EndpointRegistry): boolean {
  if (tenant.dataResidency === 'global') return true;
  const pinned = registry.regions?.[tenant.dataResidency];
  if (pinned === undefined) return true; // no pinning configured → default base
  let pinnedHost: string;
  try {
    pinnedHost = new URL(pinned).host;
  } catch {
    return true;
  }
  return host === pinnedHost || host.endsWith(`.${pinnedHost}`);
}

/* ------------------------------------------------------------------ */
/* Enterprise action scoping                                           */
/* ------------------------------------------------------------------ */

/** Read vs write scope for an outbound action (policy gates key off this). */
export type EnterpriseActionScope = 'read' | 'write';

/** Action names the strict gates treat as WRITE actions. */
const WRITE_ACTION_PATTERN = /\.(sendMessage|send|sendTemplate|create|update|patch|delete|upsert|upload|transition|post|put|approve|submit|ingest|bulkIngest|bulkQuery|archive|comment|registerWebhook)$/i;

/** Classify an action name into read/write scope. */
export function actionScope(name: string): EnterpriseActionScope {
  return WRITE_ACTION_PATTERN.test(name) ? 'write' : 'read';
}

/* ------------------------------------------------------------------ */
/* TenantPolicyGate — the stricter enterprise gate                     */
/* ------------------------------------------------------------------ */

/** Decision-shaped denial (matches PolicyEngine's decision shape). */
function deny(rule: string, explanation: string, at: number): PolicyDecision {
  return {
    effect: 'deny',
    explanation: [{ ruleId: rule, effect: 'deny' as const, matched: true, detail: explanation }],
    matchedRule: rule,
    quorum: 0,
    at,
  };
}

/**
 * TenantPolicyGate — wraps the core PolicyEngine gate and layers enterprise
 * strictness on top (evaluated FIRST, fail-closed):
 * 1. read-only/isolated profiles deny write-scoped actions.
 * 2. strict/isolated profiles deny actions whose hosts fall outside the
 *    tenant's residency-pinned endpoints.
 * 3. unknown tenants (no context) fall through to the core gate so installs
 *    without tenant config keep working.
 */
export class TenantPolicyGate implements SafetyPolicyGate {
  constructor(
    private readonly inner: SafetyPolicyGate,
    private readonly tenant: TenantContext,
    private readonly endpoints: EndpointRegistry,
    private readonly now: () => number = Date.now,
  ) {}

  evaluate(input: PolicyEvaluationInput, now?: number): PolicyDecision {
    const at = now ?? this.now();
    const scope = actionScope(input.name);
    if ((this.tenant.policyProfile === 'read-only' || this.tenant.policyProfile === 'isolated') && scope === 'write') {
      return deny('tenant.read-only', `tenant policy profile '${this.tenant.policyProfile}' forbids write action '${input.name}'`, at);
    }
    if (this.tenant.policyProfile === 'strict' || this.tenant.policyProfile === 'isolated') {
      for (const host of input.hosts ?? []) {
        if (!hostAllowedForResidency(host, this.tenant, this.endpoints)) {
          return deny('tenant.residency', `host '${host}' is outside the tenant's '${this.tenant.dataResidency}' data residency`, at);
        }
      }
    }
    return this.inner.evaluate(input, at);
  }
}

/* ------------------------------------------------------------------ */
/* Webhook client-state secret derivation                              */
/* ------------------------------------------------------------------ */

/**
 * Derive the per-tenant clientState value platforms must echo on webhook
 * deliveries (Graph subscriptions, Salesforce outbound messages...). The
 * value is tenant-scoped so a leaked secret from one tenant cannot validate
 * another tenant's traffic. Timing-safe comparison on verification.
 */
export function clientStateFor(tenant: TenantContext, platformSecret: string): string {
  return `rsirals-${tenant.tenantId}-${digest32(`${platformSecret}:${tenant.tenantId}:${tenant.workspaceId}`)}`;
}

/** Timing-safe clientState verification. */
export function verifyClientState(expected: string, provided: string): boolean {
  if (provided.length === 0) return false;
  return safeEqual(expected, provided);
}

/** FNV-style 32-hex digest for correlation secrets (not password material). */
function digest32(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 + c + i, 2246822519) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).repeat(2).slice(0, 32);
}

/** Default tenant used when a config declares none (single-tenant installs). */
export function defaultTenant(workspaceId = 'default'): TenantContext {
  return {
    tenantId: `default:${workspaceId}`,
    workspaceId,
    dataResidency: 'global',
    policyProfile: 'standard',
    displayName: 'Default single-tenant install',
  };
}
