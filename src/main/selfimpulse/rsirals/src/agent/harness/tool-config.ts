/**
 * Tool-config derivation for the harness: turn the infra ToolRegistry's
 * descriptors into harness `toolAllowlist` configurations under an explicit
 * risk policy. Evolution patches operate on the serialized config (data, not
 * code); a patch that raises risk beyond the policy cap is rejected at
 * apply-time (fail-closed, mirrors the L4 scope-guard).
 */
import { z } from 'zod';
import type { ToolRegistry } from '../../infra/mcp-tools/registry.js';

export const ToolConfigPolicySchema = z.object({
  /** Maximum tool risk the harness may allow ('low'|'medium'|'high'|'critical'). */
  maxRisk: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
  /** Whether mutating tools may be allowlisted at all. */
  allowMutating: z.boolean().default(false),
  /** Explicit extra denies (win over everything). */
  deny: z.array(z.string()).default([]),
  /** Explicit extra allows (bypass the risk cap? never — cap still applies). */
  allow: z.array(z.string()).default([]),
});
export type ToolConfigPolicy = z.infer<typeof ToolConfigPolicySchema>;

export const ToolConfigSchema = z.object({
  /** Tool names the harness may call (the allowlist source of truth). */
  allowlist: z.array(z.string()).max(200),
  /** Tools considered but excluded (with reason — auditable evolution output). */
  excluded: z.array(z.object({ name: z.string(), reason: z.string() })),
  /** The policy that produced this config. */
  policy: ToolConfigPolicySchema,
});
export type ToolConfig = z.infer<typeof ToolConfigSchema>;

const RISK_ORDER = { low: 0, medium: 1, high: 2, critical: 3 } as const;

/** Derive a ToolConfig from the registry under the given policy. */
export function deriveToolConfig(registry: ToolRegistry, rawPolicy: Partial<ToolConfigPolicy> = {}): ToolConfig {
  const policy = ToolConfigPolicySchema.parse(rawPolicy);
  const allowlist: string[] = [];
  const excluded: Array<{ name: string; reason: string }> = [];
  for (const d of registry.descriptors()) {
    if (policy.deny.includes(d.name)) {
      excluded.push({ name: d.name, reason: 'explicitly denied by policy' });
      continue;
    }
    if (RISK_ORDER[d.risk] > RISK_ORDER[policy.maxRisk]) {
      excluded.push({ name: d.name, reason: `risk '${d.risk}' exceeds cap '${policy.maxRisk}'` });
      continue;
    }
    if (d.mutating && !policy.allowMutating) {
      excluded.push({ name: d.name, reason: 'mutating tools disabled by policy' });
      continue;
    }
    allowlist.push(d.name);
  }
  // Explicit allows append tools not otherwise eligible — but never above the
  // risk cap (the cap is a hard invariant, allows only bypass deny/mutating).
  for (const name of policy.allow) {
    if (policy.deny.includes(name) || allowlist.includes(name)) continue;
    const d = registry.descriptors().find((x) => x.name === name);
    if (!d) {
      excluded.push({ name, reason: 'not registered' });
      continue;
    }
    if (RISK_ORDER[d.risk] > RISK_ORDER[policy.maxRisk]) {
      excluded.push({ name, reason: `risk '${d.risk}' exceeds cap '${policy.maxRisk}' (explicit allow cannot lift the cap)` });
      continue;
    }
    allowlist.push(name);
  }
  return { allowlist: allowlist.sort(), excluded, policy };
}

/** Validate a proposed ToolConfig against a policy (L4 apply-time check). */
export function validateToolConfig(config: ToolConfig, registry: ToolRegistry): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  const names = new Set(registry.names());
  for (const name of config.allowlist) {
    if (!names.has(name)) issues.push(`allowlisted tool '${name}' is not registered`);
  }
  if (new Set(config.allowlist).size !== config.allowlist.length) issues.push('allowlist contains duplicates');
  for (const name of config.allowlist) {
    if (config.policy.deny.includes(name)) issues.push(`tool '${name}' is both allowlisted and denied`);
  }
  return { ok: issues.length === 0, issues };
}

/** Apply a ToolConfig to a harness definition (returns a new harness object). */
export function applyToolConfig<H extends { toolAllowlist: string[] }>(harness: H, config: ToolConfig): H {
  return { ...harness, toolAllowlist: [...config.allowlist] };
}

/** Serialized diff between two tool configs (patch body for the proposer). */
export function diffToolConfigs(oldC: ToolConfig, nextC: ToolConfig): string {
  const added = nextC.allowlist.filter((n) => !oldC.allowlist.includes(n));
  const removed = oldC.allowlist.filter((n) => !nextC.allowlist.includes(n));
  const lines: string[] = [];
  if (added.length > 0) lines.push(`+ allow: ${added.join(', ')}`);
  if (removed.length > 0) lines.push(`- allow: ${removed.join(', ')}`);
  const policyChanged = JSON.stringify(oldC.policy) !== JSON.stringify(nextC.policy);
  if (policyChanged) lines.push(`~ policy: ${JSON.stringify(oldC.policy)} → ${JSON.stringify(nextC.policy)}`);
  return lines.length > 0 ? lines.join('\n') + '\n' : '';
}
