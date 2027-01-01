import type { EngineId } from '@shared/engines'
import { isSubagentRole } from '../subagents/roles'
import {
  EVENT_SEVERITIES,
  EVENT_SEVERITY_RANK,
  EVENT_SWARM_TYPES,
  EventSwarmError,
  PERMISSION_MODE_RANK,
  type EventSpawnRule,
  type EventSpawnRuleInput,
  type RuleEvaluationOutcome,
  type RuleSourceFilter,
  type RuleSuppressionReason,
  type SerializedRuleSummary,
  type SwarmEvent
} from './types'

const VALID_EVENT_TYPES: ReadonlySet<string> = new Set(EVENT_SWARM_TYPES)
const VALID_SEVERITIES: ReadonlySet<string> = new Set(EVENT_SEVERITIES)
const ROLLING_HOUR_MS = 3_600_000
const DEFAULT_MAX_DEDUPE_KEYS = 2_048

const SUPPRESSION_KEYS: readonly RuleSuppressionReason[] = [
  'disabled',
  'engine_mismatch',
  'event_type_mismatch',
  'severity_below_min',
  'source_mismatch',
  'predicate_false',
  'deduped',
  'cooldown',
  'rate_limited'
]

function emptySuppressionCounters(): Record<RuleSuppressionReason, number> {
  return {
    disabled: 0,
    engine_mismatch: 0,
    event_type_mismatch: 0,
    severity_below_min: 0,
    source_mismatch: 0,
    predicate_false: 0,
    deduped: 0,
    cooldown: 0,
    rate_limited: 0
  }
}

function isEngineId(value: unknown): value is EngineId {
  return value === 'personal' || value === 'work'
}

function matchesSource(source: string, filter?: RuleSourceFilter): boolean {
  if (filter === undefined) return true
  if (typeof filter === 'function') {
    try {
      return Boolean(filter(source))
    } catch {
      return false
    }
  }
  if (filter instanceof RegExp) {
    filter.lastIndex = 0
    return filter.test(source)
  }
  if (filter.length === 0) return true
  const normalized = source.toLowerCase()
  return filter.some((entry) => entry.trim().toLowerCase() === normalized)
}

/**
 * Built-in sensible default rules across WorkSpace and PersonalSpace.
 * Every rule ships `enabled: false` (opt-in) and strictly respects engine
 * isolation (`engine === targetEngine`) and quiet hours.
 */
export const BUILT_IN_RULES: readonly EventSpawnRuleInput[] = Object.freeze([
  {
    id: 'builtin.work.run-failed-diagnostics',
    name: 'Run failure diagnostics',
    description: 'Spawns an engineering diagnostics helper when a WorkSpace run fails.',
    enabled: false,
    engine: 'work',
    targetEngine: 'work',
    eventTypes: ['run.failed'],
    minSeverity: 'warning',
    targetRole: 'engineering',
    targetPermissionMode: 'plan',
    instructionTemplate: (event) =>
      `Diagnose the failed WorkSpace run from "${event.source}" (event ${event.id}). Inspect error context: ${JSON.stringify(event.payload)}. Return root cause hypothesis and smallest safe fix.`,
    dedupeMs: 60_000,
    cooldownMs: 120_000,
    maxSpawnsPerHour: 6,
    priority: 90,
    respectQuietHours: true,
    builtIn: true
  },
  {
    id: 'builtin.work.goal-stalled-unblock',
    name: 'Goal stalled unblock planner',
    description: 'Spawns a research helper to diagnose blockers and propose an unblock plan.',
    enabled: false,
    engine: 'work',
    targetEngine: 'work',
    eventTypes: ['goal.stalled'],
    minSeverity: 'warning',
    targetRole: 'research',
    targetPermissionMode: 'plan',
    instructionTemplate: (event) =>
      `A WorkSpace goal stalled (event ${event.id}, source "${event.source}"). Context: ${JSON.stringify(event.payload)}. Identify the blocker and propose concrete unblock steps.`,
    dedupeMs: 300_000,
    cooldownMs: 300_000,
    maxSpawnsPerHour: 4,
    priority: 70,
    respectQuietHours: true,
    builtIn: true
  },
  {
    id: 'builtin.work.approval-expired-escalation',
    name: 'Approval expiry escalation reporter',
    description: 'Summarizes expired WorkSpace approvals and surfaces escalation context.',
    enabled: false,
    engine: 'work',
    targetEngine: 'work',
    eventTypes: ['approval.expired'],
    minSeverity: 'warning',
    targetRole: 'operations',
    targetPermissionMode: 'plan',
    instructionTemplate: (event) =>
      `An approval expired in WorkSpace (event ${event.id}). Context: ${JSON.stringify(event.payload)}. Report what stalled, confirm no auto-approval occurred, and list next escalation options.`,
    dedupeMs: 120_000,
    cooldownMs: 120_000,
    maxSpawnsPerHour: 6,
    priority: 95,
    respectQuietHours: true,
    builtIn: true
  },
  {
    id: 'builtin.work.budget-warning-auditor',
    name: 'Budget warning cost auditor',
    description: 'Audits token and spend burn rate when a WorkSpace budget threshold fires.',
    enabled: false,
    engine: 'work',
    targetEngine: 'work',
    eventTypes: ['budget.warning'],
    minSeverity: 'warning',
    targetRole: 'finance',
    targetPermissionMode: 'plan',
    instructionTemplate: (event) =>
      `Audit WorkSpace budget usage triggered by event ${event.id}. Context: ${JSON.stringify(event.payload)}. Highlight top cost drivers and concrete cap reductions.`,
    dedupeMs: 300_000,
    cooldownMs: 600_000,
    maxSpawnsPerHour: 3,
    priority: 85,
    respectQuietHours: true,
    builtIn: true
  },
  {
    id: 'builtin.work.file-changed-review',
    name: 'File change lint/review watcher',
    description: 'Runs a bounded read-only verification pass when watched WorkSpace files change.',
    enabled: false,
    engine: 'work',
    targetEngine: 'work',
    eventTypes: ['file.changed'],
    minSeverity: 'info',
    targetRole: 'verify',
    targetPermissionMode: 'plan',
    instructionTemplate: (event) =>
      `Review changed WorkSpace file(s) from "${event.source}" (event ${event.id}). Payload: ${JSON.stringify(event.payload)}. Flag syntax, lint, or boundary issues without mutating files.`,
    dedupeMs: 30_000,
    cooldownMs: 60_000,
    maxSpawnsPerHour: 12,
    priority: 40,
    respectQuietHours: true,
    builtIn: true
  },
  {
    id: 'builtin.personal.timer-fired-briefing',
    name: 'Scheduled personal briefing',
    description: 'Prepares a concise local-only briefing when a PersonalSpace timer fires.',
    enabled: false,
    engine: 'personal',
    targetEngine: 'personal',
    eventTypes: ['timer.fired'],
    minSeverity: 'info',
    targetRole: 'research',
    targetPermissionMode: 'plan',
    instructionTemplate: (event) =>
      `Prepare a short, calm PersonalSpace briefing for timer event ${event.id}. Context: ${JSON.stringify(event.payload)}. Keep all data strictly local.`,
    dedupeMs: 300_000,
    cooldownMs: 600_000,
    maxSpawnsPerHour: 4,
    priority: 50,
    respectQuietHours: true,
    builtIn: true
  },
  {
    id: 'builtin.personal.run-failed-diagnostics',
    name: 'Personal run failure check',
    description: 'Analyzes a failed PersonalSpace task locally and summarizes plain-language next steps.',
    enabled: false,
    engine: 'personal',
    targetEngine: 'personal',
    eventTypes: ['run.failed'],
    minSeverity: 'warning',
    targetRole: 'analyze',
    targetPermissionMode: 'plan',
    instructionTemplate: (event) =>
      `Analyze the failed PersonalSpace run (event ${event.id}). Context: ${JSON.stringify(event.payload)}. Explain plainly what went wrong and suggest a safe retry.`,
    dedupeMs: 120_000,
    cooldownMs: 180_000,
    maxSpawnsPerHour: 4,
    priority: 80,
    respectQuietHours: true,
    builtIn: true
  },
  {
    id: 'builtin.personal.goal-stalled-planner',
    name: 'Personal stalled goal helper',
    description: 'Breaks a stalled personal goal into small calm next steps.',
    enabled: false,
    engine: 'personal',
    targetEngine: 'personal',
    eventTypes: ['goal.stalled'],
    minSeverity: 'warning',
    targetRole: 'lead',
    targetPermissionMode: 'plan',
    instructionTemplate: (event) =>
      `A PersonalSpace goal has stalled (event ${event.id}). Context: ${JSON.stringify(event.payload)}. Propose 2-3 small, reversible next steps.`,
    dedupeMs: 300_000,
    cooldownMs: 300_000,
    maxSpawnsPerHour: 3,
    priority: 65,
    respectQuietHours: true,
    builtIn: true
  },
  {
    id: 'builtin.personal.budget-warning-auditor',
    name: 'Personal budget check',
    description: 'Reviews PersonalSpace spending/token usage when a budget threshold is reached.',
    enabled: false,
    engine: 'personal',
    targetEngine: 'personal',
    eventTypes: ['budget.warning'],
    minSeverity: 'warning',
    targetRole: 'finance',
    targetPermissionMode: 'plan',
    instructionTemplate: (event) =>
      `Review PersonalSpace budget warning (event ${event.id}). Context: ${JSON.stringify(event.payload)}. Summarize usage clearly and suggest a sensible cap.`,
    dedupeMs: 300_000,
    cooldownMs: 600_000,
    maxSpawnsPerHour: 2,
    priority: 80,
    respectQuietHours: true,
    builtIn: true
  },
  {
    id: 'builtin.personal.approval-expired-notice',
    name: 'Personal approval expiry note',
    description: 'Notes an expired PersonalSpace confirmation without ever auto-approving.',
    enabled: false,
    engine: 'personal',
    targetEngine: 'personal',
    eventTypes: ['approval.expired'],
    minSeverity: 'warning',
    targetRole: 'operations',
    targetPermissionMode: 'plan',
    instructionTemplate: (event) =>
      `An approval expired in PersonalSpace (event ${event.id}). Context: ${JSON.stringify(event.payload)}. Confirm it failed closed and explain how to re-run safely.`,
    dedupeMs: 120_000,
    cooldownMs: 180_000,
    maxSpawnsPerHour: 4,
    priority: 90,
    respectQuietHours: true,
    builtIn: true
  }
])

export function createDefaultRules(
  enable?: boolean | readonly string[]
): EventSpawnRuleInput[] {
  const enableSet = Array.isArray(enable) ? new Set(enable) : null
  return BUILT_IN_RULES.map((rule) => ({
    ...rule,
    eventTypes: [...rule.eventTypes],
    enabled: enable === true ? true : enableSet ? enableSet.has(rule.id) : false
  }))
}

export function serializeRule(rule: EventSpawnRule): SerializedRuleSummary {
  return {
    id: rule.id,
    name: rule.name,
    description: rule.description,
    enabled: rule.enabled,
    engine: rule.engine,
    targetEngine: rule.targetEngine,
    eventTypes: [...rule.eventTypes],
    minSeverity: rule.minSeverity,
    targetRole: rule.targetRole,
    targetPermissionMode: rule.targetPermissionMode,
    dedupeMs: rule.dedupeMs,
    cooldownMs: rule.cooldownMs,
    maxSpawnsPerHour: rule.maxSpawnsPerHour,
    priority: rule.priority,
    respectQuietHours: rule.respectQuietHours,
    builtIn: rule.builtIn
  }
}

export function renderRuleInstruction(
  rule: EventSpawnRule,
  event: Readonly<SwarmEvent>
): string {
  if (typeof rule.instructionTemplate === 'function') {
    return rule.instructionTemplate(event).trim()
  }
  return rule.instructionTemplate
    .replaceAll('{{eventId}}', event.id)
    .replaceAll('{{type}}', event.type)
    .replaceAll('{{engine}}', event.engine)
    .replaceAll('{{source}}', event.source)
    .replaceAll('{{severity}}', event.severity)
    .trim()
}

export interface RuleEngineOptions {
  clock?: () => number
  maxDedupeKeys?: number
  rules?: readonly EventSpawnRuleInput[]
}

/**
 * Declarative event -> sub-agent rule matcher enforcing:
 * - strict engine scoping (`personal` never spawns `work` and vice versa)
 * - predicate filtering (eventTypes, minSeverity, sourceFilter, custom predicate)
 * - per-rule deduplication window, cooldown, rolling-hour rate limit, priority
 */
export class RuleEngine {
  private readonly clock: () => number
  private readonly maxDedupeKeys: number
  private readonly rules = new Map<string, EventSpawnRule>()
  private readonly dedupeTimestamps = new Map<string, number>()
  private readonly lastSpawnAt = new Map<string, number>()
  private readonly spawnHistory = new Map<string, number[]>()
  private readonly suppressed = emptySuppressionCounters()

  constructor(options: RuleEngineOptions = {}) {
    this.clock = options.clock ?? (() => Date.now())
    this.maxDedupeKeys = Math.max(64, Math.floor(options.maxDedupeKeys ?? DEFAULT_MAX_DEDUPE_KEYS))
    if (options.rules) {
      for (const rule of options.rules) {
        this.register(rule)
      }
    }
  }

  register(input: EventSpawnRuleInput): EventSpawnRule {
    const rule = this.validateAndNormalize(input)
    this.rules.set(rule.id, rule)
    return rule
  }

  remove(ruleId: string): boolean {
    const deleted = this.rules.delete(ruleId)
    if (deleted) {
      this.lastSpawnAt.delete(ruleId)
      this.spawnHistory.delete(ruleId)
      const prefix = `${ruleId}::`
      for (const key of this.dedupeTimestamps.keys()) {
        if (key.startsWith(prefix)) this.dedupeTimestamps.delete(key)
      }
    }
    return deleted
  }

  setEnabled(ruleId: string, enabled: boolean): EventSpawnRule {
    const rule = this.rules.get(ruleId)
    if (!rule) {
      throw new EventSwarmError('INVALID_RULE', `Unknown rule "${ruleId}".`, { ruleId })
    }
    const updated: EventSpawnRule = { ...rule, enabled }
    this.rules.set(ruleId, updated)
    return updated
  }

  get(ruleId: string): EventSpawnRule | undefined {
    return this.rules.get(ruleId)
  }

  list(filter?: { engine?: EngineId; enabled?: boolean }): EventSpawnRule[] {
    const items: EventSpawnRule[] = []
    for (const rule of this.rules.values()) {
      if (filter?.engine !== undefined && rule.engine !== filter.engine) continue
      if (filter?.enabled !== undefined && rule.enabled !== filter.enabled) continue
      items.push(rule)
    }
    return items.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))
  }

  /**
   * Evaluate every registered rule against `event`, sorted highest priority first.
   * Pure with respect to cooldown/dedupe/rate-limit timestamps; callers commit
   * matches via `recordDedupe` / `recordSpawn` so rejected spawns never burn quota.
   */
  evaluate(event: Readonly<SwarmEvent>, nowMs = this.clock()): RuleEvaluationOutcome[] {
    const sorted = this.list()
    const outcomes: RuleEvaluationOutcome[] = []

    for (const rule of sorted) {
      const reason = this.checkSuppression(rule, event, nowMs)
      if (reason) {
        this.suppressed[reason] += 1
        outcomes.push({ rule, matched: false, reason })
      } else {
        outcomes.push({ rule, matched: true })
      }
    }
    return outcomes
  }

  /** Record a dedupe key for a matched rule so duplicate bursts are suppressed. */
  recordDedupe(ruleId: string, event: Readonly<SwarmEvent>, atMs = this.clock()): void {
    const key = this.dedupeCompositeKey(ruleId, event)
    this.dedupeTimestamps.delete(key)
    this.dedupeTimestamps.set(key, atMs)
    this.pruneDedupe(atMs)
  }

  /** Record an actual spawn timestamp for cooldown and rolling-hour rate limit accounting. */
  recordSpawn(ruleId: string, atMs = this.clock()): void {
    this.lastSpawnAt.set(ruleId, atMs)
    const history = this.pruneRuleHistory(ruleId, atMs)
    history.push(atMs)
    this.spawnHistory.set(ruleId, history)
  }

  /** Re-check cooldown and rolling-hour limit right before accepting a deferred/suggested proposal. */
  canSpawnRule(
    ruleId: string,
    atMs = this.clock()
  ): { allowed: boolean; reason?: 'cooldown' | 'rate_limited' | 'disabled' } {
    const rule = this.rules.get(ruleId)
    if (!rule || !rule.enabled) return { allowed: false, reason: 'disabled' }
    if (rule.cooldownMs > 0) {
      const last = this.lastSpawnAt.get(ruleId)
      if (last !== undefined && atMs - last < rule.cooldownMs) {
        this.suppressed.cooldown += 1
        return { allowed: false, reason: 'cooldown' }
      }
    }
    const recent = this.pruneRuleHistory(ruleId, atMs)
    if (recent.length >= rule.maxSpawnsPerHour) {
      this.suppressed.rate_limited += 1
      return { allowed: false, reason: 'rate_limited' }
    }
    return { allowed: true }
  }

  getSuppressionStats(): Record<RuleSuppressionReason, number> {
    const copy = emptySuppressionCounters()
    for (const key of SUPPRESSION_KEYS) copy[key] = this.suppressed[key]
    return copy
  }

  clearState(): void {
    this.dedupeTimestamps.clear()
    this.lastSpawnAt.clear()
    this.spawnHistory.clear()
    for (const key of SUPPRESSION_KEYS) this.suppressed[key] = 0
  }

  private checkSuppression(
    rule: EventSpawnRule,
    event: Readonly<SwarmEvent>,
    nowMs: number
  ): RuleSuppressionReason | null {
    if (!rule.enabled) return 'disabled'
    // Hard engine boundary: a personal event NEVER matches a work rule or vice versa.
    if (rule.engine !== event.engine || rule.targetEngine !== event.engine) {
      return 'engine_mismatch'
    }
    if (!rule.eventTypes.includes(event.type)) return 'event_type_mismatch'
    if (EVENT_SEVERITY_RANK[event.severity] < EVENT_SEVERITY_RANK[rule.minSeverity]) {
      return 'severity_below_min'
    }
    if (!matchesSource(event.source, rule.sourceFilter)) return 'source_mismatch'
    if (rule.predicate) {
      try {
        if (!rule.predicate(event)) return 'predicate_false'
      } catch {
        return 'predicate_false'
      }
    }
    if (rule.dedupeMs > 0) {
      const last = this.dedupeTimestamps.get(this.dedupeCompositeKey(rule.id, event))
      if (last !== undefined && nowMs - last < rule.dedupeMs) return 'deduped'
    }
    if (rule.cooldownMs > 0) {
      const lastSpawn = this.lastSpawnAt.get(rule.id)
      if (lastSpawn !== undefined && nowMs - lastSpawn < rule.cooldownMs) return 'cooldown'
    }
    const recent = this.pruneRuleHistory(rule.id, nowMs)
    if (recent.length >= rule.maxSpawnsPerHour) return 'rate_limited'
    return null
  }

  private validateAndNormalize(input: EventSpawnRuleInput): EventSpawnRule {
    if (!input || typeof input.id !== 'string' || !input.id.trim()) {
      throw new EventSwarmError('INVALID_RULE', 'Rule id must be a non-empty string.')
    }
    if (!input.name || !input.name.trim()) {
      throw new EventSwarmError('INVALID_RULE', `Rule "${input.id}" requires a non-empty name.`)
    }
    if (!isEngineId(input.engine)) {
      throw new EventSwarmError(
        'INVALID_RULE',
        `Rule "${input.id}" has invalid engine "${String(input.engine)}".`
      )
    }
    const targetEngine = input.targetEngine ?? input.engine
    if (!isEngineId(targetEngine)) {
      throw new EventSwarmError(
        'INVALID_RULE',
        `Rule "${input.id}" has invalid targetEngine "${String(targetEngine)}".`
      )
    }
    if (targetEngine !== input.engine) {
      throw new EventSwarmError(
        'CROSS_ENGINE_SPAWN_FORBIDDEN',
        `Rule "${input.id}" attempts to spawn "${targetEngine}" agent from "${input.engine}" event.`,
        { ruleId: input.id, engine: input.engine, targetEngine }
      )
    }
    if (!Array.isArray(input.eventTypes) || input.eventTypes.length === 0) {
      throw new EventSwarmError(
        'INVALID_RULE',
        `Rule "${input.id}" must declare at least one eventType.`
      )
    }
    for (const type of input.eventTypes) {
      if (!VALID_EVENT_TYPES.has(type)) {
        throw new EventSwarmError(
          'INVALID_RULE',
          `Rule "${input.id}" references unsupported eventType "${String(type)}".`
        )
      }
    }
    const minSeverity = input.minSeverity ?? 'info'
    if (!VALID_SEVERITIES.has(minSeverity)) {
      throw new EventSwarmError(
        'INVALID_RULE',
        `Rule "${input.id}" has invalid minSeverity "${String(minSeverity)}".`
      )
    }
    if (!isSubagentRole(input.targetRole)) {
      throw new EventSwarmError(
        'INVALID_RULE',
        `Rule "${input.id}" has invalid targetRole "${String(input.targetRole)}".`
      )
    }
    const targetPermissionMode = input.targetPermissionMode ?? 'plan'
    if (!(targetPermissionMode in PERMISSION_MODE_RANK)) {
      throw new EventSwarmError(
        'INVALID_RULE',
        `Rule "${input.id}" has invalid targetPermissionMode "${String(targetPermissionMode)}".`
      )
    }
    const maxSpawnsPerHour = input.maxSpawnsPerHour ?? 10
    if (!Number.isInteger(maxSpawnsPerHour) || maxSpawnsPerHour < 1) {
      throw new EventSwarmError(
        'INVALID_RULE',
        `Rule "${input.id}" maxSpawnsPerHour must be a positive integer.`
      )
    }
    const dedupeMs = Math.max(0, Math.floor(input.dedupeMs ?? 60_000))
    const cooldownMs = Math.max(0, Math.floor(input.cooldownMs ?? 30_000))
    const priority = Number.isFinite(input.priority) ? Number(input.priority) : 50

    return {
      id: input.id.trim(),
      name: input.name.trim(),
      description: input.description?.trim() ?? '',
      enabled: input.enabled ?? true,
      engine: input.engine,
      targetEngine,
      eventTypes: [...new Set(input.eventTypes)],
      minSeverity,
      sourceFilter: input.sourceFilter,
      predicate: input.predicate,
      targetRole: input.targetRole,
      targetPermissionMode,
      requestedTools: input.requestedTools ? [...input.requestedTools] : undefined,
      instructionTemplate: input.instructionTemplate,
      dedupeMs,
      cooldownMs,
      maxSpawnsPerHour,
      priority,
      respectQuietHours: input.respectQuietHours ?? true,
      builtIn: input.builtIn ?? false
    }
  }

  private dedupeCompositeKey(ruleId: string, event: Readonly<SwarmEvent>): string {
    return `${ruleId}::${event.engine}::${event.dedupeKey}`
  }

  private pruneRuleHistory(ruleId: string, nowMs: number): number[] {
    const cutoff = nowMs - ROLLING_HOUR_MS
    const list = this.spawnHistory.get(ruleId)
    if (!list) return []
    const kept = list.filter((ts) => ts > cutoff)
    if (kept.length === 0) this.spawnHistory.delete(ruleId)
    else this.spawnHistory.set(ruleId, kept)
    return kept
  }

  private pruneDedupe(nowMs: number): void {
    if (this.dedupeTimestamps.size <= this.maxDedupeKeys) return
    // Evict entries older than a rolling hour first, then oldest inserted keys.
    const cutoff = nowMs - ROLLING_HOUR_MS
    for (const [key, ts] of this.dedupeTimestamps) {
      if (ts <= cutoff) this.dedupeTimestamps.delete(key)
      if (this.dedupeTimestamps.size <= this.maxDedupeKeys) return
    }
    while (this.dedupeTimestamps.size > this.maxDedupeKeys) {
      const oldest = this.dedupeTimestamps.keys().next()
      if (oldest.done) break
      this.dedupeTimestamps.delete(oldest.value)
    }
  }
}
