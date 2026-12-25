/**
 * shared/types/trigger.ts — Event-triggered spawning contracts
 * (capability 3).
 */

import type { Iso8601, PrefixedId } from './ids';

/** What kind of source a trigger listens to. */
export type TriggerKind = 'event' | 'cron' | 'webhook' | 'threshold' | 'manual';

/** Match specification for event triggers. */
export interface EventMatchSpec {
  readonly pattern: string;
  readonly tenantId: string | null;
}

/** Cron match specification (sim-clock aware). */
export interface CronMatchSpec {
  readonly expression: string;
  readonly timezone: string;
}

/** Webhook match specification. */
export interface WebhookMatchSpec {
  readonly endpointSlug: string;
  readonly secretHash: string | null;
  readonly preconditions: readonly string[];
}

/** Threshold match: a metric crossing a bound. */
export interface ThresholdMatchSpec {
  readonly metric: string;
  readonly comparator: '>' | '>=' | '<' | '<=';
  readonly threshold: number;
  readonly sustainedMs: number;
  readonly resetThreshold: number;
}

/** The union of match specs, keyed by trigger kind. */
export type TriggerMatch =
  | { readonly kind: 'event'; readonly event: EventMatchSpec }
  | { readonly kind: 'cron'; readonly cron: CronMatchSpec }
  | { readonly kind: 'webhook'; readonly webhook: WebhookMatchSpec }
  | { readonly kind: 'threshold'; readonly threshold: ThresholdMatchSpec }
  | { readonly kind: 'manual' };

/** Fire policies preventing swarm explosions. */
export interface FirePolicy {
  readonly cooldownMs: number;
  readonly dedupWindowMs: number;
  readonly maxFiresPerMinute: number;
  readonly maxActiveAgents: number;
  readonly maxPending: number;
}

/** Render pipeline from event → mission. */
export interface TriggerRender {
  readonly templateSlug: string;
  readonly overrides: readonly { readonly path: string; readonly value: string | number | boolean | null }[];
  readonly instructionTemplate: string;
  readonly contextPaths: Readonly<Record<string, string>>;
  readonly successCriteria: readonly string[];
  readonly priority: 'P0' | 'P1' | 'P2' | 'P3';
}

/** One trigger rule. */
export interface TriggerRule {
  readonly triggerId: PrefixedId;
  readonly name: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly kind: TriggerKind;
  readonly match: TriggerMatch;
  readonly condition: string;
  readonly render: TriggerRender;
  readonly firePolicy: FirePolicy;
  readonly tenantId: string;
  readonly createdAt: Iso8601;
  readonly createdBy: string;
  readonly stats: TriggerStats;
}

/** Per-rule bookkeeping. */
export interface TriggerStats {
  readonly matched: number;
  readonly conditionPassed: number;
  readonly fired: number;
  readonly suppressedByCooldown: number;
  readonly suppressedByDedup: number;
  readonly suppressedByRateLimit: number;
  readonly suppressedByCapacity: number;
  readonly lastFiredAt: Iso8601 | null;
  readonly lastMatchedAt: Iso8601 | null;
}

/** One recorded fire. */
export interface TriggerFire {
  readonly fireId: PrefixedId;
  readonly triggerId: PrefixedId;
  readonly sourceEventId: PrefixedId | null;
  readonly sourceKind: TriggerKind;
  readonly matchedAt: Iso8601;
  readonly renderedInstruction: string;
  readonly renderedContext: Readonly<Record<string, string>>;
  readonly spawnRequestId: PrefixedId | null;
  readonly denied: boolean;
  readonly denialReason: string | null;
}

/** Why a matched trigger did not fire. */
export type TriggerSuppression =
  | 'disabled'
  | 'condition_false'
  | 'cooldown'
  | 'dedup'
  | 'rate_limit'
  | 'capacity'
  | 'render_error'
  | 'compile_error';

/** Expression DSL token kinds (the parser produces these). */
export type ExprTokenKind =
  | 'ident' | 'string' | 'number' | 'boolean' | 'null'
  | 'op' | 'lparen' | 'rparen' | 'lbracket' | 'rbracket' | 'dot' | 'comma';

/** One lexed DSL token. */
export interface ExprToken {
  readonly kind: ExprTokenKind;
  readonly text: string;
  readonly pos: number;
}

/** Parsed DSL errors. */
export interface ExprParseError {
  readonly message: string;
  readonly pos: number;
  readonly tokenText: string | null;
}

/** Parsed expression AST node kinds. */
export type ExprNodeKind =
  | 'literal' | 'path' | 'unary' | 'binary' | 'call' | 'index'
  | 'in' | 'and' | 'or' | 'not' | 'array';

/** DSL AST node (discriminated by kind). */
export interface ExprNode {
  readonly kind: ExprNodeKind;
  readonly literal?: string | number | boolean | null;
  readonly path?: readonly string[];
  readonly operator?: string;
  readonly left?: ExprNode;
  readonly right?: ExprNode;
  readonly callee?: string;
  readonly args?: readonly ExprNode[];
  readonly elements?: readonly ExprNode[];
  readonly key?: ExprNode;
}

/** Evaluation result of a DSL expression. */
export type ExprValue = string | number | boolean | null | readonly ExprValue[];
