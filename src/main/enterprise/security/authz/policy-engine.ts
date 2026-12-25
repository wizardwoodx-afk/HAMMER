/**
 * SelfImpulse Enterprise Agent Platform
 * src/security/authz/policy-engine.ts
 *
 * Query-time, field-level RBAC/ABAC policy engine.
 *
 * The anti-pattern this eliminates: flattening company data into one
 * shared index and filtering at OUTPUT time (agent already saw the data).
 * SelfImpulse enforces access control at QUERY time, down to object,
 * row and field level, so agents only ever RETRIEVE what the calling
 * user is authorized to see. Permissions are scoped per TOOL, not just
 * per agent.
 *
 * Decision inputs:
 *   - principal (identity, groups, attributes)
 *   - action (tool id, operation: read/write/execute)
 *   - resource (connector, entity type, record fields)
 *   - environment (tenant, time, residency, device posture)
 *
 * Policy model (evaluated most-specific-last):
 *   Role rules:      principal.groups INTERSECT policy.roles
 *   Attribute rules: ABAC expression over principal + resource + env
 *   Deny overrides allow; obligations ride along on allow.
 *
 * Row-level filtering compiles to a predicate applied INSIDE the
 * connector query, and field-level projection to an allowlist applied
 * BEFORE results are returned to the agent.
 */

import { createHash } from 'node:crypto';
import type { HumanPrincipal, PolicyDecision, PolicyEffect, DataClass } from '../../core/types.js';

// ---------------------------------------------------------------------------
// Policy model
// ---------------------------------------------------------------------------

export type PolicyAction = 'read' | 'write' | 'create' | 'delete' | 'execute' | 'export' | '*';

export interface PolicyRule {
  ruleId: string;
  description: string;
  effect: PolicyEffect;
  /** Tool ids this rule covers ('*' = all). */
  tools: readonly string[];
  /** Operations covered. */
  actions: readonly PolicyAction[];
  /** Role names (RBAC dimension). */
  roles: readonly string[];
  /** ABAC expression (evaluated against principal/resource/env). */
  condition?: string;
  /** Field projection granted (null = all fields). */
  allowedFields: readonly string[] | null;
  /** Row filter expression compiled into the query. */
  rowFilter?: string;
  /** Data classes this rule grants access to. */
  dataClasses: readonly DataClass[];
  /** Obligations: 'mask-fields:a,b', 'require-approval:high', 'log-every-call'. */
  obligations: readonly string[];
  /** Priority: higher wins on conflicts; deny always beats allow. */
  priority: number;
  enabled: boolean;
}

export interface ResourceContext {
  connector: string;
  entity: string;
  record?: Readonly<Record<string, unknown>>;
  dataClass: DataClass;
  residency: string;
}

export interface EnvironmentContext {
  tenantId: string;
  nowMs: number;
  residencyRegion: string;
  channel: 'web' | 'api' | 'proactive' | 'a2a-inbound';
  agentTier: 'main' | 'sub';
}

export interface AuthorizationRequest {
  principal: HumanPrincipal;
  toolId: string;
  action: PolicyAction;
  resource: ResourceContext;
  environment: EnvironmentContext;
}

// ---------------------------------------------------------------------------
// ABAC expression evaluation — a tiny, safe, non-Turing-complete evaluator.
// Grammar:  expr := term (('and'|'or') term)*
//           term := 'not' term | '(' expr ')' | comparison
//           comparison := path op value
//           path := 'principal.x' | 'resource.x' | 'env.x'
//           op := '==' | '!=' | 'in' | 'contains' | 'startsWith' | 'matches'
// No function calls, no assignments, no loops — injection-proof by design.
// ---------------------------------------------------------------------------

type Token = { type: 'path' | 'literal' | 'op' | 'lp' | 'rp' | 'and' | 'or' | 'not'; value: string };

function tokenizeCondition(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === ' ') { i += 1; continue; }
    if (ch === '(') { tokens.push({ type: 'lp', value: '(' }); i += 1; continue; }
    if (ch === ')') { tokens.push({ type: 'rp', value: ')' }); i += 1; continue; }
    const rest = input.slice(i);
    if (rest.startsWith('==')) { tokens.push({ type: 'op', value: '==' }); i += 2; continue; }
    if (rest.startsWith('!=')) { tokens.push({ type: 'op', value: '!=' }); i += 2; continue; }
    const wordMatch = rest.match(/^[A-Za-z_.][A-Za-z0-9_.\-]*/);
    if (wordMatch) {
      const word = wordMatch[0];
      if (word === 'and') tokens.push({ type: 'and', value: 'and' });
      else if (word === 'or') tokens.push({ type: 'or', value: 'or' });
      else if (word === 'not') tokens.push({ type: 'not', value: 'not' });
      else if (word === 'in' || word === 'contains' || word === 'startsWith' || word === 'matches') {
        tokens.push({ type: 'op', value: word });
      } else if (word.startsWith('principal.') || word.startsWith('resource.') || word.startsWith('env.')) {
        tokens.push({ type: 'path', value: word });
      } else {
        tokens.push({ type: 'literal', value: word });
      }
      i += word.length;
      continue;
    }
    const strMatch = rest.match(/^'[^']*'/);
    if (strMatch) {
      tokens.push({ type: 'literal', value: strMatch[0].slice(1, -1) });
      i += strMatch[0].length;
      continue;
    }
    throw new Error(`Policy condition tokenizer failed at: ${rest.slice(0, 20)}`);
  }
  return tokens;
}

/**
 * Evaluate an ABAC condition against principal/resource/env.
 * Throws on malformed conditions — a broken policy fails CLOSED.
 */
export function evaluateCondition(
  condition: string,
  principal: HumanPrincipal,
  resource: ResourceContext,
  env: EnvironmentContext,
): boolean {
  const tokens = tokenizeCondition(condition);
  let pos = 0;
  const peek = (): Token | undefined => tokens[pos];

  function parseExpr(): boolean {
    let left = parseTerm();
    while (peek()?.type === 'or') {
      pos += 1;
      const right = parseTerm();
      left = left || right;
    }
    return left;
  }

  function parseTerm(): boolean {
    let left = parseFactor();
    while (peek()?.type === 'and') {
      pos += 1;
      const right = parseFactor();
      left = left && right;
    }
    return left;
  }

  function parseFactor(): boolean {
    const tok = peek();
    if (tok?.type === 'not') {
      pos += 1;
      return !parseFactor();
    }
    if (tok?.type === 'lp') {
      pos += 1;
      const value = parseExpr();
      if (peek()?.type !== 'rp') throw new Error('Missing ) in condition');
      pos += 1;
      return value;
    }
    return parseComparison();
  }

  function resolvePath(path: string): unknown {
    if (path.startsWith('principal.')) return deepGet(principal, path.slice('principal.'.length));
    if (path.startsWith('resource.')) return deepGet(resource, path.slice('resource.'.length));
    if (path.startsWith('env.')) return deepGet(env, path.slice('env.'.length));
    throw new Error(`Unknown path root: ${path}`);
  }

  function parseComparison(): boolean {
    const leftTok = peek();
    if (!leftTok) throw new Error('Unexpected end of condition');
    pos += 1;
    const left = leftTok.type === 'path' ? resolvePath(leftTok.value) : leftTok.value;
    const opTok = peek();
    if (opTok?.type !== 'op') throw new Error(`Expected operator after ${leftTok.value}`);
    pos += 1;
    const rightTok = peek();
    if (!rightTok) throw new Error('Missing right-hand side');
    pos += 1;
    const right = rightTok.type === 'path' ? resolvePath(rightTok.value) : rightTok.value;
    return compare(left, opTok.value, right);
  }

  function compare(left: unknown, op: string, right: unknown): boolean {
    switch (op) {
      case '==': return String(left) === String(right);
      case '!=': return String(left) !== String(right);
      case 'in': {
        if (Array.isArray(left)) return left.map(String).includes(String(right));
        if (Array.isArray(right)) return right.map(String).includes(String(left));
        return false;
      }
      case 'contains': return String(left).includes(String(right));
      case 'startsWith': return String(left).startsWith(String(right));
      case 'matches': {
        try {
          return new RegExp(String(right)).test(String(left));
        } catch {
          return false;
        }
      }
      default:
        throw new Error(`Unknown operator: ${op}`);
    }
  }

  const result = parseExpr();
  if (pos !== tokens.length) throw new Error('Trailing tokens in condition');
  return result;
}

function deepGet(obj: unknown, path: string): unknown {
  let current: unknown = obj;
  for (const part of path.split('.')) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

export class PolicyEngine {
  private readonly rules: PolicyRule[] = [];

  /** Install a rule set. Replaces any rule with the same id. */
  install(rule: PolicyRule): void {
    const existing = this.rules.findIndex((r) => r.ruleId === rule.ruleId);
    if (existing >= 0) this.rules[existing] = rule;
    else this.rules.push(rule);
  }

  installAll(rules: readonly PolicyRule[]): void {
    for (const rule of rules) this.install(rule);
  }

  /** Evaluate an authorization request. Deny by default. */
  decide(req: AuthorizationRequest): PolicyDecision {
    if (req.principal.tenantId !== req.environment.tenantId) {
      return this.deny(req, 'tenant-isolation', 'principal tenant does not match environment tenant');
    }
    const matched = this.matchingRules(req);
    if (matched.length === 0) {
      return this.deny(req, 'no-matching-policy', 'no policy grants this tool/action for this principal');
    }
    // Deny wins regardless of priority.
    const explicitDeny = matched.find((r) => r.effect === 'deny');
    if (explicitDeny) {
      return this.deny(req, explicitDeny.ruleId, `explicit deny: ${explicitDeny.description}`);
    }
    // Highest-priority allow(-with-obligations).
    const sorted = [...matched].sort((a, b) => b.priority - a.priority);
    const winner = sorted[0];
    const obligations = sorted.flatMap((r) => r.obligations);
    const allowedFields = unionFields(sorted.filter((r) => r.effect !== 'deny'));
    return {
      decisionId: 'pd_' + createHash('sha256').update(JSON.stringify([winner.ruleId, req.principal.subjectId, req.toolId, req.environment.nowMs])).digest('hex').slice(0, 16),
      effect: obligations.length > 0 ? 'allow-with-obligations' : 'allow',
      matchedPolicyIds: sorted.map((r) => r.ruleId),
      obligations: dedupe(obligations),
      allowedFields,
      rowFilter: winner.rowFilter ?? null,
      decidedAtMs: req.environment.nowMs,
      explanation: `allowed by ${sorted.map((r) => r.ruleId).join(', ')}; fields=${allowedFields ? allowedFields.join('|') : 'ALL'}; rowFilter=${winner.rowFilter ?? 'none'}`,
    };
  }

  /**
   * Apply field-level projection to a record per decision. This runs at
   * QUERY time inside the connector — the agent never receives denied
   * fields, not even transiently.
   */
  projectRecord(decision: PolicyDecision, record: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    if (decision.effect === 'deny') return {};
    if (decision.allowedFields === null) return record;
    const out: Record<string, unknown> = {};
    for (const field of decision.allowedFields) {
      if (field in record) out[field] = record[field];
    }
    return out;
  }

  /**
   * Apply row-level filtering to a record set per decision.
   * Returns only rows whose attributes satisfy the row filter.
   */
  filterRows(decision: PolicyDecision, rows: readonly Record<string, unknown>[], principal: HumanPrincipal, env: EnvironmentContext): readonly Record<string, unknown>[] {
    if (decision.effect === 'deny' || !decision.rowFilter) return decision.effect === 'deny' ? [] : rows;
    const resourceBase = { connector: '', entity: '', dataClass: 'internal' as DataClass, residency: env.residencyRegion };
    return rows.filter((row) => {
      const resource: ResourceContext = { ...resourceBase, record: row };
      try {
        return evaluateCondition(decision.rowFilter as string, principal, resource, env);
      } catch {
        return false; // fail closed on bad filter
      }
    });
  }

  /** Extract obligation list for tool gating ('mask-fields:iban' -> ['iban']). */
  parseFieldMaskObligation(decision: PolicyDecision): readonly string[] {
    const out: string[] = [];
    for (const obligation of decision.obligations) {
      if (obligation.startsWith('mask-fields:')) {
        out.push(...obligation.slice('mask-fields:'.length).split(',').filter(Boolean));
      }
    }
    return out;
  }

  /** Extract required approval tier, if any. */
  requiredApprovalTier(decision: PolicyDecision): 'none' | 'low' | 'medium' | 'high' | 'critical' {
    for (const obligation of decision.obligations) {
      if (obligation.startsWith('require-approval:')) {
        const tier = obligation.slice('require-approval:'.length);
        if (tier === 'low' || tier === 'medium' || tier === 'high' || tier === 'critical') return tier;
      }
    }
    return 'none';
  }

  private matchingRules(req: AuthorizationRequest): readonly PolicyRule[] {
    const out: PolicyRule[] = [];
    for (const rule of this.rules) {
      if (!rule.enabled) continue;
      if (!matchesTool(rule, req.toolId)) continue;
      if (!rule.actions.includes(req.action) && !rule.actions.includes('*')) continue;
      if (rule.roles.length > 0 && !rule.roles.some((role) => req.principal.groups.includes(role))) continue;
      if (rule.dataClasses.length > 0 && !rule.dataClasses.includes(req.resource.dataClass)) continue;
      if (rule.condition) {
        try {
          if (!evaluateCondition(rule.condition, req.principal, req.resource, req.environment)) continue;
        } catch {
          continue; // malformed condition never grants
        }
      }
      out.push(rule);
    }
    return out;
  }

  private deny(req: AuthorizationRequest, code: string, detail: string): PolicyDecision {
    return {
      decisionId: 'pd_deny_' + createHash('sha256').update(code + req.toolId + req.principal.subjectId).digest('hex').slice(0, 12),
      effect: 'deny',
      matchedPolicyIds: [code],
      obligations: [],
      allowedFields: [],
      rowFilter: null,
      decidedAtMs: req.environment.nowMs,
      explanation: detail,
    };
  }
}

function matchesTool(rule: PolicyRule, toolId: string): boolean {
  if (rule.tools.includes('*')) return true;
  for (const pattern of rule.tools) {
    if (pattern.endsWith('.*')) {
      const prefix = pattern.slice(0, -2);
      if (toolId.startsWith(prefix + '.')) return true;
    } else if (pattern === toolId) {
      return true;
    }
  }
  return false;
}

function unionFields(rules: readonly PolicyRule[]): readonly string[] | null {
  let union: string[] | null = null;
  for (const rule of rules) {
    if (rule.allowedFields === null) {
      union = null;
      break;
    }
    union = union === null ? [...rule.allowedFields] : [...union, ...rule.allowedFields];
  }
  return union === null ? null : dedupe(union);
}

function dedupe(items: readonly string[]): string[] {
  return [...new Set(items)];
}

// ---------------------------------------------------------------------------
// Baseline enterprise policy pack
// ---------------------------------------------------------------------------

/**
 * Starter policy pack covering the enterprise baseline: finance data for
 * finance roles, PHI only for care teams + masking, admin tools gated by
 * approval, tenant isolation everywhere.
 */
export const BASELINE_POLICY_PACK: readonly PolicyRule[] = [
  {
    ruleId: 'baseline.read.public',
    description: 'Any authenticated principal may read public data',
    effect: 'allow',
    tools: ['*'],
    actions: ['read'],
    roles: [],
    allowedFields: null,
    dataClasses: ['public', 'internal'],
    obligations: ['log-every-call'],
    priority: 10,
    enabled: true,
  },
  {
    ruleId: 'baseline.deny.credentials',
    description: 'No agent may ever read raw credential material',
    effect: 'deny',
    tools: ['*'],
    actions: ['read', 'write', 'create', 'delete', 'export'],
    roles: [],
    allowedFields: [],
    dataClasses: ['credentials'],
    obligations: [],
    priority: 1000,
    enabled: true,
  },
  {
    ruleId: 'baseline.finance.read',
    description: 'Finance roles read financial records in own region',
    effect: 'allow-with-obligations',
    tools: ['*'],
    actions: ['read'],
    roles: ['finance-analyst', 'finance-controller', 'cfo'],
    condition: "principal.attributes.department == 'finance'",
    allowedFields: null,
    rowFilter: "resource.record.region == principal.attributes.region",
    dataClasses: ['financial'],
    obligations: ['mask-fields:iban,accountNumber,taxId', 'log-every-call'],
    priority: 100,
    enabled: true,
  },
  {
    ruleId: 'baseline.phi.read',
    description: 'Care team reads PHI only with field masking',
    effect: 'allow-with-obligations',
    tools: ['*'],
    actions: ['read'],
    roles: ['care-team', 'clinical-ops'],
    condition: "env.residencyRegion == 'us' and principal.attributes.clearance == 'phi-approved'",
    allowedFields: null,
    dataClasses: ['phi'],
    obligations: ['mask-fields:ssn,mrn,diagnosisCodes', 'log-every-call'],
    priority: 200,
    enabled: true,
  },
  {
    ruleId: 'baseline.write.high-risk',
    description: 'All write operations require high-tier approval',
    effect: 'allow-with-obligations',
    tools: ['*'],
    actions: ['write', 'create', 'delete'],
    roles: [],
    allowedFields: null,
    dataClasses: ['internal', 'confidential', 'financial'],
    obligations: ['require-approval:high', 'log-every-call'],
    priority: 150,
    enabled: true,
  },
  {
    ruleId: 'baseline.export.eu',
    description: 'EU data export only by DPO-approved roles',
    effect: 'allow-with-obligations',
    tools: ['*'],
    actions: ['export'],
    roles: ['dpo', 'compliance-officer'],
    condition: "env.residencyRegion == 'eu'",
    allowedFields: null,
    dataClasses: ['regulated-eu', 'pii'],
    obligations: ['mask-fields:email,phone', 'log-every-call'],
    priority: 300,
    enabled: true,
  },
];
