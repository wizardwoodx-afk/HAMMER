/**
 * Policy engine: compiles a validated PolicyDocument into an evaluation
 * pipeline and evaluates actions to allow / deny / requires-approval with
 * full explanations (which rules fired, why, in what order). Rate and budget
 * governance are enforced here via sliding-window counters. Deny-by-default
 * (nomos principle): no matching rule ⇒ defaultEffect.
 */
import { PolicyViolationError } from '../../core/errors/index.js';
import { scopeApplies, riskExceeds, RISK_ORDER, type PolicyDocument, type PolicyRule } from './dsl.js';

export type PolicyActionKind = 'tool-call' | 'patch-apply' | 'command' | 'network' | 'policy-update' | 'skill-promote' | 'variant-promote' | 'other';

export interface PolicyEvaluationInput {
  kind: PolicyActionKind;
  name: string;
  params: Record<string, unknown>;
  /** Filesystem paths the action touches. */
  paths?: string[];
  /** Network hosts the action connects to. */
  hosts?: string[];
  /** Estimated spend of the call (budget units). */
  spend?: number;
  /** Risk classification (from the risk scorer). */
  risk?: keyof typeof RISK_ORDER;
  /** Distinct identity for rate limiting (actor/trace). */
  subject?: string;
}

export interface PolicyExplanationEntry {
  ruleId: string;
  effect: PolicyRule['effect'];
  matched: boolean;
  /** Why it matched/failed to match (dimension-level detail). */
  detail: string;
}

export interface PolicyDecision {
  effect: 'allow' | 'deny' | 'requires-approval';
  /** Rules that applied in evaluation order. */
  explanation: PolicyExplanationEntry[];
  /** Winning rule id ('default' when no rule matched). */
  matchedRule: string;
  /** Quorum required for approval (requires-approval only). */
  quorum: number;
  /** Rate limit info when the winning rule carries one. */
  rate?: { maxCalls: number; windowMs: number };
  at: number;
}

/** Sliding-window counter for rate + budget governance. */
class WindowCounter {
  private readonly events: number[] = [];
  private spend: number = 0;
  private readonly spendEvents: Array<{ at: number; spend: number }> = [];

  /** Count a call at time `now`; returns whether within `maxCalls` per window. */
  allowCall(now: number, maxCalls: number, windowMs: number): boolean {
    this.prune(now, windowMs);
    if (this.events.length >= maxCalls) return false;
    this.events.push(now);
    return true;
  }

  /** Account spend; returns whether within `maxSpend` per window. */
  allowSpend(now: number, spend: number, maxSpend: number, windowMs: number): boolean {
    this.prune(now, windowMs);
    if (this.spend + spend > maxSpend) return false;
    this.spendEvents.push({ at: now, spend });
    this.spend += spend;
    return true;
  }

  private prune(now: number, windowMs: number): void {
    const cutoff = now - windowMs;
    while (this.events.length > 0 && this.events[0]! <= cutoff) this.events.shift();
    while (this.spendEvents.length > 0 && this.spendEvents[0]!.at <= cutoff) {
      this.spend -= this.spendEvents[0]!.spend;
      this.spendEvents.shift();
    }
  }
}

/** Compiled rule with its private governance counters (per subject). */
interface CompiledRule {
  rule: PolicyRule;
  counters: Map<string, WindowCounter>;
}

/**
 * PolicyEngine — evaluates actions against a policy document. Evaluation
 * order: priority descending; at equal priority deny > requires-approval >
 * allow (fail-closed ordering).
 */
export class PolicyEngine {
  private readonly compiled: CompiledRule[];
  private readonly doc: PolicyDocument;

  constructor(doc: PolicyDocument) {
    this.doc = doc;
    const effectRank: Record<PolicyRule['effect'], number> = { deny: 2, 'requires-approval': 1, allow: 0 };
    this.compiled = [...doc.rules]
      .sort((a, b) => b.priority - a.priority || effectRank[b.effect] - effectRank[a.effect])
      .map((rule) => ({ rule, counters: new Map() }));
  }

  /** The compiled document (for audit/exports). */
  get document(): PolicyDocument {
    return this.doc;
  }

  /** Evaluate an action to a typed decision with a full explanation. */
  evaluate(input: PolicyEvaluationInput, now = Date.now()): PolicyDecision {
    const explanation: PolicyExplanationEntry[] = [];
    for (const { rule } of this.compiled) {
      const applied = scopeApplies(rule.scope, {
        kind: input.kind,
        name: input.name,
        paths: input.paths,
        hosts: input.hosts,
        spend: input.spend,
      });
      const detail = applied
        ? `scope matched (kind=${input.kind}, name=${input.name})`
        : `scope not matched`;
      explanation.push({ ruleId: rule.id, effect: rule.effect, matched: applied, detail });
      if (!applied) continue;

      // Risk escalation: actions above the rule's maxRisk escalate to approval.
      let effect: PolicyDecision['effect'] = rule.effect;
      if (rule.effect === 'allow' && riskExceeds(input.risk ?? 'low', rule.maxRisk)) {
        effect = 'requires-approval';
        explanation.push({ ruleId: rule.id, effect, matched: true, detail: `risk ${(input.risk ?? 'low')} exceeds rule maxRisk ${rule.maxRisk}` });
      }

      // Governance checks only gate allowing decisions.
      if (effect === 'allow' && input.subject) {
        const counter = this.counterFor(rule, input.subject);
        if (rule.rate && !counter.allowCall(now, rule.rate.maxCalls, rule.rate.windowMs)) {
          return {
            effect: 'deny',
            explanation: [...explanation, { ruleId: rule.id, effect: 'deny', matched: true, detail: 'rate limit exceeded' }],
            matchedRule: rule.id,
            quorum: rule.quorum ?? 1,
            rate: rule.rate,
            at: now,
          };
        }
        if (rule.budget && input.spend !== undefined && !counter.allowSpend(now, input.spend, rule.budget.maxSpend, rule.budget.windowMs)) {
          return {
            effect: 'deny',
            explanation: [...explanation, { ruleId: rule.id, effect: 'deny', matched: true, detail: 'budget exhausted' }],
            matchedRule: rule.id,
            quorum: rule.quorum ?? 1,
            at: now,
          };
        }
      }

      return {
        effect,
        explanation,
        matchedRule: rule.id,
        quorum: rule.quorum ?? 1,
        rate: rule.rate,
        at: now,
      };
    }
    return {
      effect: this.doc.defaultEffect,
      explanation,
      matchedRule: 'default',
      quorum: 1,
      at: now,
    };
  }

  /** Enforcing variant: throws PolicyViolationError on deny (firewall use). */
  enforceOrThrow(input: PolicyEvaluationInput, now = Date.now()): PolicyDecision {
    const decision = this.evaluate(input, now);
    if (decision.effect === 'deny') {
      throw new PolicyViolationError(
        `policy denied '${input.name}' via rule '${decision.matchedRule}'`,
        decision.matchedRule,
        { explanation: decision.explanation },
      );
    }
    return decision;
  }

  private counterFor(rule: PolicyRule, subject: string): WindowCounter {
    const compiled = this.compiled.find((c) => c.rule.id === rule.id)!;
    let counter = compiled.counters.get(subject);
    if (!counter) {
      counter = new WindowCounter();
      compiled.counters.set(subject, counter);
    }
    return counter;
  }
}
