/**
 * Policy DSL (nomos-style): declarative allow/deny/requires-approval rules
 * over scoped actions, validated by Zod. Documents are YAML or JSON
 * (YAML subset via the local parser); every rule carries an id, a scope
 * selector, an effect, and optional rate/budget constraints.
 */
import { z } from 'zod';
import { PolicySyntaxError } from '../errors.js';
import { parsePolicyDocument as parseDoc } from './yaml.js';

/** Scope selector: which actions a rule applies to. */
export const ScopeSelectorSchema = z.object({
  /** Action kinds (omit = all). */
  kinds: z.array(z.enum(['tool-call', 'patch-apply', 'command', 'network', 'policy-update', 'skill-promote', 'variant-promote', 'other'])).optional(),
  /** Tool/action name patterns (glob with `*`). */
  names: z.array(z.string()).optional(),
  /** Filesystem paths this rule governs (prefix match, sandbox-relative). */
  paths: z.array(z.string()).optional(),
  /** Network hosts/patterns (e.g. '*.internal', 'api.openai.com'). */
  hosts: z.array(z.string()).optional(),
  /** Spend limit (per call) in budget units. */
  maxSpendPerCall: z.number().positive().optional(),
});
export type ScopeSelector = z.infer<typeof ScopeSelectorSchema>;

/** Rule effect. */
export const EffectSchema = z.enum(['allow', 'deny', 'requires-approval']);
export type Effect = z.infer<typeof EffectSchema>;

export const PolicyRuleSchema = z.object({
  id: z.string().min(1).regex(/^[a-z0-9][a-z0-9._-]*$/i, 'rule ids must be word-like'),
  description: z.string().max(1000).default(''),
  effect: EffectSchema,
  scope: ScopeSelectorSchema,
  /** Rate limit: max N calls per windowMs (governance). */
  rate: z.object({ maxCalls: z.number().int().positive(), windowMs: z.number().int().positive() }).optional(),
  /** Budget: max cumulative spend in windowMs. */
  budget: z.object({ maxSpend: z.number().positive(), windowMs: z.number().int().positive() }).optional(),
  /** Minimum approver count when effect is requires-approval. */
  quorum: z.number().int().positive().optional(),
  /** Priority: higher evaluated first; deny beats allow at equal priority. */
  priority: z.number().int().default(0),
  /** Minimum risk level the rule accepts without escalation. */
  maxRisk: z.enum(['low', 'medium', 'high', 'critical']).optional(),
});
export type PolicyRule = z.infer<typeof PolicyRuleSchema>;

export const PolicyDocumentSchema = z.object({
  policyId: z.string().min(1),
  version: z.number().int().positive(),
  /** Default effect when no rule matches (nomos: deny by default). */
  defaultEffect: EffectSchema.default('deny'),
  rules: z.array(PolicyRuleSchema).min(1),
});
export type PolicyDocument = z.infer<typeof PolicyDocumentSchema>;

/** Parse + validate a policy document from YAML/JSON text. */
export function parsePolicyDocument(text: string): PolicyDocument {
  let raw: unknown;
  try {
    raw = parseDoc(text);
  } catch (e) {
    throw new PolicySyntaxError(`policy document failed to parse: ${e instanceof Error ? e.message : String(e)}`, {});
  }
  const result = PolicyDocumentSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((iss) => `${iss.path.join('.')}: ${iss.message}`).join('; ');
    throw new PolicySyntaxError(`policy document failed schema validation: ${issues}`, { issues: result.error.issues.length });
  }
  validateRuleIdsUnique(result.data);
  return result.data;
}

/** Rule ids must be unique — duplicate ids make decisions unexplainable. */
function validateRuleIdsUnique(doc: PolicyDocument): void {
  const seen = new Set<string>();
  for (const rule of doc.rules) {
    if (seen.has(rule.id)) throw new PolicySyntaxError(`duplicate rule id '${rule.id}'`, { ruleId: rule.id });
    seen.add(rule.id);
  }
}

/** Glob match (`*` wildcard only, full match). */
export function globMatch(pattern: string, value: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(value);
}

/**
 * Does a rule's scope selector apply to the given action? Pure predicate —
 * unit tested directly. All specified dimensions must match.
 */
export function scopeApplies(scope: ScopeSelector, action: {
  kind: string;
  name: string;
  paths?: string[];
  hosts?: string[];
  spend?: number;
}): boolean {
  if (scope.kinds && !(scope.kinds as readonly string[]).includes(action.kind)) return false;
  if (scope.names && !scope.names.some((p) => globMatch(p, action.name))) return false;
  if (scope.paths) {
    const paths = action.paths ?? [];
    if (!scope.paths.some((p) => paths.some((a) => a === p || a.startsWith(p.endsWith('/') ? p : p + '/')))) return false;
  }
  if (scope.hosts) {
    const hosts = action.hosts ?? [];
    if (!scope.hosts.some((p) => hosts.some((h) => globMatch(p, h)))) return false;
  }
  if (scope.maxSpendPerCall !== undefined) {
    const spend = action.spend ?? 0;
    if (spend > scope.maxSpendPerCall) return false;
  }
  return true;
}

const RISK_ORDER = { low: 0, medium: 1, high: 2, critical: 3 } as const;

/** Risk-level comparison: does action risk exceed the rule's maxRisk? */
export function riskExceeds(risk: keyof typeof RISK_ORDER, maxRisk: keyof typeof RISK_ORDER | undefined): boolean {
  if (!maxRisk) return false;
  return RISK_ORDER[risk] > RISK_ORDER[maxRisk];
}

export { RISK_ORDER };
