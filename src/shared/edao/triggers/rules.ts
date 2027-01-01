/**
 * triggers/rules.ts — The trigger rule registry and firing pipeline.
 *
 * This is capability 3's engine: rules declare WHAT they listen to (an
 * event pattern, a cron expression, a webhook endpoint, a metric
 * threshold), a condition-DSL predicate over `{event, rule, metrics,
 * world, env}`, and a render recipe (template slug + instruction
 * template + context paths) that turns a match into a spawn mission.
 *
 * The fire pipeline runs in a FIXED order, each stage with its own
 * suppression reason and stats counter:
 *
 *   1. cooldown      — lastFiredAt + cooldownMs      → 'cooldown'
 *   2. dedup         — mission signature within window → 'dedup'
 *   3. rate limit    — rolling 60s ≥ maxFiresPerMinute → 'rate_limit'
 *   4. capacity      — active agents from this trigger ≥ maxActiveAgents
 *                      (0 = unlimited); plus a maxPending grant cap
 *                      within the rolling window       → 'capacity'
 *   5. render        — {{event.*}} placeholders + contextPaths
 *   6. compile       — template slug via the registry → 'compile_error'
 *   7. spawn         — spawner.spawn; grants and denials are both fires
 *
 * Every suppression publishes `trigger.suppressed` with the reason;
 * cooldown and dedup additionally publish their dedicated
 * `trigger.cooldown_blocked` / `trigger.dedup_blocked` events. Every fire
 * (granted or denied) publishes `trigger.fired` and is recorded with its
 * rendered mission, spawn request id or denial reason, and source event.
 *
 * Threshold rules add a sustained-window state machine with hysteresis:
 * a breach must hold for `sustainedMs` (0 = immediate), firing disarms
 * the rule, and it only re-arms once the metric crosses back over
 * `resetThreshold`. Cron rules are evaluated against
 * `clock.cronFields()` on every {@link onClockTick}. Agent terminations
 * observed on the bus release capacity tracked per trigger.
 *
 * Determinism: registration order drives evaluation order, every
 * timestamp comes from the injected clock, every id from `nextSeq()`,
 * and the metrics root is a stable lazy proxy over the metrics service.
 */

import type {
  AgentEvent, AgentEventName, AgentSpec, EventBusService, FirePolicy, MetricsService,
  PrefixedId, SpawnRequest, SpawnerService, SwarmClock, TemplateRegistryService,
  TriggerFire, TriggerKind, TriggerMatch, TriggerRender, TriggerRule,
  TriggerRuleInput, TriggerRulePatch, TriggerService, TriggerStats, TriggerSuppression,
} from '../types';
import { EdaoError } from '../types';
import { newId, nextSeq, shortHash, stableStringify } from '../core';
import { evaluateCondition, renderDslValue, resolvePathValue } from './dsl-eval';
import type { DslContext } from './dsl-eval';
import { parseExpression } from './dsl-parser';
import { cronFieldsOfClock, cronMatches, parseCron } from './cron';
import { createWebhookEndpoints } from './webhook';
import type { WebhookEndpoints } from './webhook';

/** -----------------------------------------------------------------------
 * Wiring
 * --------------------------------------------------------------------- */

/** Constructor dependencies for {@link TriggerServiceImpl}. */
export interface TriggerDeps {
  readonly clock: SwarmClock;
  readonly bus: EventBusService;
  /** Compiles the render recipe into an executable AgentSpec. */
  readonly templates: TemplateRegistryService;
  /** Executes the spawn request through the recursion guard. */
  readonly spawner: SpawnerService;
  /** Named gauges read by threshold rules and `metrics.*` conditions. */
  readonly metrics: MetricsService;
  /** Endpoint registry; when omitted the service owns a fresh one. */
  readonly webhooks?: WebhookEndpoints;
  /** Optional world facts exposed to conditions under the `world` root. */
  readonly world?: Readonly<Record<string, unknown>>;
  /** Optional environment facts exposed under the `env` root. */
  readonly env?: Readonly<Record<string, unknown>>;
}

/** -----------------------------------------------------------------------
 * Internal bookkeeping
 * --------------------------------------------------------------------- */

/** Per-rule fire-policy state (never part of the public TriggerRule). */
interface RuleBookkeeping {
  /** rawMs of the last recorded fire (cooldown anchor). */
  lastFiredAtMs: number | null;
  /** Recent mission signatures + times for the dedup window. */
  recentSignatures: { signature: string; atMs: number }[];
  /** rawMs timestamps of recent fires (rolling 60s rate window). */
  fireTimestampsMs: number[];
  /** Agents granted by this trigger and not yet observed terminal. */
  activeAgentIds: Set<string>;
  /** Granted fires in the rolling window (the maxPending cap). */
  pendingGrants: { agentId: string; atMs: number }[];
  /** Threshold state machine: armed until a fire disarms it. */
  thresholdArmed: boolean;
  /** rawMs when the current threshold breach was first observed. */
  thresholdBreachedSinceMs: number | null;
}

/** One registered rule + its bookkeeping. */
interface RuleEntry {
  rule: TriggerRule;
  bookkeeping: RuleBookkeeping;
}

/** Where a fire attempt came from. */
interface FireSource {
  readonly kind: TriggerKind;
  readonly sourceEventId: PrefixedId | null;
  readonly context: DslContext;
}

/** A fully rendered mission draft (stage 5 output). */
interface MissionDraft {
  readonly ok: true;
  readonly instruction: string;
  readonly contextRecord: Readonly<Record<string, string>>;
  readonly criteria: readonly string[];
}

/** A render failure (suppression reason `render_error`). */
interface MissionRenderError {
  readonly ok: false;
  readonly error: string;
}

/** Cap on retained fire records per service (audit trail). */
const FIRE_RECORD_CAPACITY = 500;

/** Cap on dedup signatures retained per rule. */
const SIGNATURE_CAPACITY = 128;

/** The rolling rate-limit window: one simulated minute. */
const RATE_WINDOW_MS = 60_000;

/** Agent event names that release a trigger's capacity tracking. */
const TERMINAL_AGENT_EVENTS: readonly AgentEventName[] = [
  'agent.terminated', 'agent.failed', 'agent.evicted', 'agent.ttl_expired',
];

/** A zeroed stats block (frozen — copy-on-write on every change). */
const ZERO_STATS: TriggerStats = Object.freeze({
  matched: 0,
  conditionPassed: 0,
  fired: 0,
  suppressedByCooldown: 0,
  suppressedByDedup: 0,
  suppressedByRateLimit: 0,
  suppressedByCapacity: 0,
  lastFiredAt: null,
  lastMatchedAt: null,
});

/** -----------------------------------------------------------------------
 * Small pure helpers
 * --------------------------------------------------------------------- */

/** Event pattern match: exact name, `module.*` prefix wildcard, or `*`. */
export function matchesEventPattern(pattern: string, eventName: string): boolean {
  if (pattern === '*') return true;
  if (pattern === eventName) return true;
  if (pattern.endsWith('*')) return eventName.startsWith(pattern.slice(0, -1));
  return false;
}

/**
 * Build the lazy `metrics` condition root: any `metrics.<key>` path
 * resolves live through the metrics service (unknown keys read 0).
 */
function makeMetricsRoot(metrics: MetricsService): Readonly<Record<string, unknown>> {
  return new Proxy(Object.create(null) as Record<string, unknown>, {
    get: (_target, prop) => (typeof prop === 'string' ? metrics.value(prop) : undefined),
    has: (_target, prop) => typeof prop === 'string',
  });
}

/** Extract an agentId from an event payload, if the shape allows. */
function agentIdOfPayload(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null;
  const candidate = (payload as Readonly<Record<string, unknown>>)['agentId'];
  return typeof candidate === 'string' ? candidate : null;
}

/** Deterministic signature over a rendered mission (dedup key). */
function missionSignature(slug: string, instruction: string, contextRecord: Readonly<Record<string, string>>, criteria: readonly string[]): string {
  return shortHash([slug, instruction, stableStringify(contextRecord), stableStringify(criteria)].join(''));
}

/** Placeholder pattern: dotted paths inside double curly braces. */
const PLACEHOLDER_RE = /\{\{([A-Za-z_$][A-Za-z0-9_.$]*)\}\}/g;

/** Render every `{{dotted.path}}` in `template`; first miss fails hard. */
function renderPlaceholders(template: string, context: DslContext): { ok: true; text: string } | { ok: false; error: string } {
  let out = '';
  let copied = 0;
  PLACEHOLDER_RE.lastIndex = 0;
  for (;;) {
    const match = PLACEHOLDER_RE.exec(template);
    if (match === null) break;
    const pathText = match[1] as string;
    const resolution = resolvePathValue(pathText.split('.'), context);
    if (resolution.error !== null) {
      return { ok: false, error: `unresolved placeholder '{{${pathText}}}': ${resolution.error}` };
    }
    out += template.slice(copied, match.index) + renderDslValue(resolution.value);
    copied = match.index + match[0].length;
  }
  out += template.slice(copied);
  return { ok: true, text: out };
}

/** Is this a sane template slug (mirrors the template registry rules)? */
function isTemplateSlug(slug: string): boolean {
  return /^[a-z0-9][a-z0-9-]{2,63}$/.test(slug);
}

/** Compare a metric value against a threshold spec. */
function thresholdBreached(value: number, comparator: string, threshold: number): boolean {
  switch (comparator) {
    case '>': return value > threshold;
    case '>=': return value >= threshold;
    case '<': return value < threshold;
    default: return value <= threshold;
  }
}

/** Has the metric crossed back over the reset threshold (re-arm test)? */
function thresholdResetReached(value: number, comparator: string, resetThreshold: number): boolean {
  if (comparator === '>' || comparator === '>=') return value <= resetThreshold;
  return value >= resetThreshold;
}

/** -----------------------------------------------------------------------
 * TriggerServiceImpl
 * --------------------------------------------------------------------- */

/**
 * The rule registry + matching + firing pipeline. The container wires
 * `bus.subscribe('*', 'triggers', (e) => triggers.onEvent(e))` and drives
 * `onClockTick()` from the clock's `cron.tick` timers.
 */
export class TriggerServiceImpl implements TriggerService {
  private readonly entries = new Map<PrefixedId, RuleEntry>();
  private readonly fireRecords: TriggerFire[] = [];
  private readonly metricsRoot: Readonly<Record<string, unknown>>;
  private readonly webhookEndpoints: WebhookEndpoints;

  constructor(private readonly deps: TriggerDeps) {
    this.metricsRoot = makeMetricsRoot(deps.metrics);
    this.webhookEndpoints = deps.webhooks ?? createWebhookEndpoints({ clock: deps.clock });
  }

  /** The webhook endpoint registry this service ingresses through. */
  endpoints(): WebhookEndpoints {
    return this.webhookEndpoints;
  }

  /** -------------------------------------------------------------------
   * Registry operations
   * ----------------------------------------------------------------- */

  /** Register a rule after full validation; publishes `trigger.registered`. */
  register(rule: TriggerRuleInput): TriggerRule {
    const problems = this.validateCandidate(rule);
    if (problems.length > 0) {
      throw new EdaoError(
        'EDAO_INVALID',
        `invalid trigger rule '${rule.name}': ${problems[0] ?? 'invalid input'}`,
        { problems },
      );
    }
    const created: TriggerRule = Object.freeze({
      triggerId: newId('trigger', nextSeq()),
      name: rule.name,
      description: rule.description,
      enabled: rule.enabled,
      kind: rule.kind,
      match: rule.match,
      condition: rule.condition,
      render: rule.render,
      firePolicy: rule.firePolicy,
      tenantId: rule.tenantId,
      createdAt: this.deps.clock.now(),
      createdBy: rule.createdBy,
      stats: ZERO_STATS,
    });
    this.entries.set(created.triggerId, {
      rule: created,
      bookkeeping: freshBookkeeping(),
    });
    this.deps.bus.publish('trigger.registered', {
      triggerId: created.triggerId,
      name: created.name,
      kind: created.kind,
      tenantId: created.tenantId,
    }, { actor: { kind: 'operator', operatorId: rule.createdBy }, tenantId: created.tenantId });
    return created;
  }

  /** Patchable fields; re-validates condition, policy and render. */
  update(triggerId: PrefixedId, patch: TriggerRulePatch): TriggerRule | null {
    const entry = this.entries.get(triggerId);
    if (entry === undefined) return null;
    const current = entry.rule;
    const candidate: TriggerRule = Object.freeze({
      ...current,
      enabled: patch.enabled ?? current.enabled,
      condition: patch.condition ?? current.condition,
      firePolicy: patch.firePolicy === undefined
        ? current.firePolicy
        : Object.freeze({ ...current.firePolicy, ...patch.firePolicy }),
      render: patch.render === undefined
        ? current.render
        : Object.freeze({ ...current.render, ...patch.render }),
    });
    const problems = this.validateCandidate({
      name: candidate.name,
      description: candidate.description,
      enabled: candidate.enabled,
      kind: candidate.kind,
      match: candidate.match,
      condition: candidate.condition,
      render: candidate.render,
      firePolicy: candidate.firePolicy,
      tenantId: candidate.tenantId,
      createdBy: candidate.createdBy,
    });
    if (problems.length > 0) {
      throw new EdaoError(
        'EDAO_INVALID',
        `invalid update for trigger '${current.name}': ${problems[0] ?? 'invalid input'}`,
        { problems, triggerId },
      );
    }
    entry.rule = candidate;
    this.deps.bus.publish('trigger.updated', {
      triggerId,
      changed: Object.keys(patch),
    }, { actor: { kind: 'system' }, tenantId: candidate.tenantId });
    return candidate;
  }

  /** Remove a rule; publishes `trigger.removed` when it existed. */
  remove(triggerId: PrefixedId): boolean {
    const entry = this.entries.get(triggerId);
    if (entry === undefined) return false;
    this.entries.delete(triggerId);
    this.deps.bus.publish('trigger.removed', {
      triggerId,
      name: entry.rule.name,
      kind: entry.rule.kind,
    }, { actor: { kind: 'system' }, tenantId: entry.rule.tenantId });
    return true;
  }

  /** All rules in registration order. */
  list(): readonly TriggerRule[] {
    return [...this.entries.values()].map((entry) => entry.rule);
  }

  /** The same registry view, typed for stats consumers. */
  stats(): readonly (TriggerRule & { readonly stats: TriggerStats })[] {
    return this.list();
  }

  /** Recent fire records, newest first, optionally per trigger. */
  fires(limit: number, triggerId?: PrefixedId): readonly TriggerFire[] {
    const scoped = triggerId === undefined
      ? this.fireRecords
      : this.fireRecords.filter((fire) => fire.triggerId === triggerId);
    return scoped.slice(-Math.max(0, limit)).reverse();
  }

  /** -------------------------------------------------------------------
   * Event-driven matching
   * ----------------------------------------------------------------- */

  /**
   * Handle one bus event: first release capacity for observed agent
   * terminations, then run every enabled event rule whose pattern +
   * tenant + condition accept the event through the fire pipeline.
   */
  onEvent(event: AgentEvent): readonly TriggerFire[] {
    if (TERMINAL_AGENT_EVENTS.includes(event.name)) {
      const agentId = agentIdOfPayload(event.payload);
      if (agentId !== null) this.noteTermination(agentId);
    }
    const fires: TriggerFire[] = [];
    for (const entry of [...this.entries.values()]) {
      const rule = entry.rule;
      if (!rule.enabled || rule.kind !== 'event') continue;
      if (rule.match.kind !== 'event') continue;
      if (!matchesEventPattern(rule.match.event.pattern, event.name)) continue;
      if (rule.match.event.tenantId !== null && rule.match.event.tenantId !== event.tenantId) continue;
      this.bumpMatched(entry);
      const context = this.conditionContext(rule, event);
      const evaluation = evaluateCondition(rule.condition, context);
      if (!evaluation.value) {
        this.suppress(entry, 'condition_false', {
          kind: 'event',
          sourceEventId: event.id,
          context,
        }, evaluation.evalErrors.length > 0 ? evaluation.evalErrors.join('; ') : null);
        continue;
      }
      this.bumpConditionPassed(entry);
      const fire = this.attemptFire(entry, { kind: 'event', sourceEventId: event.id, context });
      if (fire !== null) fires.push(fire);
    }
    return fires;
  }

  /** -------------------------------------------------------------------
   * Clock-driven matching (cron + thresholds)
   * ----------------------------------------------------------------- */

  /**
   * Evaluate cron rules against the clock's current fields and advance
   * every threshold rule's sustained-window state machine.
   */
  onClockTick(): readonly TriggerFire[] {
    const fires: TriggerFire[] = [];
    const fields = cronFieldsOfClock(this.deps.clock);
    for (const entry of [...this.entries.values()]) {
      const rule = entry.rule;
      if (!rule.enabled) continue;
      if (rule.kind === 'cron' && rule.match.kind === 'cron') {
        const parsed = parseCron(rule.match.cron.expression);
        if (!parsed.ok || !cronMatches(parsed, fields)) continue;
        this.bumpMatched(entry);
        const context = this.conditionContext(rule, null);
        const evaluation = evaluateCondition(rule.condition, context);
        if (!evaluation.value) {
          this.suppress(entry, 'condition_false', { kind: 'cron', sourceEventId: null, context }, null);
          continue;
        }
        this.bumpConditionPassed(entry);
        const fire = this.attemptFire(entry, { kind: 'cron', sourceEventId: null, context });
        if (fire !== null) fires.push(fire);
        continue;
      }
      if (rule.kind === 'threshold' && rule.match.kind === 'threshold') {
        this.thresholdTick(entry, fires);
      }
    }
    return fires;
  }

  /** One tick of a threshold rule's breach/sustain/re-arm machine. */
  private thresholdTick(entry: RuleEntry, fires: TriggerFire[]): void {
    const rule = entry.rule;
    if (rule.match.kind !== 'threshold') return;
    const spec = rule.match.threshold;
    const bookkeeping = entry.bookkeeping;
    const nowMs = this.deps.clock.rawMs();
    const value = this.deps.metrics.value(spec.metric);
    if (bookkeeping.thresholdArmed) {
      if (!thresholdBreached(value, spec.comparator, spec.threshold)) {
        bookkeeping.thresholdBreachedSinceMs = null;
        return;
      }
      this.bumpMatched(entry);
      const sustained = spec.sustainedMs === 0
        || (bookkeeping.thresholdBreachedSinceMs !== null
          && nowMs - bookkeeping.thresholdBreachedSinceMs >= spec.sustainedMs);
      if (!sustained) {
        if (bookkeeping.thresholdBreachedSinceMs === null) {
          bookkeeping.thresholdBreachedSinceMs = nowMs;
        }
        return;
      }
      const context = this.conditionContext(rule, null);
      const evaluation = evaluateCondition(rule.condition, context);
      if (!evaluation.value) {
        this.suppress(entry, 'condition_false', { kind: 'threshold', sourceEventId: null, context }, null);
        return;
      }
      this.bumpConditionPassed(entry);
      const fire = this.attemptFire(entry, { kind: 'threshold', sourceEventId: null, context });
      if (fire !== null) {
        // A recorded fire disarms the rule until the metric crosses back
        // over resetThreshold (hysteresis) — suppressed attempts keep it
        // armed so the breach retries on later ticks.
        bookkeeping.thresholdArmed = false;
        bookkeeping.thresholdBreachedSinceMs = null;
        fires.push(fire);
      }
      return;
    }
    if (thresholdResetReached(value, spec.comparator, spec.resetThreshold)) {
      bookkeeping.thresholdArmed = true;
      bookkeeping.thresholdBreachedSinceMs = null;
    }
  }

  /** -------------------------------------------------------------------
   * Webhook ingress
   * ----------------------------------------------------------------- */

  /**
   * Ingest one external webhook: authenticate + screen through the
   * endpoint registry, publish `webhook.ingressed`, then run every
   * matching webhook rule's preconditions, condition and fire pipeline.
   * `matchedTriggers` lists rules whose preconditions AND condition
   * accepted the payload (pipeline suppressions do not unmatch them).
   */
  ingressWebhook(
    endpointSlug: string,
    payload: Readonly<Record<string, unknown>>,
    secret: string | null,
  ): { accepted: boolean; matchedTriggers: readonly PrefixedId[]; reason: string | null } {
    const result = this.webhookEndpoints.ingress(endpointSlug, payload, secret);
    const endpoint = result.endpoint;
    const tenantId = endpoint?.tenantId ?? 'default';
    const ingressedEvent = this.deps.bus.publish('webhook.ingressed', {
      endpointSlug,
      accepted: result.ok,
      reason: result.reason,
      recordId: result.record?.recordId ?? null,
    }, { actor: { kind: 'webhook', source: endpointSlug }, tenantId });
    if (!result.ok) {
      return { accepted: false, matchedTriggers: [], reason: result.reason };
    }
    const matched: PrefixedId[] = [];
    for (const entry of [...this.entries.values()]) {
      const rule = entry.rule;
      if (!rule.enabled || rule.kind !== 'webhook') continue;
      if (rule.match.kind !== 'webhook') continue;
      if (rule.match.webhook.endpointSlug !== endpointSlug) continue;
      if (rule.match.webhook.secretHash !== null
        && (endpoint === null || endpoint.secretHash !== rule.match.webhook.secretHash)) {
        continue; // rule pinned to a different secret generation
      }
      this.bumpMatched(entry);
      const preconditionsOk = rule.match.webhook.preconditions.every((precondition) => {
        const evaluation = evaluateCondition(precondition, { payload });
        return evaluation.value;
      });
      if (!preconditionsOk) continue;
      const syntheticEvent: AgentEvent = {
        id: ingressedEvent.id,
        name: 'webhook.ingressed',
        at: this.deps.clock.now(),
        seq: ingressedEvent.seq,
        actor: { kind: 'webhook', source: endpointSlug },
        payload,
        correlationId: null,
        causedBy: [],
        priority: 'standard',
        tenantId,
      };
      const context = this.conditionContext(rule, syntheticEvent);
      const evaluation = evaluateCondition(rule.condition, context);
      if (!evaluation.value) {
        this.suppress(entry, 'condition_false', { kind: 'webhook', sourceEventId: ingressedEvent.id, context }, null);
        continue;
      }
      this.bumpConditionPassed(entry);
      matched.push(rule.triggerId);
      this.attemptFire(entry, { kind: 'webhook', sourceEventId: ingressedEvent.id, context });
    }
    return { accepted: true, matchedTriggers: Object.freeze(matched), reason: null };
  }

  /** -------------------------------------------------------------------
   * The fire pipeline
   * ----------------------------------------------------------------- */

  /**
   * Run the ordered pipeline for one matched + condition-passed rule.
   * Returns the recorded fire (granted or denied) or null when a stage
   * suppressed the attempt (the suppression events are already out).
   */
  private attemptFire(entry: RuleEntry, source: FireSource): TriggerFire | null {
    const rule = entry.rule;
    const bookkeeping = entry.bookkeeping;
    const nowMs = this.deps.clock.rawMs();
    const nowIso = this.deps.clock.now();

    // The mission is drafted up front (pure); the STAGES below decide the
    // suppression attribution in the documented order.
    const mission = this.renderMission(rule, source.context);
    const signature = mission.ok
      ? missionSignature(rule.render.templateSlug, mission.instruction, mission.contextRecord, mission.criteria)
      : shortHash(`render-error:${rule.render.templateSlug}:${rule.render.instructionTemplate}`);

    // 1. cooldown
    if (rule.firePolicy.cooldownMs > 0
      && bookkeeping.lastFiredAtMs !== null
      && nowMs - (bookkeeping.lastFiredAtMs as number) < rule.firePolicy.cooldownMs) {
      this.suppress(entry, 'cooldown', source, null);
      return null;
    }

    // 2. dedup (mission signature within window)
    this.pruneSignatures(bookkeeping, rule.firePolicy.dedupWindowMs, nowMs);
    const duplicate = bookkeeping.recentSignatures.some(
      (candidate) => candidate.signature === signature
        && rule.firePolicy.dedupWindowMs > 0
        && nowMs - candidate.atMs < rule.firePolicy.dedupWindowMs,
    );
    if (duplicate) {
      this.suppress(entry, 'dedup', source, `signature ${signature}`);
      return null;
    }

    // 3. rate limit (rolling 60s)
    this.pruneRateWindow(bookkeeping, nowMs);
    if (bookkeeping.fireTimestampsMs.length >= rule.firePolicy.maxFiresPerMinute) {
      this.suppress(entry, 'rate_limit', source, null);
      return null;
    }

    // 4. capacity (active agents from this trigger + pending grant cap)
    const capacityProblem = this.capacityProblem(entry, rule, nowMs);
    if (capacityProblem !== null) {
      this.suppress(entry, 'capacity', source, capacityProblem);
      return null;
    }

    // 5. render
    if (!mission.ok) {
      this.suppress(entry, 'render_error', source, mission.error);
      return null;
    }

    // 6. compile
    const compiled = this.compileSpec(rule, mission.contextRecord);
    if (!compiled.ok) {
      this.suppress(entry, 'compile_error', source, compiled.error);
      return null;
    }

    // 7. spawn
    const fireId = newId('fire', nextSeq());
    const request = this.buildSpawnRequest(rule, mission, compiled.spec, fireId, source, nowIso);
    const decision = this.runSpawn(request);
    const fire: TriggerFire = Object.freeze({
      fireId,
      triggerId: rule.triggerId,
      sourceEventId: source.sourceEventId,
      sourceKind: source.kind,
      matchedAt: nowIso,
      renderedInstruction: mission.instruction,
      renderedContext: mission.contextRecord,
      spawnRequestId: decision.ok ? request.requestId : null,
      denied: !decision.ok,
      denialReason: decision.ok ? null : decision.denial.reason,
    });

    bookkeeping.lastFiredAtMs = nowMs;
    bookkeeping.fireTimestampsMs.push(nowMs);
    bookkeeping.recentSignatures.push({ signature, atMs: nowMs });
    if (bookkeeping.recentSignatures.length > SIGNATURE_CAPACITY) {
      bookkeeping.recentSignatures.shift();
    }
    if (decision.ok && decision.instance !== null) {
      bookkeeping.activeAgentIds.add(decision.instance.agentId);
      bookkeeping.pendingGrants.push({ agentId: decision.instance.agentId, atMs: nowMs });
    }
    entry.rule = withStats(rule, (stats) => ({
      ...stats,
      fired: stats.fired + 1,
      lastFiredAt: nowIso,
    }));
    this.fireRecords.push(fire);
    if (this.fireRecords.length > FIRE_RECORD_CAPACITY) this.fireRecords.shift();
    this.deps.bus.publish('trigger.fired', {
      fireId,
      triggerId: rule.triggerId,
      sourceEventId: source.sourceEventId,
      sourceKind: source.kind,
      templateSlug: rule.render.templateSlug,
      spawnRequestId: fire.spawnRequestId,
      denied: fire.denied,
      denialReason: fire.denialReason,
    }, {
      actor: { kind: 'trigger', triggerId: rule.triggerId },
      correlationId: source.sourceEventId,
      tenantId: rule.tenantId,
    });
    return fire;
  }

  /** Run spawner.spawn defensively: a throwing spawner becomes a denial. */
  private runSpawn(request: SpawnRequest): ReturnType<SpawnerService['spawn']> {
    try {
      return this.deps.spawner.spawn(request);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        denial: { reason: 'invalid_spec', detail, policySnapshot: {} },
        instance: null,
      };
    }
  }

  /** Build the SpawnRequest for one fire. */
  private buildSpawnRequest(rule: TriggerRule, mission: MissionDraft, spec: AgentSpec, fireId: PrefixedId, source: FireSource, nowIso: string): SpawnRequest {
    return {
      requestId: newId('spawn', nextSeq()),
      origin: { kind: 'trigger', triggerId: rule.triggerId, fireId },
      spec,
      mission: {
        instruction: mission.instruction,
        context: mission.contextRecord,
        successCriteria: mission.criteria,
      },
      requestedSpawnPolicy: spec.resolved.spawnPolicy,
      requestedAt: nowIso,
      priority: rule.render.priority,
      tenantId: rule.tenantId,
      correlationId: source.sourceEventId,
    };
  }

  /** Compile the render recipe; failures become compile_error detail. */
  private compileSpec(rule: TriggerRule, promptVars: Readonly<Record<string, string>>): { ok: true; spec: AgentSpec } | { ok: false; error: string } {
    try {
      const result = this.deps.templates.compile(rule.render.templateSlug, rule.render.overrides, promptVars);
      if (result.ok) return { ok: true, spec: result.spec };
      const detail = result.errors.map((error) => `${error.path}: ${error.message}`).join('; ');
      return { ok: false, error: detail.length > 0 ? detail : 'template compilation rejected' };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { ok: false, error: `template compile threw: ${detail}` };
    }
  }

  /** Render the mission draft (instruction + criteria strict, context soft). */
  private renderMission(rule: TriggerRule, context: DslContext): MissionDraft | MissionRenderError {
    const instruction = renderPlaceholders(rule.render.instructionTemplate, context);
    if (!instruction.ok) return { ok: false, error: instruction.error };
    const criteria: string[] = [];
    for (const criterion of rule.render.successCriteria) {
      const rendered = renderPlaceholders(criterion, context);
      if (!rendered.ok) return { ok: false, error: rendered.error };
      criteria.push(rendered.text);
    }
    const contextRecord: Record<string, string> = {};
    for (const [key, path] of Object.entries(rule.render.contextPaths)) {
      const resolution = resolvePathValue(path.split('.'), context);
      // Context paths are SOFT: unresolved optional data renders empty.
      contextRecord[key] = resolution.error !== null ? '' : renderDslValue(resolution.value);
    }
    return {
      ok: true,
      instruction: instruction.text,
      contextRecord: Object.freeze(contextRecord),
      criteria: Object.freeze(criteria),
    };
  }

  /** The capacity stage: maxActiveAgents, then the maxPending grant cap. */
  private capacityProblem(entry: RuleEntry, rule: TriggerRule, nowMs: number): string | null {
    const bookkeeping = entry.bookkeeping;
    if (rule.firePolicy.maxActiveAgents > 0
      && bookkeeping.activeAgentIds.size >= rule.firePolicy.maxActiveAgents) {
      return `active agents from this trigger at cap (${bookkeeping.activeAgentIds.size} >= ${rule.firePolicy.maxActiveAgents})`;
    }
    if (rule.firePolicy.maxPending > 0) {
      bookkeeping.pendingGrants = bookkeeping.pendingGrants.filter(
        (grant) => nowMs - grant.atMs < RATE_WINDOW_MS,
      );
      if (bookkeeping.pendingGrants.length >= rule.firePolicy.maxPending) {
        return `pending grants in the last 60s at cap (${bookkeeping.pendingGrants.length} >= ${rule.firePolicy.maxPending})`;
      }
    }
    return null;
  }

  /** Drop dedup signatures outside the window. */
  private pruneSignatures(bookkeeping: RuleBookkeeping, windowMs: number, nowMs: number): void {
    if (windowMs <= 0) {
      bookkeeping.recentSignatures.length = 0;
      return;
    }
    bookkeeping.recentSignatures = bookkeeping.recentSignatures.filter(
      (candidate) => nowMs - candidate.atMs < windowMs,
    );
  }

  /** Drop fire timestamps outside the rolling 60s rate window. */
  private pruneRateWindow(bookkeeping: RuleBookkeeping, nowMs: number): void {
    bookkeeping.fireTimestampsMs = bookkeeping.fireTimestampsMs.filter(
      (stamp) => nowMs - stamp < RATE_WINDOW_MS,
    );
  }

  /** Release capacity tracking for one terminated agent. */
  private noteTermination(agentId: string): void {
    for (const entry of this.entries.values()) {
      const bookkeeping = entry.bookkeeping;
      bookkeeping.activeAgentIds.delete(agentId);
      bookkeeping.pendingGrants = bookkeeping.pendingGrants.filter(
        (grant) => grant.agentId !== agentId,
      );
    }
  }

  /** -------------------------------------------------------------------
   * Stats + suppression plumbing
   * ----------------------------------------------------------------- */

  /** Count a pattern/tenant match. */
  private bumpMatched(entry: RuleEntry): void {
    const nowIso = this.deps.clock.now();
    entry.rule = withStats(entry.rule, (stats) => ({
      ...stats,
      matched: stats.matched + 1,
      lastMatchedAt: nowIso,
    }));
  }

  /** Count a condition pass. */
  private bumpConditionPassed(entry: RuleEntry): void {
    entry.rule = withStats(entry.rule, (stats) => ({
      ...stats,
      conditionPassed: stats.conditionPassed + 1,
    }));
  }

  /**
   * Record + publish one suppression. Cooldown and dedup also publish
   * their dedicated events before the generic `trigger.suppressed`.
   */
  private suppress(entry: RuleEntry, reason: TriggerSuppression, source: FireSource, detail: string | null): void {
    const rule = entry.rule;
    const payload = {
      triggerId: rule.triggerId,
      sourceKind: source.kind,
      sourceEventId: source.sourceEventId,
      reason,
      detail,
    };
    const options = {
      actor: { kind: 'trigger' as const, triggerId: rule.triggerId },
      correlationId: source.sourceEventId,
      tenantId: rule.tenantId,
    };
    if (reason === 'cooldown') {
      entry.rule = withStats(rule, (stats) => ({ ...stats, suppressedByCooldown: stats.suppressedByCooldown + 1 }));
      this.deps.bus.publish('trigger.cooldown_blocked', payload, options);
    } else if (reason === 'dedup') {
      entry.rule = withStats(rule, (stats) => ({ ...stats, suppressedByDedup: stats.suppressedByDedup + 1 }));
      this.deps.bus.publish('trigger.dedup_blocked', payload, options);
    } else if (reason === 'rate_limit') {
      entry.rule = withStats(rule, (stats) => ({ ...stats, suppressedByRateLimit: stats.suppressedByRateLimit + 1 }));
    } else if (reason === 'capacity') {
      entry.rule = withStats(rule, (stats) => ({ ...stats, suppressedByCapacity: stats.suppressedByCapacity + 1 }));
    }
    this.deps.bus.publish('trigger.suppressed', payload, options);
  }

  /** Build the condition context for one rule (event may be null). */
  private conditionContext(rule: TriggerRule, event: AgentEvent | null): DslContext {
    return {
      event: event === null ? null : {
        name: event.name,
        priority: event.priority,
        tenant: event.tenantId,
        actor: event.actor,
        payload: event.payload,
      },
      rule: {
        triggerId: rule.triggerId,
        name: rule.name,
        kind: rule.kind,
        tenantId: rule.tenantId,
        enabled: rule.enabled,
        priority: rule.render.priority,
        description: rule.description,
      },
      metrics: this.metricsRoot,
      world: this.deps.world ?? {},
      env: this.deps.env ?? {},
    };
  }

  /** -------------------------------------------------------------------
   * Validation (register + update share this)
   * ----------------------------------------------------------------- */

  /** Validate a full rule candidate; returns every problem found. */
  private validateCandidate(candidate: TriggerRuleInput): string[] {
    const problems: string[] = [];
    if (candidate.name.trim().length < 3) {
      problems.push('name must be at least 3 characters');
    }
    if (candidate.tenantId.trim().length === 0) {
      problems.push('tenantId must not be empty');
    }
    if (candidate.createdBy.trim().length === 0) {
      problems.push('createdBy must not be empty');
    }
    if (candidate.description.trim().length === 0) {
      problems.push('description must not be empty');
    }
    problems.push(...validateCondition(candidate.condition));
    problems.push(...validateFirePolicy(candidate.firePolicy));
    problems.push(...validateRender(candidate.render));
    problems.push(...validateMatch(candidate.kind, candidate.match));
    return problems;
  }
}

/** Fresh bookkeeping for a newly registered rule. */
function freshBookkeeping(): RuleBookkeeping {
  return {
    lastFiredAtMs: null,
    recentSignatures: [],
    fireTimestampsMs: [],
    activeAgentIds: new Set<string>(),
    pendingGrants: [],
    thresholdArmed: true,
    thresholdBreachedSinceMs: null,
  };
}

/** Copy-on-write stats mutation (rules are frozen). */
function withStats(rule: TriggerRule, mutate: (stats: TriggerStats) => TriggerStats): TriggerRule {
  return Object.freeze({ ...rule, stats: Object.freeze(mutate(rule.stats)) });
}

/** The condition must parse with ZERO errors. */
function validateCondition(condition: string): string[] {
  const parsed = parseExpression(condition);
  if (!parsed.ok) {
    const first = parsed.errors[0]?.message ?? 'parse error';
    return [`condition does not compile: ${first} (at position ${parsed.errors[0]?.pos ?? 0})`];
  }
  return [];
}

/** FirePolicy sanity: non-negative windows, ≥ 1 fire per minute. */
function validateFirePolicy(policy: FirePolicy): string[] {
  const problems: string[] = [];
  if (!Number.isFinite(policy.cooldownMs) || policy.cooldownMs < 0) {
    problems.push('firePolicy.cooldownMs must be a non-negative number of milliseconds');
  }
  if (!Number.isFinite(policy.dedupWindowMs) || policy.dedupWindowMs < 0) {
    problems.push('firePolicy.dedupWindowMs must be a non-negative number of milliseconds');
  }
  if (!Number.isInteger(policy.maxFiresPerMinute) || policy.maxFiresPerMinute < 1) {
    problems.push('firePolicy.maxFiresPerMinute must be an integer of at least 1');
  }
  if (!Number.isInteger(policy.maxActiveAgents) || policy.maxActiveAgents < 0) {
    problems.push('firePolicy.maxActiveAgents must be a non-negative integer (0 = unlimited)');
  }
  if (!Number.isInteger(policy.maxPending) || policy.maxPending < 0) {
    problems.push('firePolicy.maxPending must be a non-negative integer (0 = unlimited)');
  }
  return problems;
}

/** Render sanity: a real slug and a non-empty instruction template. */
function validateRender(render: TriggerRender): string[] {
  const problems: string[] = [];
  if (!isTemplateSlug(render.templateSlug)) {
    problems.push('render.templateSlug must be a lowercase slug of at least 3 characters');
  }
  if (render.instructionTemplate.trim().length === 0) {
    problems.push('render.instructionTemplate must not be empty');
  }
  return problems;
}

/** Kind/match coherence, including per-kind spec validation. */
function validateMatch(kind: TriggerKind, match: TriggerMatch): string[] {
  const problems: string[] = [];
  if (match.kind !== kind) {
    problems.push(`match discriminator '${match.kind}' does not fit trigger kind '${kind}'`);
    return problems;
  }
  switch (match.kind) {
    case 'event': {
      if (match.event.pattern.trim().length === 0) {
        problems.push('event pattern must not be empty');
      }
      break;
    }
    case 'cron': {
      const parsed = parseCron(match.cron.expression);
      if (!parsed.ok) {
        const first = parsed.errors[0];
        problems.push(`cron expression invalid: ${first?.message ?? 'parse error'}`);
      }
      if (match.cron.timezone.trim().length === 0) {
        problems.push('cron timezone must not be empty');
      }
      break;
    }
    case 'webhook': {
      if (!isTemplateSlug(match.webhook.endpointSlug)) {
        problems.push('webhook endpointSlug must be a lowercase slug of at least 3 characters');
      }
      match.webhook.preconditions.forEach((precondition, index) => {
        const parsed = parseExpression(precondition);
        if (!parsed.ok) {
          const first = parsed.errors[0]?.message ?? 'parse error';
          problems.push(`webhook precondition ${index + 1} does not compile: ${first}`);
        }
      });
      break;
    }
    case 'threshold': {
      if (match.threshold.metric.trim().length === 0) {
        problems.push('threshold metric must not be empty');
      }
      if (!Number.isFinite(match.threshold.threshold)) {
        problems.push('threshold.threshold must be a finite number');
      }
      if (!Number.isFinite(match.threshold.sustainedMs) || match.threshold.sustainedMs < 0) {
        problems.push('threshold.sustainedMs must be a non-negative number of milliseconds');
      }
      if (!Number.isFinite(match.threshold.resetThreshold)) {
        problems.push('threshold.resetThreshold must be a finite number');
      }
      if (match.threshold.comparator === '>' || match.threshold.comparator === '>=') {
        if (match.threshold.resetThreshold >= match.threshold.threshold) {
          problems.push("threshold.resetThreshold must be below threshold for '>' comparators (hysteresis)");
        }
      } else if (match.threshold.resetThreshold <= match.threshold.threshold) {
        problems.push("threshold.resetThreshold must be above threshold for '<' comparators (hysteresis)");
      }
      break;
    }
    case 'manual':
      break;
  }
  return problems;
}

/** Factory matching the house service pattern. */
export function createTriggerService(deps: TriggerDeps): TriggerService {
  return new TriggerServiceImpl(deps);
}
