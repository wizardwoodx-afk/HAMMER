/**
 * Sub-agent Switchboard — the two collaboration primitives with one
 * authority model, plus the correlated call switchboard between them.
 *
 * - **Spawn** (async delegation): validate a bounded mandate, check the
 *   delegation fences (depth, fan-out, company-wide live cap), hire an
 *   ephemeral worker through an injected port, hand it the mandate as its
 *   opening brief, and reap it when the mandate settles.
 * - **Call** (sync question): worker A asks worker B a question *inside A's
 *   own turn* and needs the answer before continuing. No new worker, no
 *   workspace, no lineage — just a correlated question/answer pair bounded
 *   by a timeout, remembered on both sides. Cycles of waits are refused by
 *   construction, and a busy target is refused honestly instead of queued.
 *
 * ## The fences (enforced in code, never in prose)
 *
 * - **Depth cap** (`maxDepth`, persisted default = the widest engine bound):
 *   the outer cap on how deep a delegation chain may go. Each spawn is also
 *   bounded by its engine's own depth policy (`DELEGATION_DEPTH_BY_ENGINE` in
 *   `agent/subagents/guards`): the Work engine admits bounded nesting, the
 *   Personal engine keeps its workers leaves. A run spawned by a staff agent
 *   is depth 0; each generation under it adds one. `depth_exceeded` names the
 *   cap that applied. A caller that names no engine gets the leaf-only
 *   default - the engine is the authority that widens delegation.
 * - **Fan-out cap** (`maxFanoutPerParent`, default 4): live children per
 *   parent, clamped by the engine's own fan-out bound.
 * - **Live cap** (`maxLiveRuns`, default 24): the whole company at once. This
 *   one is global: no engine widens it.
 * - **Attenuation only**: the mandate's tool list and writable prefixes are
 *   what the child may use, and a spawn that names the parent's own tool set
 *   refuses any mandate tool the parent does not hold (`mandate_exceeds_parent`)
 *   or a parent that does not itself hold `subagent_spawn`
 *   (`spawn_forbidden`), so a child can never hold authority the parent did
 *   not. The hired child is bound to the parent's engine at creation: a spawn
 *   that names another engine is refused (`engine_mismatch`) instead of
 *   crossing the data boundary, and a mandate that names the vault,
 *   credential or secured-memory tools is refused (`boundary_refused`).
 *
 * ## Run lifecycle
 *
 * A run is settled once (`succeeded`, `failed`, `timed_out` or `cancelled`)
 * and then reaped: the child is retired and `reapedAt` is set. Reaping never
 * overwrites the outcome in `status` (older records that stored `reaped` as a
 * status are still read as terminal). Several paths can reach the same run -
 * the outcome watcher, the parent's `subagent_settle` tool, `sweepTimeouts()`
 * and the descendant cascade - so settlement is a claim, not a check: the
 * serialized document lets exactly one path record the outcome, a repeat with
 * the same outcome is an idempotent success returning the record, and a
 * repeat with a different outcome is a typed `settle_conflict` (the recorded
 * terminal state always wins; it is never overwritten). The report is
 * delivered at most once: concurrent settlors share one delivery and the
 * durable `deliveredAt` stamp suppresses a repeat after a restart. When the
 * wiring provides the optional `awaitOutcome` port, spawn watches the
 * runner's outcome and settles automatically; without it the parent settles
 * by hand. The mandate wall clock is enforced by `sweepTimeouts()`, which
 * also runs best-effort before every spawn so the fences count live children,
 * not expired records.
 *
 * ## The call protocol
 *
 * `place()` delivers a ring brief that asks the callee to end its message
 * with `# ANSWER: <callId>`; the transcript watcher routes that marker back
 * through `answer()`. `extractCallAnswer()` is the parser for that watcher.
 * A call resolves to exactly one terminal CallRecord (completed, timeout,
 * busy, declined) and never rejects for a call-semantic outcome.
 *
 * ## Overlaps with existing services (honest map)
 *
 * - `agent/subagents/*` owns the live provider-backed run rail, the handoff
 *   guards and the durable run store. This module is the *mechanism layer*
 *   above it: fences, mandate validation, lifecycle records and the call
 *   intercom, all behind injected ports so the runner can be wired in
 *   without a second store or a second model client.
 * - `teammateProfile.ts` / `teammateExecutor.ts` own durable teammates and
 *   handoff execution. A sub-agent is ephemeral by contrast; the hire/submit
 *   ports are where the wiring connects the two.
 * - `workerPool.ts` is CPU off-threading, not delegation.
 * - `mandateStore.ts` owns human-issued durable mandates; this module's
 *   `SubagentMandate` is the per-spawn brief (objective, budget, clock,
 *   tools, paths), validated before anything is hired.
 *
 * ## Storage
 *
 * `<profile root>/subagents/switchboard.json`, written atomically through
 * `../atomic`, loaded lazily through `getPaths()` on first use, root
 * overridable for tests. Load is tolerant: a missing or corrupt document
 * starts empty; malformed entries are skipped and duplicate ids keep the
 * first record.
 *
 * Every spawn and every retire is recorded twice: in that document (the run
 * record, its lineage, its engine and `reapedAt`) and, when an audit writer is
 * available, in the runtime audit ledger. A switchboard rooted at an override
 * directory (tests) writes no audit unless one is injected; the production
 * singleton records through `runtimeAudit`. Audit failures are logged and
 * never change a spawn or reap outcome.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { RuntimeAuditEvent } from '@shared/audit'
import type { EngineId } from '@shared/engines'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { newId, nowIso, quarantineFile } from '../util'
import { assertEngineUnchanged, EngineImmutableError } from '../engines/policy'
import {
  boundaryToolRefusals,
  delegationDepthForEngine,
  delegationFanoutForEngine,
  MAX_ENGINE_DELEGATION_DEPTH
} from '../agent/subagents/guards'

/* ── Errors ─────────────────────────────────────────────────────────────── */

export type SubagentSwitchboardErrorCode =
  | 'mandate_invalid'
  | 'parent_not_found'
  | 'spawn_forbidden'
  | 'mandate_exceeds_parent'
  | 'depth_exceeded'
  | 'fanout_exceeded'
  | 'live_cap_exceeded'
  | 'engine_mismatch'
  | 'boundary_refused'
  | 'run_not_found'
  | 'run_settled'
  | 'settle_conflict'
  | 'run_forbidden'
  | 'delivery_failed'
  | 'call_self'
  | 'call_brief_invalid'
  | 'call_not_found'
  | 'storage_failed'

export class SubagentSwitchboardError extends Error {
  readonly code: SubagentSwitchboardErrorCode
  constructor(code: SubagentSwitchboardErrorCode, message: string) {
    super(message)
    this.name = 'SubagentSwitchboardError'
    this.code = code
  }
}

/* ── Contracts ─────────────────────────────────────────────────────────── */

/**
 * The bounded mandate one sub-agent is hired under: objective, budget,
 * clock, tools, writable prefixes and the shape of a good result. Validated
 * before spawn; an invalid mandate provisions nothing.
 */
export interface SubagentMandate {
  objective: string
  context: string
  /** Micro-dollar ceiling for the whole run. */
  budgetMicros: number
  /** Wall-clock ceiling in milliseconds. */
  timeoutMs: number
  /** Tools the child may use; everything else is denied. */
  allowedTools: string[]
  /** Workspace-relative path prefixes the child may write. */
  writablePrefixes: string[]
  successCriteria: string
  /** Whether the settled result must be approved before it reaches the parent. */
  resultRequiresApproval: boolean
}

export type SubagentRunStatus =
  | 'spawning'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'timed_out'
  | 'cancelled'
  | 'reaped'

/** One spawn, from hire to reap. */
export interface SubagentRunRecord {
  id: string
  parentId: string
  childAgentId: string
  /** The parent's own sub-agent run, when the parent is itself a child. */
  parentRunId: string | null
  depth: number
  /**
   * The engine the spawn was made under (the child is bound to it at
   * creation). Absent on records written before engines were recorded here;
   * a missing value is never guessed from a tool name or a path.
   */
  engineId?: EngineId
  /** The slot that produced the child name ("scout" → "scout-2"). */
  slotName: string
  mandate: SubagentMandate
  status: SubagentRunStatus
  spawnedAt: string
  startedAt: string | null
  settledAt: string | null
  reapedAt: string | null
  /**
   * When the settled report was last handed to the parent's lane. Absent on
   * records written before delivery was tracked (read as not delivered). The
   * stamp is what makes a retried settle deliver at most once after a restart:
   * a settle that loses the race to the outcome watcher still retries the
   * report only while this is null.
   */
  deliveredAt?: string | null
  result: string | null
  resultJson: unknown
  spentMicros: number
}

export type CallStatus = 'ringing' | 'answered' | 'completed' | 'timeout' | 'busy' | 'declined'

/** One synchronous call: correlated question/answer pair, timeout-bounded. */
export interface CallRecord {
  id: string
  callerId: string
  calleeId: string
  brief: string
  status: CallStatus
  timeoutMs: number
  placedAt: string
  answeredAt: string | null
  completedAt: string | null
  answer: string | null
  failureNote: string | null
}

export interface CallStackEntry {
  callId: string
  callerId: string
  calleeId: string
  placedAt: string
}

/** One worker's terminal outcome, as the runner reports it. */
export interface SubagentOutcome {
  status: 'succeeded' | 'failed' | 'timed_out' | 'cancelled'
  result: string
  resultJson?: unknown
  spentMicros?: number
}

/** The ports the switchboard needs (all injected, none imported). */
export interface SwitchboardPorts {
  /** Hires the ephemeral worker through the real registry. */
  hire(input: {
    name: string
    role: SubagentRole
    title: string
    reportsTo: string
    instructions: string
    glyph: string
    accentHue: number
    requiresApproval: boolean
    /**
     * The engine the hiring coworker runs on. The child is bound to the same
     * engine at creation (a coworker never crosses the engine boundary), so
     * a work parent hires a work child, never the personal default.
     */
    engineId?: EngineId
    /** The mandate's tool list, recorded as the child's own scope. */
    enabledTools?: string[]
  }): Promise<{ agentId: string }>
  /** Delivers a prompt to an agent's session. */
  submit(input: {
    agentId: string
    prompt: string
    refId: string | null
    lane: 'main' | 'task'
  }): Promise<{ deliveryId: string }>
  /** Retires the child record once the run settles. */
  retire(agentId: string): Promise<void>
  /**
   * Optional: stops the work still running behind a settled run (the runner's
   * provider call), so a timeout or a cancelled ancestor does not leave a
   * worker spending budget until its own clock expires. The reap calls this
   * before `retire`; failures are logged, never allowed to block the reap.
   */
  cancelRun?(input: { runId: string; agentId: string }): Promise<void> | void
  /** True when the agent is mid-turn (its lane is busy). */
  isBusy(agentId: string): Promise<boolean>
  /** Resolves an agent's manager, for escalation hints. */
  managerOf?(agentId: string): string | null
  /**
   * Optional runner bridge: resolves when the hired worker's turn ends, with
   * its outcome. When present, a spawn watches it and settles the run
   * automatically (delivering the result to the parent and reaping the
   * child); without it the parent settles by hand through `subagent_settle`.
   */
  awaitOutcome?(input: {
    runId: string
    agentId: string
    mandate: SubagentMandate
  }): Promise<SubagentOutcome>
}

export type SubagentRole = 'researcher' | 'analyst' | 'engineer' | 'writer' | 'reviewer' | 'operator'

/** The audit sink spawn/retire events are recorded into (the runtime ledger in production). */
export interface SubagentAuditWriter {
  record(event: RuntimeAuditEvent): Promise<unknown> | unknown
}

/** Runtime mirror of the role union: a caller can pass any string at runtime. */
const SUBAGENT_ROLE_VALUES: ReadonlySet<string> = new Set<SubagentRole>([
  'researcher',
  'analyst',
  'engineer',
  'writer',
  'reviewer',
  'operator'
])

/** A timer handle the switchboard can cancel (tests inject a manual one). */
export interface CallTimer {
  cancel(): void
}

export type CallScheduler = (fn: () => void, ms: number) => CallTimer

export interface SubagentSwitchboardOptions {
  /** Data root (tests). Omit to resolve through getPaths() lazily. */
  rootDir?: string
  ports: SwitchboardPorts
  /** Clock for timestamps and timeout sweeps (tests). */
  now?: () => number
  /** Timer source for call deadlines (tests inject a manual scheduler). */
  schedule?: CallScheduler
  /** Fence defaults, used when the persisted document carries none. */
  maxDepth?: number
  maxFanoutPerParent?: number
  maxLiveRuns?: number
  /** Max simultaneous calls in the live stack (default 8). */
  maxStackDepth?: number
  /** Default pickup deadline (default 30s, clamped to 1..120s). */
  defaultCallTimeoutMs?: number
  /** How long one prompt delivery (opening brief, settled result) may take
   *  before it is reported as undeliverable instead of hanging the caller
   *  (default 30s). */
  deliveryTimeoutMs?: number
  /**
   * Where spawn/retire audit events go. Omitted, the switchboard records into
   * the runtime audit ledger only when it is not rooted at an override
   * directory (a test or alternate root must never write the live ledger).
   */
  audit?: SubagentAuditWriter
}

/* ── Mandate validation ────────────────────────────────────────────────── */

const MAX_MANDATE_BUDGET_MICROS = 50_000_000 // 50 dollars
const MIN_MANDATE_TIMEOUT_MS = 5_000
const MAX_MANDATE_TIMEOUT_MS = 3_600_000
const MAX_CALL_TIMEOUT_MS = 120_000
/** Trust-boundary caps for the free-text parts of a mandate. */
const MAX_CONTEXT_CHARS = 8_000
const MAX_SUCCESS_CRITERIA_CHARS = 2_000
const MAX_ALLOWED_TOOLS = 200
const MAX_TOOL_NAME_CHARS = 120
const MAX_WRITABLE_PREFIXES = 50
const MAX_PREFIX_CHARS = 500
const MAX_SLOT_NAME_CHARS = 40
const MAX_AGENT_ID_CHARS = 200
/** A settled result larger than this is clipped: the outcome still lands. */
const MAX_SETTLE_RESULT_CHARS = 8_000
/** How long the busy probe may take before the call is refused honestly. */
const BUSY_PROBE_TIMEOUT_MS = 5_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireText(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new SubagentSwitchboardError('mandate_invalid', `${what} is required.`)
  }
  return value.trim()
}

function textList(
  value: unknown,
  what: string,
  limits: { maxEntries: number; maxLength: number }
): string[] {
  if (!Array.isArray(value)) {
    throw new SubagentSwitchboardError('mandate_invalid', `${what} must be an array of strings.`)
  }
  if (value.length > limits.maxEntries) {
    throw new SubagentSwitchboardError(
      'mandate_invalid',
      `${what} is capped at ${limits.maxEntries} entries.`
    )
  }
  const out: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      throw new SubagentSwitchboardError('mandate_invalid', `${what} entries must be non-empty strings.`)
    }
    const trimmed = entry.trim()
    if (trimmed.length > limits.maxLength) {
      throw new SubagentSwitchboardError(
        'mandate_invalid',
        `${what} entries are capped at ${limits.maxLength} characters.`
      )
    }
    if (!out.includes(trimmed)) out.push(trimmed)
  }
  return out
}

/** A slot name becomes a worker name ("scout" → "scout-2"), so it is kept to
 *  a short, filesystem- and log-safe token. */
function requireSlotName(value: unknown): string {
  const name = requireText(value, 'a slot name')
  if (name.length > MAX_SLOT_NAME_CHARS) {
    throw new SubagentSwitchboardError(
      'mandate_invalid',
      `a slot name is capped at ${MAX_SLOT_NAME_CHARS} characters.`
    )
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9 _-]*$/.test(name)) {
    throw new SubagentSwitchboardError(
      'mandate_invalid',
      'a slot name must start with a letter or digit and use only letters, digits, spaces, dashes or underscores.'
    )
  }
  return name
}

/** Engine ids are a closed set: a caller is typed, but runtime values are not. */
function requireEngineId(value: unknown, what: string): EngineId | undefined {
  if (value === undefined) return undefined
  if (value === 'personal' || value === 'work') return value
  throw new SubagentSwitchboardError(
    'mandate_invalid',
    `${what} "${String(value)}" is not a known engine.`
  )
}

/**
 * Validates a mandate with precise reasons and returns a normalized copy.
 * The caps are the ones a spawn can be trusted with alone: above them the
 * work needs a human approval, not a sub-agent.
 */
export function validateMandate(mandate: SubagentMandate): SubagentMandate {
  if (!isRecord(mandate)) {
    throw new SubagentSwitchboardError('mandate_invalid', 'a mandate object is required.')
  }
  const objective = requireText(mandate.objective, 'objective')
  if (objective.length < 8) {
    throw new SubagentSwitchboardError('mandate_invalid', 'objective must be at least 8 characters.')
  }
  if (objective.length > 400) {
    throw new SubagentSwitchboardError('mandate_invalid', 'objective must stay under 400 characters.')
  }
  const successCriteria = requireText(mandate.successCriteria, 'success criteria')
  if (successCriteria.length < 10) {
    throw new SubagentSwitchboardError(
      'mandate_invalid',
      'success criteria must be concrete (10+ characters).'
    )
  }
  if (successCriteria.length > MAX_SUCCESS_CRITERIA_CHARS) {
    throw new SubagentSwitchboardError(
      'mandate_invalid',
      `success criteria is capped at ${MAX_SUCCESS_CRITERIA_CHARS} characters.`
    )
  }
  const allowedTools = textList(mandate.allowedTools, 'allowed tools', {
    maxEntries: MAX_ALLOWED_TOOLS,
    maxLength: MAX_TOOL_NAME_CHARS
  })
  if (allowedTools.length === 0) {
    throw new SubagentSwitchboardError(
      'mandate_invalid',
      'a mandate with zero tools can do nothing; list at least one.'
    )
  }
  const writablePrefixes = textList(mandate.writablePrefixes, 'writable prefixes', {
    maxEntries: MAX_WRITABLE_PREFIXES,
    maxLength: MAX_PREFIX_CHARS
  }).map((prefix) => {
    // Check the raw prefix, before trailing slashes are stripped: "/" would
    // otherwise normalize to "" and silently grant the workspace root.
    const raw = prefix.replace(/\\/g, '/')
    if (/^([A-Za-z]:|\/|~)/.test(raw) || raw.split('/').includes('..')) {
      throw new SubagentSwitchboardError(
        'mandate_invalid',
        `writable prefix "${prefix}" must be workspace-relative and must not traverse upwards.`
      )
    }
    const normalized = raw.replace(/\/+$/, '')
    if (normalized === '') {
      throw new SubagentSwitchboardError(
        'mandate_invalid',
        `writable prefix "${prefix}" names the workspace root; use "." explicitly if that is intended.`
      )
    }
    return normalized
  })
  if (
    typeof mandate.budgetMicros !== 'number' ||
    !Number.isFinite(mandate.budgetMicros) ||
    mandate.budgetMicros < 0
  ) {
    throw new SubagentSwitchboardError('mandate_invalid', 'budget must be a finite number >= 0.')
  }
  if (mandate.budgetMicros > MAX_MANDATE_BUDGET_MICROS) {
    throw new SubagentSwitchboardError(
      'mandate_invalid',
      'budget above 50 dollars needs a human approval, not a spawn.'
    )
  }
  if (
    typeof mandate.timeoutMs !== 'number' ||
    !Number.isFinite(mandate.timeoutMs) ||
    mandate.timeoutMs < MIN_MANDATE_TIMEOUT_MS ||
    mandate.timeoutMs > MAX_MANDATE_TIMEOUT_MS
  ) {
    throw new SubagentSwitchboardError(
      'mandate_invalid',
      `timeout must be between ${MIN_MANDATE_TIMEOUT_MS}ms and ${MAX_MANDATE_TIMEOUT_MS}ms.`
    )
  }
  if (typeof mandate.context !== 'string') {
    throw new SubagentSwitchboardError('mandate_invalid', 'context must be text.')
  }
  if (mandate.context.length > MAX_CONTEXT_CHARS) {
    throw new SubagentSwitchboardError(
      'mandate_invalid',
      `context is capped at ${MAX_CONTEXT_CHARS} characters.`
    )
  }
  if (typeof mandate.resultRequiresApproval !== 'boolean') {
    throw new SubagentSwitchboardError(
      'mandate_invalid',
      'resultRequiresApproval must be a boolean.'
    )
  }
  return {
    objective,
    context: mandate.context,
    budgetMicros: mandate.budgetMicros,
    timeoutMs: mandate.timeoutMs,
    allowedTools,
    writablePrefixes,
    successCriteria,
    resultRequiresApproval: mandate.resultRequiresApproval
  }
}

/** The child's instructions bundle: the mandate written as a system prompt. */
export function mandateInstructions(slotName: string, mandate: SubagentMandate): string {
  return [
    `You are ${slotName}, a sub-agent spawned for one bounded mandate.`,
    `Your objective: ${mandate.objective}`,
    `Definition of done: ${mandate.successCriteria}`,
    `You may use: ${mandate.allowedTools.join(', ')}. Everything else is denied to you.`,
    `You may write under: ${mandate.writablePrefixes.join(', ') || 'nothing (read-only run)'}.`,
    `Budget ceiling: ${(mandate.budgetMicros / 1_000_000).toFixed(2)} dollars; wall clock: ${Math.round(mandate.timeoutMs / 60_000)} minutes.`,
    'When done, deliver a tight result: findings first, then the reasoning, then next steps. No preamble.'
  ].join('\n')
}

/** The opening brief submitted to the child's session. */
export function mandateBrief(slotName: string, mandate: SubagentMandate): string {
  return [
    'You were spawned for one bounded mandate. Do it, then stop.',
    '',
    '## Objective',
    mandate.objective,
    '',
    '## Context',
    mandate.context || '(none provided)',
    '',
    '## What a good result looks like',
    mandate.successCriteria,
    '',
    '## Boundaries',
    `- Tools you may use: ${mandate.allowedTools.join(', ')}`,
    `- Paths you may write: ${mandate.writablePrefixes.join(', ') || 'none (read-only run)'}`,
    `- Budget ceiling: ${(mandate.budgetMicros / 1_000_000).toFixed(2)} dollars. Stop and report if you approach it.`,
    `- Wall clock: ${Math.round(mandate.timeoutMs / 60_000)} minutes. Do not start work you cannot finish inside it.`,
    mandate.resultRequiresApproval ? '- Your result will be reviewed before it reaches your parent.' : '',
    '',
    'When you are done, write your result under # RESULT at the end of your final message. Nothing else runs after you.'
  ]
    .filter((line) => line !== '')
    .join('\n')
}

/* ── Call protocol helpers ─────────────────────────────────────────────── */

/** The marker a callee ends its message with so the watcher can route the answer. */
export function answerMarker(callId: string): string {
  return `# ANSWER: ${callId}`
}

/**
 * Parses a callee message for the answer marker. Returns the call id and the
 * message text without the marker (the answer routed back verbatim), or null
 * when the message carries no marker.
 */
export function extractCallAnswer(text: string): { callId: string; answer: string } | null {
  if (typeof text !== 'string') return null
  const match = /# ANSWER:\s*([A-Za-z0-9_-]+)/.exec(text)
  if (!match) return null
  return { callId: match[1], answer: text.replace(match[0], '').trim() }
}

/** True when a call status is terminal. */
export function isCallTerminal(status: CallStatus): boolean {
  return status !== 'ringing' && status !== 'answered'
}

/* ── Persisted document ───────────────────────────────────────────────── */

interface SwitchboardDocument {
  version: 1
  runs: SubagentRunRecord[]
  calls: CallRecord[]
  /** Monotonic per-parent slot numbers, so a child name never repeats even
   *  after old runs are pruned from the history. */
  slotCounters: Record<string, Record<string, number>>
  maxDepth: number
  maxFanoutPerParent: number
  maxLiveRuns: number
}

const RUN_STATUSES: ReadonlySet<string> = new Set([
  'spawning',
  'running',
  'succeeded',
  'failed',
  'timed_out',
  'cancelled',
  'reaped'
])
const CALL_STATUSES: ReadonlySet<string> = new Set([
  'ringing',
  'answered',
  'completed',
  'timeout',
  'busy',
  'declined'
])
const SETTLE_STATUSES: ReadonlySet<string> = new Set([
  'succeeded',
  'failed',
  'timed_out',
  'cancelled'
])
const CALL_HISTORY_LIMIT = 500
const RUN_HISTORY_LIMIT = 2000

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback
}

/** Fences that may legitimately be 0 (the depth cap: leaf-only). */
function nonNegativeInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback
}

function parseMandate(value: unknown): SubagentMandate | null {
  if (!isRecord(value)) return null
  if (typeof value.objective !== 'string' || value.objective.trim() === '') return null
  if (typeof value.context !== 'string') return null
  if (typeof value.successCriteria !== 'string') return null
  if (typeof value.budgetMicros !== 'number' || !Number.isFinite(value.budgetMicros)) return null
  if (typeof value.timeoutMs !== 'number' || !Number.isFinite(value.timeoutMs)) return null
  if (typeof value.resultRequiresApproval !== 'boolean') return null
  const strings = (input: unknown): string[] | null =>
    Array.isArray(input) && input.every((entry) => typeof entry === 'string')
      ? [...input]
      : null
  const allowedTools = strings(value.allowedTools)
  const writablePrefixes = strings(value.writablePrefixes)
  if (allowedTools === null || writablePrefixes === null) return null
  return {
    objective: value.objective,
    context: value.context,
    budgetMicros: value.budgetMicros,
    timeoutMs: value.timeoutMs,
    allowedTools,
    writablePrefixes,
    successCriteria: value.successCriteria,
    resultRequiresApproval: value.resultRequiresApproval
  }
}

function parseRun(value: unknown): SubagentRunRecord | null {
  if (!isRecord(value) || typeof value.id !== 'string' || value.id === '') return null
  if (typeof value.parentId !== 'string' || value.parentId === '') return null
  if (typeof value.childAgentId !== 'string' || value.childAgentId === '') return null
  if (value.parentRunId !== null && typeof value.parentRunId !== 'string') return null
  if (typeof value.depth !== 'number' || !Number.isInteger(value.depth) || value.depth < 0) return null
  if (typeof value.status !== 'string' || !RUN_STATUSES.has(value.status)) return null
  if (typeof value.spawnedAt !== 'string') return null
  const mandate = parseMandate(value.mandate)
  if (mandate === null) return null
  return {
    id: value.id,
    parentId: value.parentId,
    childAgentId: value.childAgentId,
    parentRunId: value.parentRunId as string | null,
    depth: value.depth,
    engineId:
      value.engineId === 'personal' || value.engineId === 'work' ? value.engineId : undefined,
    slotName: typeof value.slotName === 'string' ? value.slotName : 'agent',
    mandate,
    status: value.status as SubagentRunStatus,
    spawnedAt: value.spawnedAt,
    startedAt: typeof value.startedAt === 'string' ? value.startedAt : null,
    settledAt: typeof value.settledAt === 'string' ? value.settledAt : null,
    reapedAt: typeof value.reapedAt === 'string' ? value.reapedAt : null,
    deliveredAt: typeof value.deliveredAt === 'string' ? value.deliveredAt : null,
    result: typeof value.result === 'string' ? value.result : null,
    resultJson: value.resultJson ?? null,
    spentMicros:
      typeof value.spentMicros === 'number' && Number.isFinite(value.spentMicros)
        ? value.spentMicros
        : 0
  }
}

function parseCall(value: unknown): CallRecord | null {
  if (!isRecord(value) || typeof value.id !== 'string' || value.id === '') return null
  if (typeof value.callerId !== 'string' || value.callerId === '') return null
  if (typeof value.calleeId !== 'string' || value.calleeId === '') return null
  if (typeof value.brief !== 'string' || value.brief === '') return null
  if (typeof value.status !== 'string' || !CALL_STATUSES.has(value.status)) return null
  if (typeof value.timeoutMs !== 'number' || !Number.isFinite(value.timeoutMs)) return null
  if (typeof value.placedAt !== 'string') return null
  const nullableText = (input: unknown): string | null =>
    typeof input === 'string' ? input : null
  return {
    id: value.id,
    callerId: value.callerId,
    calleeId: value.calleeId,
    brief: value.brief,
    status: value.status as CallStatus,
    timeoutMs: value.timeoutMs,
    placedAt: value.placedAt,
    answeredAt: nullableText(value.answeredAt),
    completedAt: nullableText(value.completedAt),
    answer: nullableText(value.answer),
    failureNote: nullableText(value.failureNote)
  }
}

/* ── Serialized state operations ──────────────────────────────────────── */

const stateChains = new Map<string, Promise<void>>()

function enqueueStateOp<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = stateChains.get(key) ?? Promise.resolve()
  const current = previous.then(operation, operation)
  const tail = current.then(
    () => undefined,
    () => undefined
  )
  stateChains.set(key, tail)
  void tail.then(() => {
    if (stateChains.get(key) === tail) stateChains.delete(key)
  })
  return current
}

/* ── The switchboard ──────────────────────────────────────────────────── */

interface PendingCall {
  record: CallRecord
  resolve: (record: CallRecord) => void
  timer: CallTimer
}

const defaultSchedule: CallScheduler = (fn, ms) => {
  const timer = setTimeout(fn, ms)
  timer.unref?.()
  return { cancel: () => clearTimeout(timer) }
}

export class SubagentSwitchboard {
  private readonly rootDirOverride?: string
  private readonly ports: SwitchboardPorts
  private readonly audit?: SubagentAuditWriter
  private readonly nowFn: () => number
  private readonly schedule: CallScheduler
  private readonly defaults: {
    maxDepth: number
    maxFanoutPerParent: number
    maxLiveRuns: number
  }
  private readonly maxStackDepth: number
  private readonly defaultCallTimeoutMs: number
  private readonly deliveryTimeoutMs: number
  private readonly pending = new Map<string, PendingCall>()
  /** run id → the one report delivery in flight (concurrent settles share it). */
  private readonly deliveryInFlight = new Map<string, Promise<SubagentRunRecord>>()

  constructor(opts: SubagentSwitchboardOptions) {
    if (!opts?.ports || typeof opts.ports.hire !== 'function' || typeof opts.ports.submit !== 'function') {
      throw new SubagentSwitchboardError(
        'mandate_invalid',
        'switchboard ports must provide hire() and submit().'
      )
    }
    if (typeof opts.ports.retire !== 'function' || typeof opts.ports.isBusy !== 'function') {
      throw new SubagentSwitchboardError(
        'mandate_invalid',
        'switchboard ports must provide retire() and isBusy().'
      )
    }
    this.rootDirOverride =
      typeof opts.rootDir === 'string' && opts.rootDir.trim() ? opts.rootDir.trim() : undefined
    this.ports = opts.ports
    this.audit = opts.audit
    this.nowFn = opts.now ?? (() => Date.now())
    this.schedule = opts.schedule ?? defaultSchedule
    this.defaults = {
      /* The outer cap is the widest engine bound; each spawn is clamped by its
       * engine's own depth policy below. 0 is a real fence, not a missing
       * value. */
      maxDepth: nonNegativeInt(opts.maxDepth, MAX_ENGINE_DELEGATION_DEPTH),
      maxFanoutPerParent: positiveInt(opts.maxFanoutPerParent, 4),
      maxLiveRuns: positiveInt(opts.maxLiveRuns, 24)
    }
    this.maxStackDepth = positiveInt(opts.maxStackDepth, 8)
    this.defaultCallTimeoutMs = Math.min(
      MAX_CALL_TIMEOUT_MS,
      Math.max(1, Math.floor(opts.defaultCallTimeoutMs ?? 30_000))
    )
    this.deliveryTimeoutMs = positiveInt(opts.deliveryTimeoutMs, 30_000)
  }

  /* ── Storage ─────────────────────────────────────────────────────────── */

  private root(): string {
    return this.rootDirOverride ?? getPaths().root
  }

  private statePath(): string {
    return join(this.root(), 'subagents', 'switchboard.json')
  }

  private emptyDocument(): SwitchboardDocument {
    return {
      version: 1,
      runs: [],
      calls: [],
      slotCounters: {},
      ...this.defaults
    }
  }

  /** Marker written beside a quarantined state file; its presence blocks writes. */
  private blockMarkerPath(): string {
    return `${this.statePath()}.blocked`
  }

  /**
   * The quarantine reason when writes are blocked, or null when the store is
   * usable. Any content in the marker blocks: a half-written marker must fail
   * closed, never open.
   */
  private async readBlockMarker(): Promise<string | null> {
    let raw: string
    try {
      raw = await fs.readFile(this.blockMarkerPath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
      return 'the quarantine marker exists but cannot be read'
    }
    try {
      const parsed = JSON.parse(raw) as { reason?: unknown }
      if (typeof parsed.reason === 'string' && parsed.reason.trim() !== '') {
        return parsed.reason
      }
    } catch {
      /* a plain-text marker still blocks */
    }
    return raw.trim() === '' ? 'state file was quarantined' : raw.trim()
  }

  /**
   * Never let an unreadable state file be replaced: move it aside and write a
   * marker that refuses every later write until an operator resolves it (by
   * restoring the file or removing the marker deliberately). Reads keep
   * working from an empty document so the UI can still show the refusal.
   */
  private async quarantineState(reason: string): Promise<void> {
    const aside = await quarantineFile(this.statePath(), new Error(reason))
    await atomicWriteFile(
      this.blockMarkerPath(),
      JSON.stringify(
        { reason, quarantinedTo: aside, at: new Date(this.nowFn()).toISOString() },
        null,
        2
      )
    )
    console.error(
      `[subagents] switchboard state quarantined (${reason})` +
        `${aside ? ` to ${aside}` : ' but the file could not be moved aside'}; ` +
        `writes stay blocked until ${this.blockMarkerPath()} is resolved.`
    )
  }

  private async load(): Promise<SwitchboardDocument> {
    if ((await this.readBlockMarker()) !== null) return this.emptyDocument()
    let raw: string
    try {
      raw = await fs.readFile(this.statePath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return this.emptyDocument()
      throw new SubagentSwitchboardError(
        'storage_failed',
        'Sub-agent switchboard state cannot be read; the file was left unchanged.'
      )
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      await this.quarantineState('state file is not valid JSON')
      return this.emptyDocument()
    }
    if (!isRecord(parsed)) {
      await this.quarantineState('state file is not a JSON object')
      return this.emptyDocument()
    }
    if (parsed.version !== undefined && parsed.version !== 1) {
      // Never downgrade an unknown version: a newer build wrote this and its
      // fields would be lost if this one rewrote it as v1.
      await this.quarantineState(`unsupported state version ${String(parsed.version)}`)
      return this.emptyDocument()
    }
    const doc = this.emptyDocument()
    if (Array.isArray(parsed.runs)) {
      const seen = new Set<string>()
      for (const entry of parsed.runs) {
        const run = parseRun(entry)
        if (run === null || seen.has(run.id)) continue
        seen.add(run.id)
        doc.runs.push(run)
      }
    }
    if (Array.isArray(parsed.calls)) {
      const seen = new Set<string>()
      for (const entry of parsed.calls) {
        const call = parseCall(entry)
        if (call === null || seen.has(call.id)) continue
        seen.add(call.id)
        doc.calls.push(call)
      }
    }
    if (isRecord(parsed.slotCounters)) {
      for (const [parentId, slots] of Object.entries(parsed.slotCounters)) {
        if (!isRecord(slots)) continue
        const clean: Record<string, number> = {}
        for (const [slotName, value] of Object.entries(slots)) {
          if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
            clean[slotName] = value
          }
        }
        if (Object.keys(clean).length > 0) doc.slotCounters[parentId] = clean
      }
    }
    // A ring persisted by a process that is gone can never be answered: the
    // in-memory waiter died with it. Close it honestly instead of leaving a
    // forever-ringing record in the phone log.
    const nowMs = this.nowFn()
    for (const call of doc.calls) {
      if (call.status !== 'ringing' && call.status !== 'answered') continue
      const placedMs = Date.parse(call.placedAt)
      if (!Number.isFinite(placedMs) || nowMs - placedMs <= call.timeoutMs) continue
      call.status = 'timeout'
      call.completedAt = call.completedAt ?? new Date(nowMs).toISOString()
      call.failureNote =
        call.failureNote ?? 'the process waiting on this call stopped before an answer landed'
    }
    doc.maxDepth = nonNegativeInt(parsed.maxDepth, doc.maxDepth)
    doc.maxFanoutPerParent = positiveInt(parsed.maxFanoutPerParent, doc.maxFanoutPerParent)
    doc.maxLiveRuns = positiveInt(parsed.maxLiveRuns, doc.maxLiveRuns)
    return doc
  }

  private async readDocument(): Promise<SwitchboardDocument> {
    const tail = stateChains.get(this.statePath())
    if (tail) await tail
    return this.load()
  }

  private async saveDocument(doc: SwitchboardDocument): Promise<void> {
    await this.assertWritable()
    this.prune(doc)
    await atomicWriteFile(this.statePath(), JSON.stringify(doc, null, 2))
  }

  /** Refuse any write while a quarantined store awaits an operator. */
  private async assertWritable(): Promise<void> {
    const blocked = await this.readBlockMarker()
    if (blocked !== null) {
      throw new SubagentSwitchboardError(
        'storage_failed',
        `Sub-agent switchboard state is quarantined (${blocked}); refusing to overwrite it. ` +
          `Resolve ${this.blockMarkerPath()} first.`
      )
    }
  }

  /**
   * One spawn/retire fact into the audit ledger. Observational: a ledger that
   * cannot be written must never change whether a spawn or reap happened, so
   * the failure is logged and swallowed. A switchboard rooted at an override
   * directory writes nothing unless a writer was injected - a test or
   * alternate root must never write the live ledger.
   */
  private async recordAudit(event: RuntimeAuditEvent): Promise<void> {
    try {
      const writer =
        this.audit ??
        (this.rootDirOverride === undefined
          ? (await import('../audit/runtime')).runtimeAudit
          : undefined)
      if (!writer) return
      await writer.record(event)
    } catch (error) {
      console.warn('[subagents] could not record the switchboard audit event:', messageOf(error))
    }
  }

  /**
   * Bounds the history without ever dropping a live record: an unsettled run
   * or an in-flight call is state the fences and waiters depend on, so only
   * the oldest terminal entries beyond each limit are removed.
   */
  private prune(doc: SwitchboardDocument): void {
    const settledRuns = doc.runs.filter((run) => isRunSettled(run))
    if (settledRuns.length > RUN_HISTORY_LIMIT) {
      const drop = new Set(
        settledRuns.slice(0, settledRuns.length - RUN_HISTORY_LIMIT).map((run) => run.id)
      )
      doc.runs = doc.runs.filter((run) => !drop.has(run.id))
    }
    const terminalCalls = doc.calls.filter((call) => isCallTerminal(call.status))
    if (terminalCalls.length > CALL_HISTORY_LIMIT) {
      const drop = new Set(
        terminalCalls.slice(0, terminalCalls.length - CALL_HISTORY_LIMIT).map((call) => call.id)
      )
      doc.calls = doc.calls.filter((call) => !drop.has(call.id))
    }
  }

  /**
   * Serialized read-modify-write. The callback may await (a hire is part of
   * one spawn transaction), and the document is written only when it
   * succeeds, so a refused fence or a failed hire records nothing.
   */
  private async updateDocument<T>(
    fn: (doc: SwitchboardDocument) => T | Promise<T>
  ): Promise<T> {
    return enqueueStateOp(this.statePath(), async () => {
      // Before the callback: a hire or delivery inside it must never run when
      // the write that records its outcome is blocked.
      await this.assertWritable()
      const doc = await this.load()
      // load() may have just quarantined a corrupt file; never run the
      // callback against the empty view when that happened.
      await this.assertWritable()
      const value = await fn(doc)
      await this.saveDocument(doc)
      return value
    })
  }

  /* ── Fences ──────────────────────────────────────────────────────────── */

  /** The fences in force (persisted document wins over constructor defaults). */
  async fences(): Promise<{ maxDepth: number; maxFanoutPerParent: number; maxLiveRuns: number }> {
    const doc = await this.readDocument()
    return {
      maxDepth: doc.maxDepth,
      maxFanoutPerParent: doc.maxFanoutPerParent,
      maxLiveRuns: doc.maxLiveRuns
    }
  }

  /* ── Spawn ───────────────────────────────────────────────────────────── */

  /** Lists runs, optionally filtered by status or parent. */
  async list(filter: { status?: SubagentRunStatus; parentId?: string } = {}): Promise<SubagentRunRecord[]> {
    const doc = await this.readDocument()
    return doc.runs
      .filter(
        (run) =>
          (filter.status === undefined || run.status === filter.status) &&
          (filter.parentId === undefined || run.parentId === filter.parentId)
      )
      .map((run) => cloneRun(run))
  }

  /** One run by id. */
  async getRun(runId: string): Promise<SubagentRunRecord> {
    const found = (await this.readDocument()).runs.find((run) => run.id === runId)
    if (!found) {
      throw new SubagentSwitchboardError(
        'run_not_found',
        `sub-agent run ${runId} does not exist`
      )
    }
    return cloneRun(found)
  }

  /**
   * Spawns one sub-agent: validates the mandate, checks every fence, hires
   * the child, records the lineage and submits the opening brief.
   *
   * `parentEngineId` and `parentTools` are the hiring coworker's own facts.
   * When given, the mandate must sit inside the parent's grant (a child never
   * exceeds its parent) and the child is hired onto the parent's engine; a
   * parent that does not itself hold `subagent_spawn` is refused with a typed
   * reason instead of a silent no-op.
   */
  async spawn(input: {
    parentId: string
    parentRunId: string | null
    slotName: string
    mandate: SubagentMandate
    role?: SubagentRole
    /** The engine the hiring coworker runs on (inherited by the child). */
    parentEngineId?: EngineId
    /** The tools the hiring coworker actually holds; the mandate attenuates to them. */
    parentTools?: readonly string[]
    /**
     * The engine the caller asks the child to run on. The child is bound to its
     * parent's engine, so this exists to be refused: a mismatch is a typed
     * `engine_mismatch`, never a silent switch across the data boundary.
     */
    requestedEngineId?: EngineId
  }): Promise<SubagentRunRecord> {
    const mandate = validateMandate(input?.mandate)
    const parentId = requireText(input?.parentId, 'a parent agent id')
    if (parentId.length > MAX_AGENT_ID_CHARS) {
      throw new SubagentSwitchboardError('mandate_invalid', 'the parent agent id is too long.')
    }
    const parentTools =
      input?.parentTools === undefined
        ? undefined
        : [...new Set(input.parentTools.map((tool) => String(tool ?? '').trim()).filter(Boolean))]
    if (parentTools !== undefined) {
      if (!parentTools.includes('subagent_spawn')) {
        throw new SubagentSwitchboardError(
          'spawn_forbidden',
          'spawn refused: this coworker does not hold the subagent_spawn tool, so it cannot build sub-agents.'
        )
      }
      const outside = mandate.allowedTools.filter((tool) => !parentTools.includes(tool))
      if (outside.length > 0) {
        throw new SubagentSwitchboardError(
          'mandate_exceeds_parent',
          `spawn refused: the mandate asks for tools this coworker does not hold (${outside.join(', ')}). A child never gets more than its parent.`
        )
      }
    }
    const parentEngineId = requireEngineId(input?.parentEngineId, 'parentEngineId')
    const requestedEngineId = requireEngineId(input?.requestedEngineId, 'requestedEngineId')
    if (requestedEngineId !== undefined) {
      if (parentEngineId === undefined) {
        throw new SubagentSwitchboardError(
          'mandate_invalid',
          'requestedEngineId needs the parent engine: a child is bound to its parent engine, never chosen in the abstract.'
        )
      }
      try {
        assertEngineUnchanged(parentEngineId, requestedEngineId)
      } catch (error) {
        if (error instanceof EngineImmutableError) {
          throw new SubagentSwitchboardError('engine_mismatch', `spawn refused: ${error.message}`)
        }
        throw error
      }
    }
    /* The vault, credential proxy and secured/portable memory belong to the
     * engine boundary, not to a spawn: a child of either engine may never hold
     * them, so a Work child can never read the Personal vault (or the reverse)
     * even when its parent could. */
    const boundaryTools = boundaryToolRefusals(mandate.allowedTools)
    if (boundaryTools.length > 0) {
      throw new SubagentSwitchboardError(
        'boundary_refused',
        `spawn refused: a sub-agent never receives vault, credential or secured-memory tools (${boundaryTools.join(', ')}); the engine data boundary is not delegable.`
      )
    }
    const slotName = requireSlotName(input?.slotName)
    let parentRunId: string | null = null
    if (input?.parentRunId !== null && input?.parentRunId !== undefined) {
      parentRunId = requireText(input.parentRunId, 'a parent run id')
      if (parentRunId.length > MAX_AGENT_ID_CHARS) {
        throw new SubagentSwitchboardError('mandate_invalid', 'parentRunId is too long.')
      }
    }
    const role: SubagentRole = input?.role ?? 'researcher'
    if (!SUBAGENT_ROLE_VALUES.has(role)) {
      throw new SubagentSwitchboardError('mandate_invalid', `unknown sub-agent role "${String(role)}".`)
    }

    /* Reap expired mandates first so the fences below count live children,
     * not records whose wall clock already ran out. Best-effort: a sweep
     * failure must never block a new spawn; the fences just stay
     * conservative until the next sweep. */
    try {
      await this.sweepTimeouts()
    } catch (error) {
      console.warn('[subagents] timeout sweep before spawn failed:', messageOf(error))
    }

    let hiredAgentId: string | null = null
    let run: SubagentRunRecord
    try {
      run = await this.updateDocument(async (doc) => {
        let depth = 0
        if (parentRunId !== null) {
          const parent = doc.runs.find((entry) => entry.id === parentRunId)
          if (!parent) {
            throw new SubagentSwitchboardError(
              'parent_not_found',
              `parent run ${parentRunId} does not exist`
            )
          }
          /* A settled run can never receive a child's report (it is reaped),
           * so spawning under it would only leak a worker. The document is
           * serialized, so this closes the race with a concurrent settle: the
           * spawn is either recorded before the settle (and settled by its
           * cascade) or refused here. */
          if (isRunSettled(parent)) {
            throw new SubagentSwitchboardError(
              'parent_not_found',
              `parent run ${parentRunId} already settled (${parent.status}); spawn refused`
            )
          }
          /* A chain never crosses the engine boundary: the parent run's
           * recorded engine is the one its descendants must claim. */
          if (parent.engineId !== undefined && parentEngineId !== undefined) {
            try {
              assertEngineUnchanged(parent.engineId, parentEngineId)
            } catch (error) {
              if (error instanceof EngineImmutableError) {
                throw new SubagentSwitchboardError(
                  'engine_mismatch',
                  `spawn refused: parent run ${parent.id} runs on the ${parent.engineId} engine and a child cannot run on "${parentEngineId}".`
                )
              }
              throw error
            }
          }
          depth = parent.depth + 1
        }
        /* The persisted cap is the outer, company-wide fence; the engine's own
         * policy is the inner one. Both must admit the generation, and a
         * caller that named no engine gets the leaf-only default. */
        const depthCap = Math.min(doc.maxDepth, delegationDepthForEngine(parentEngineId))
        if (depth > depthCap) {
          throw new SubagentSwitchboardError(
            'depth_exceeded',
            `spawn refused: depth ${depth} exceeds the delegation cap of ${depthCap}` +
              `${parentEngineId !== undefined ? ` for the ${parentEngineId} engine` : ' (no engine named, leaf-only default)'}`
          )
        }
        const liveSiblings = doc.runs.filter(
          (entry) => entry.parentId === parentId && !isRunSettled(entry)
        ).length
        const fanoutCap = delegationFanoutForEngine(parentEngineId, doc.maxFanoutPerParent)
        if (liveSiblings >= fanoutCap) {
          throw new SubagentSwitchboardError(
            'fanout_exceeded',
            `spawn refused: ${parentId} already has ${liveSiblings} live sub-agents (cap ${fanoutCap})`
          )
        }
        const liveTotal = doc.runs.filter((entry) => !isRunSettled(entry)).length
        if (liveTotal >= doc.maxLiveRuns) {
          throw new SubagentSwitchboardError(
            'live_cap_exceeded',
            `spawn refused: the company is running ${liveTotal} live sub-agents (cap ${doc.maxLiveRuns})`
          )
        }
        /* Names never repeat across restarts or after pruning: the counter is
         * monotonic in the ledger, and the run count is a floor for records
         * written before the counter existed. */
        const slotCount =
          doc.runs.filter((entry) => entry.parentId === parentId && entry.slotName === slotName)
            .length
        const counters =
          doc.slotCounters[parentId] ?? (doc.slotCounters[parentId] = {})
        const slotNumber = Math.max(counters[slotName] ?? 0, slotCount) + 1
        counters[slotName] = slotNumber
        const childName = `${slotName}-${slotNumber}`
        const hired = await this.ports.hire({
          name: childName,
          role,
          title: `${slotName} (sub-agent of ${shortId(parentId)})`,
          reportsTo: parentId,
          instructions: mandateInstructions(slotName, mandate),
          glyph: '◆',
          accentHue: 210,
          requiresApproval: mandate.resultRequiresApproval,
          ...(parentEngineId !== undefined ? { engineId: parentEngineId } : {}),
          /* The mandate is the child's whole scope; recording it on the
           * profile keeps the UI's tool count honest instead of claiming the
           * engine's entire belt. */
          enabledTools: [...mandate.allowedTools]
        })
        if (!hired || typeof hired.agentId !== 'string' || hired.agentId === '') {
          throw new SubagentSwitchboardError(
            'delivery_failed',
            'the hire port returned no agent id; nothing was recorded'
          )
        }
        hiredAgentId = hired.agentId
        const at = nowIso()
        const record: SubagentRunRecord = {
          id: newId('sub'),
          parentId,
          childAgentId: hired.agentId,
          parentRunId,
          depth,
          ...(parentEngineId !== undefined ? { engineId: parentEngineId } : {}),
          slotName,
          mandate,
          status: 'running',
          spawnedAt: at,
          startedAt: at,
          settledAt: null,
          reapedAt: null,
          deliveredAt: null,
          result: null,
          resultJson: null,
          spentMicros: 0
        }
        doc.runs.push(record)
        return cloneRun(record)
      })
    } catch (error) {
      /* A hire that landed but whose run could not be recorded is an orphan:
       * release it instead of leaking a worker nobody can see or settle. */
      if (hiredAgentId !== null) {
        await this.ports.retire(hiredAgentId).catch(() => undefined)
      }
      throw error
    }

    try {
      await this.deliver({
        agentId: run.childAgentId,
        prompt: mandateBrief(slotName, mandate),
        refId: run.id
      })
    } catch (error) {
      await this.updateDocument((doc) => {
        const stored = doc.runs.find((entry) => entry.id === run.id)
        if (stored && !isRunSettled(stored)) {
          stored.status = 'failed'
          stored.settledAt = nowIso()
          stored.result = `the opening brief could not be delivered: ${messageOf(error)}`
        }
      }).catch(() => undefined)
      await this.ports.retire(run.childAgentId).catch(() => undefined)
      await this.updateDocument((doc) => {
        const stored = doc.runs.find((entry) => entry.id === run.id)
        if (stored && stored.reapedAt === null) stored.reapedAt = nowIso()
      }).catch(() => undefined)
      await this.recordAudit({
        actor: 'system',
        actorId: 'subagent-switchboard',
        taskId: run.parentId,
        runId: run.id,
        action: 'subagent.spawn_failed',
        outcome: 'error',
        target: run.childAgentId,
        detail: messageOf(error),
        metadata: { depth: run.depth, engineId: run.engineId, role }
      })
      throw error
    }
    await this.recordAudit({
      actor: 'system',
      actorId: 'subagent-switchboard',
      taskId: run.parentId,
      runId: run.id,
      action: 'subagent.spawned',
      outcome: 'ok',
      target: run.childAgentId,
      detail: run.mandate.objective,
      metadata: {
        depth: run.depth,
        engineId: run.engineId,
        role,
        allowedTools: run.mandate.allowedTools,
        writablePrefixes: run.mandate.writablePrefixes,
        resultRequiresApproval: run.mandate.resultRequiresApproval
      }
    })
    if (this.ports.awaitOutcome) {
      void this.watchOutcome(run, this.ports.awaitOutcome)
    }
    return run
  }

  /**
   * Settles a run with its result (or failure), delivers it to the parent and
   * reaps the child. The parent id is optional: when given, only that parent's
   * run can be settled.
   *
   * A run settles once, but a settle is safe to repeat because several paths
   * can legitimately reach it (the outcome watcher, this tool, the timeout
   * sweep, the descendant cascade):
   *
   * - the same terminal outcome again is an idempotent success that returns
   *   the recorded record (the recorded result is never overwritten);
   * - a different outcome is a typed `settle_conflict` - the recorded
   *   terminal state always wins over the late caller, and nothing is
   *   overwritten;
   * - the report is delivered at most once per process: concurrent retries
   *   share one delivery, and a durable `deliveredAt` stamp stops a later
   *   retry from repeating it after a restart.
   *
   * Settling a run also settles its descendants (cancelled): nothing below a
   * settled run can ever deliver its result anywhere, so leaving them live
   * would keep holding fan-out and company-wide slots until their own clocks
   * expired. Descendant settlement never delivers a report (the parent that
   * would receive it is gone) and never overrides a descendant's own outcome.
   */
  async settle(input: {
    runId: string
    status: 'succeeded' | 'failed' | 'timed_out' | 'cancelled'
    result: string
    resultJson?: unknown
    spentMicros: number
    deliverToParent?: boolean
    /** The agent claiming the settle; a mismatch is refused. */
    parentId?: string
  }): Promise<SubagentRunRecord> {
    const settlement = await this.recordSettlement(input)
    let current = settlement.run
    let deliveryFailure: unknown = null
    if (input.deliverToParent !== false) {
      try {
        current = await this.deliverSettledReport(current)
      } catch (error) {
        deliveryFailure = error
      }
    }
    /* The cascade runs even when delivery failed: a settled run's descendants
     * are unreachable either way, so their slots and workers must still be
     * released. A repeated settle has nothing left to cascade. */
    if (settlement.settledNow) await this.settleDescendants(current.id)
    if (deliveryFailure !== null) {
      throw new SubagentSwitchboardError(
        'delivery_failed',
        `run ${current.id} was settled (${current.status}) and reaped but its result could not be delivered: ${messageOf(deliveryFailure)}`
      )
    }
    return current
  }

  /**
   * The settle transaction itself: validate, mark the run terminal, reap it.
   * No delivery, no cascade - callers that settle on someone else's behalf
   * (the descendant cascade, the timeout sweep) need exactly this much.
   *
   * Returns whether this call recorded the outcome. A run that is already
   * terminal with the same outcome returns the stored record with
   * `settledNow: false`; a different outcome raises `settle_conflict`.
   */
  private async recordSettlement(input: {
    runId: string
    status: 'succeeded' | 'failed' | 'timed_out' | 'cancelled'
    result: string
    resultJson?: unknown
    spentMicros: number
    parentId?: string
  }): Promise<{ run: SubagentRunRecord; settledNow: boolean }> {
    const runId = requireText(input?.runId, 'a run id')
    if (typeof input?.status !== 'string' || !SETTLE_STATUSES.has(input.status)) {
      throw new SubagentSwitchboardError(
        'mandate_invalid',
        'settle status must be succeeded, failed, timed_out or cancelled.'
      )
    }
    if (typeof input?.result !== 'string') {
      throw new SubagentSwitchboardError('mandate_invalid', 'settle needs a text result.')
    }
    const parentId =
      input?.parentId === undefined ? undefined : requireText(input.parentId, 'the settling parent id')
    const result =
      input.result.length > MAX_SETTLE_RESULT_CHARS
        ? `${input.result.slice(0, MAX_SETTLE_RESULT_CHARS - 1)}…`
        : input.result
    const spentMicros =
      typeof input.spentMicros === 'number' && Number.isFinite(input.spentMicros) && input.spentMicros >= 0
        ? input.spentMicros
        : 0
    const marked = await this.updateDocument((doc): { run: SubagentRunRecord; settledNow: boolean } => {
      const current = doc.runs.find((entry) => entry.id === runId)
      if (!current) {
        throw new SubagentSwitchboardError('run_not_found', `sub-agent run ${runId} does not exist`)
      }
      if (parentId !== undefined && current.parentId !== parentId) {
        throw new SubagentSwitchboardError(
          'run_forbidden',
          `run ${runId} belongs to ${current.parentId}, not to ${parentId}`
        )
      }
      if (isRunSettled(current)) {
        /* The first terminal record is the truth. The same outcome repeated
         * (the watcher and the parent tool settling the same failure) is a
         * no-op the caller can treat as success; a different one is a real
         * contradiction and gets a typed code instead of an overwrite. */
        if (current.status === input.status) {
          return { run: cloneRun(current), settledNow: false }
        }
        throw new SubagentSwitchboardError(
          'settle_conflict',
          `run ${runId} is already settled ${current.status}; a late settle claiming ${input.status} was refused and the recorded outcome kept`
        )
      }
      current.status = input.status as SubagentRunStatus
      current.settledAt = nowIso()
      current.result = result
      current.resultJson = input.resultJson ?? null
      current.spentMicros = spentMicros
      return { run: cloneRun(current), settledNow: true }
    })

    /* Reap first: the child's slot and worker must be released even when the
     * parent can no longer be reached, and the outcome stays on the record.
     * A repeated settle still reaps a record a crash left unreaped. */
    if (!marked.settledNow && marked.run.reapedAt !== null) return marked
    return { run: await this.reap(runId), settledNow: marked.settledNow }
  }

  /**
   * Delivers one settled report to the parent, at most once: concurrent
   * callers share the in-flight delivery, and a record already stamped
   * `deliveredAt` is never delivered again. A failed delivery is not stamped,
   * so a retry can still get the report through.
   */
  private async deliverSettledReport(run: SubagentRunRecord): Promise<SubagentRunRecord> {
    if (run.deliveredAt != null) return run
    const shared = this.deliveryInFlight.get(run.id)
    if (shared) return shared
    /* The caller's snapshot may predate another settlor's delivery stamp:
     * re-read before deciding, then re-check the in-flight map because the
     * read yielded. */
    const fresh = await this.getRun(run.id).catch(() => run)
    if (fresh.deliveredAt != null) return fresh
    const racing = this.deliveryInFlight.get(run.id)
    if (racing) return racing
    const work = (async (): Promise<SubagentRunRecord> => {
      const header =
        fresh.status === 'succeeded'
          ? `Your sub-agent (${fresh.id}) finished. Result:`
          : `Your sub-agent (${fresh.id}) ended ${String(fresh.status).replace('_', ' ')}. Report:`
      await this.deliver({
        agentId: fresh.parentId,
        prompt: `${header}\n\n${fresh.result ?? ''}`,
        refId: fresh.id
      })
      try {
        return await this.updateDocument((doc) => {
          const stored = doc.runs.find((entry) => entry.id === fresh.id)
          if (!stored) return fresh
          stored.deliveredAt = stored.deliveredAt ?? nowIso()
          return cloneRun(stored)
        })
      } catch (error) {
        /* The report is out; failing to stamp it must not turn a delivered
         * report into a failed one. A retry could repeat the delivery, which
         * the wake queue bounds by coalescing per agent. */
        console.warn('[subagents] could not stamp report delivery for', fresh.id, error)
        return fresh
      }
    })().finally(() => {
      if (this.deliveryInFlight.get(fresh.id) === work) this.deliveryInFlight.delete(fresh.id)
    })
    this.deliveryInFlight.set(run.id, work)
    return work
  }

  /**
   * Settles every run spawned below `ancestorRunId` (transitively) as
   * cancelled. A descendant already settled keeps its own outcome; a
   * concurrent cascade that got there first is not an error.
   */
  private async settleDescendants(ancestorRunId: string): Promise<void> {
    const ids = descendantRunIds(await this.readDocument(), ancestorRunId)
    for (const id of ids) {
      try {
        await this.recordSettlement({
          runId: id,
          status: 'cancelled',
          result: `Cancelled: the run above this one (${ancestorRunId}) settled first, so nothing could receive this result.`,
          spentMicros: 0
        })
      } catch (error) {
        if (isSettlementRace(error)) continue
        throw error
      }
    }
  }

  /** Watches a runner outcome in the background and settles the run with it.
   *  Every failure is contained: a run already settled by the sweep or the
   *  parent is done, and a runner that never reports cannot leak an
   *  unhandled rejection into the process. */
  private async watchOutcome(
    run: SubagentRunRecord,
    awaitOutcome: NonNullable<SwitchboardPorts['awaitOutcome']>
  ): Promise<void> {
    try {
      const outcome = await awaitOutcome({
        runId: run.id,
        agentId: run.childAgentId,
        mandate: run.mandate
      })
      const status = outcome?.status
      await this.settle({
        runId: run.id,
        status:
          status === 'succeeded' || status === 'failed' || status === 'timed_out' || status === 'cancelled'
            ? status
            : 'failed',
        result:
          typeof outcome?.result === 'string'
            ? outcome.result
            : 'the runner reported no result text',
        resultJson: outcome?.resultJson,
        spentMicros: outcome?.spentMicros ?? 0
      })
    } catch (error) {
      if (isSettlementRace(error)) return
      try {
        await this.settle({
          runId: run.id,
          status: 'failed',
          result: `the runner could not report an outcome: ${messageOf(error)}`,
          spentMicros: 0
        })
      } catch (settleError) {
        if (!isSettlementRace(settleError)) {
          console.warn('[subagents] could not record a runner failure for', run.id, settleError)
        }
      }
    }
  }

  /** Retires the child and stamps `reapedAt` (the outcome in `status` stays).
   *  Idempotent for an already-reaped run: the worker is retired only by the
   *  call that stamped it, so race losers never retire it twice. */
  private async reap(runId: string): Promise<SubagentRunRecord> {
    const outcome = await this.updateDocument((doc) => {
      const stored = doc.runs.find((entry) => entry.id === runId)
      if (!stored) {
        throw new SubagentSwitchboardError('run_not_found', `sub-agent run ${runId} does not exist`)
      }
      if (stored.status === 'reaped') {
        // Legacy record: the old reap overwrote the outcome with `reaped`.
        const reapedNow = stored.reapedAt === null
        if (reapedNow) stored.reapedAt = stored.settledAt ?? nowIso()
        return { run: cloneRun(stored), reapedNow }
      }
      if (!isRunSettled(stored)) {
        throw new SubagentSwitchboardError(
          'run_settled',
          `run ${runId} is still ${stored.status}; settle it before reaping`
        )
      }
      const reapedNow = stored.reapedAt === null
      stored.reapedAt = stored.reapedAt ?? nowIso()
      return { run: cloneRun(stored), reapedNow }
    })
    if (!outcome.reapedNow) return outcome.run
    try {
      await this.ports.cancelRun?.({ runId: outcome.run.id, agentId: outcome.run.childAgentId })
    } catch (error) {
      console.warn('[subagents] could not cancel the work behind', outcome.run.id, error)
    }
    await this.ports.retire(outcome.run.childAgentId).catch((error) => {
      console.warn('[subagents] could not retire', outcome.run.childAgentId, error)
    })
    await this.recordAudit({
      actor: 'system',
      actorId: 'subagent-switchboard',
      taskId: outcome.run.parentId,
      runId: outcome.run.id,
      action: 'subagent.retired',
      outcome:
        outcome.run.status === 'succeeded'
          ? 'ok'
          : outcome.run.status === 'cancelled'
            ? 'denied'
            : 'error',
      target: outcome.run.childAgentId,
      ...(outcome.run.result ? { detail: outcome.run.result.slice(0, 500) } : {}),
      metadata: {
        status: outcome.run.status,
        depth: outcome.run.depth,
        engineId: outcome.run.engineId
      }
    })
    return outcome.run
  }

  /** Sweeps runs whose mandate wall clock expired, settling each timed_out. */
  async sweepTimeouts(nowMs = this.nowFn()): Promise<SubagentRunRecord[]> {
    const doc = await this.readDocument()
    const expired = doc.runs.filter(
      (run) =>
        !isRunSettled(run) &&
        Number.isFinite(Date.parse(run.spawnedAt)) &&
        nowMs - Date.parse(run.spawnedAt) > run.mandate.timeoutMs
    )
    const timedOut: SubagentRunRecord[] = []
    for (const run of expired) {
      try {
        timedOut.push(
          await this.settle({
            runId: run.id,
            status: 'timed_out',
            result: `The mandate's ${Math.round(run.mandate.timeoutMs / 60_000)}-minute wall clock expired before the result landed.`,
            spentMicros: run.spentMicros
          })
        )
      } catch (error) {
        // A concurrent settle won the race; anything else is a real fault.
        if (isSettlementRace(error)) continue
        /* The run was settled and reaped; only the notice to a gone parent
         * failed. That must not abort the rest of the sweep. */
        if (error instanceof SubagentSwitchboardError && error.code === 'delivery_failed') {
          try {
            timedOut.push(await this.getRun(run.id))
          } catch {
            /* pruned while sweeping */
          }
          continue
        }
        throw error
      }
    }
    return timedOut
  }



  /* ── Calls ──────────────────────────────────────────────────────────── */

  /** The live call stack (oldest first) — the deadlock view. */
  liveStack(): CallStackEntry[] {
    return [...this.pending.values()].map((entry) => ({
      callId: entry.record.id,
      callerId: entry.record.callerId,
      calleeId: entry.record.calleeId,
      placedAt: entry.record.placedAt
    }))
  }

  /** Calls in flight right now. */
  pendingCount(): number {
    return this.pending.size
  }

  /**
   * Places a call. The promise resolves when the callee answers, the
   * deadline expires, the callee is (or becomes) busy, or the call is
   * declined. It never rejects for a call-semantic outcome: every branch is a
   * terminal CallRecord the tool layer can render.
   */
  async place(input: {
    callerId: string
    calleeId: string
    brief: string
    timeoutMs?: number
  }): Promise<CallRecord> {
    const callerId = requireText(input?.callerId, 'a caller id')
    const calleeId = requireText(input?.calleeId, 'a callee id')
    if (callerId === calleeId) {
      throw new SubagentSwitchboardError(
        'call_self',
        'a coworker cannot call itself; think, then act'
      )
    }
    if (typeof input?.brief !== 'string' || input.brief.trim() === '') {
      throw new SubagentSwitchboardError('call_brief_invalid', 'a call needs a brief')
    }
    const brief = input.brief.trim()
    if (brief.length > 2000) {
      throw new SubagentSwitchboardError(
        'call_brief_invalid',
        'a call brief is capped at 2000 characters'
      )
    }
    const timeoutMs = Math.min(
      MAX_CALL_TIMEOUT_MS,
      Math.max(1, Math.floor(input?.timeoutMs ?? this.defaultCallTimeoutMs))
    )
    const base = {
      callerId,
      calleeId,
      brief,
      timeoutMs,
      placedAt: nowIso()
    }

    const early = this.refusalFor(callerId, calleeId)
    if (early) return this.landRefused({ ...base, ...early })

    let busyState: 'free' | 'busy' | 'unknown'
    try {
      busyState = await this.probeBusy(calleeId, Math.min(timeoutMs, BUSY_PROBE_TIMEOUT_MS))
    } catch (error) {
      return this.landRefused({
        ...base,
        status: 'declined',
        failureNote: `refused: could not tell whether the callee is busy (${messageOf(error)})`
      })
    }
    if (busyState === 'busy') {
      return this.landRefused({
        ...base,
        status: 'busy',
        failureNote: 'callee is mid-turn; call again later or delegate in writing'
      })
    }
    if (busyState === 'unknown') {
      return this.landRefused({
        ...base,
        status: 'declined',
        failureNote: 'refused: the busy check did not answer in time; try again'
      })
    }

    /* The awaits above let the live graph change: re-check it synchronously
     * before reserving the slot, so concurrent calls cannot overshoot the
     * stack floor or both take the same callee. Between this check and the
     * `pending.set` below there is no await, so the decision cannot go stale. */
    const late = this.refusalFor(callerId, calleeId)
    if (late) return this.landRefused({ ...base, ...late })

    const record: CallRecord = {
      id: newId('cld'),
      ...base,
      status: 'ringing',
      answeredAt: null,
      completedAt: null,
      answer: null,
      failureNote: null
    }
    let release!: (record: CallRecord) => void
    const outcome = new Promise<CallRecord>((resolve) => {
      release = resolve
    })
    const timer = this.schedule(() => {
      void this.expire(record.id)
    }, timeoutMs)
    this.pending.set(record.id, { record, resolve: release, timer })
    try {
      await this.persistCall(record)
    } catch (error) {
      // The slot was reserved but the ring will never exist: release the
      // caller instead of leaving it waiting on a promise nothing settles.
      this.pending.delete(record.id)
      timer.cancel()
      throw error
    }
    // Deferred so a synchronous throw from a port is caught like a rejection.
    void Promise.resolve()
      .then(() => {
        // The deadline may have fired while the record was being written.
        if (!this.pending.has(record.id)) return
        return this.ports.submit({
          agentId: calleeId,
          prompt: [
            `${callerId} is calling you directly (call ${record.id}). They need your answer inside this exchange.`,
            '',
            '## Question',
            brief,
            '',
            `Answer concisely and end your message with exactly: ${answerMarker(record.id)}`,
            'Your answer will be routed back verbatim; nothing else from this turn travels.'
          ].join('\n'),
          refId: record.id,
          lane: 'main'
        })
      })
      .catch(async (error) => {
        const pending = this.pending.get(record.id)
        if (!pending) return
        pending.timer.cancel()
        this.pending.delete(record.id)
        const declined: CallRecord = {
          ...pending.record,
          status: 'declined',
          completedAt: nowIso(),
          failureNote: `ring could not be delivered: ${messageOf(error)}`
        }
        try {
          await this.persistCall(declined)
        } catch (persistError) {
          console.warn('[subagents] could not persist the declined call:', persistError)
        } finally {
          pending.resolve(declined)
        }
      })
    return outcome
  }

  /**
   * The synchronous refusals for a new call: a wait cycle, the stack floor, or
   * a callee already waiting on another call in this process. Returns the
   * landed status and note, or null when the call may ring.
   */
  private refusalFor(
    callerId: string,
    calleeId: string
  ): { status: 'declined' | 'busy'; failureNote: string } | null {
    const cycle = this.wouldCloseCycle(callerId, calleeId)
    if (cycle !== null) {
      return {
        status: 'declined',
        failureNote: `refused: the call would close a cycle (${cycle.join(' -> ')})`
      }
    }
    if (this.pending.size >= this.maxStackDepth) {
      return {
        status: 'declined',
        failureNote: `refused: the call stack is at its depth floor (${this.maxStackDepth})`
      }
    }
    const calleeOnCall = [...this.pending.values()].some(
      (entry) => entry.record.calleeId === calleeId
    )
    if (calleeOnCall) {
      return {
        status: 'busy',
        failureNote: 'callee is already on a call; call again later or delegate in writing'
      }
    }
    return null
  }

  /** Asks the busy port, but never waits longer than `timeoutMs` for it. */
  private async probeBusy(
    calleeId: string,
    timeoutMs: number
  ): Promise<'free' | 'busy' | 'unknown'> {
    let timer: CallTimer | undefined
    try {
      return await Promise.race([
        this.ports.isBusy(calleeId).then((busy) => (busy ? ('busy' as const) : ('free' as const))),
        new Promise<'unknown'>((resolve) => {
          timer = this.schedule(() => resolve('unknown'), timeoutMs)
        })
      ])
    } finally {
      timer?.cancel()
    }
  }

  /** One prompt delivery, bounded: a port that never settles cannot hang the
   *  caller forever. */
  private async deliver(input: {
    agentId: string
    prompt: string
    refId: string | null
  }): Promise<void> {
    let timer: CallTimer | undefined
    try {
      await Promise.race([
        this.ports.submit({ ...input, lane: 'main' }),
        new Promise<never>((_resolve, reject) => {
          timer = this.schedule(
            () =>
              reject(
                new Error(
                  `delivery to ${input.agentId} did not complete within ${this.deliveryTimeoutMs}ms`
                )
              ),
            this.deliveryTimeoutMs
          )
        })
      ])
    } finally {
      timer?.cancel()
    }
  }

  /** Routes an answer marker from the callee's transcript watcher. */
  async answer(callId: string, answer: string): Promise<CallRecord | null> {
    const pending = this.pending.get(callId)
    if (!pending) return null
    pending.timer.cancel()
    this.pending.delete(callId)
    const completed: CallRecord = {
      ...pending.record,
      status: 'completed',
      answeredAt: pending.record.answeredAt ?? nowIso(),
      completedAt: nowIso(),
      answer: typeof answer === 'string' ? answer : String(answer ?? '')
    }
    try {
      await this.persistCall(completed)
    } catch (error) {
      /* Same rule as expiry: the waiting caller is released even when the
       * record could not be written. */
      console.warn('[subagents] could not persist the completed call:', error)
    } finally {
      pending.resolve(completed)
    }
    return completed
  }

  /** Expires a ringing call whose deadline passed. */
  async expire(callId: string): Promise<void> {
    const pending = this.pending.get(callId)
    if (!pending) return
    pending.timer.cancel()
    this.pending.delete(callId)
    const expired: CallRecord = {
      ...pending.record,
      status: 'timeout',
      completedAt: nowIso(),
      failureNote: `no answer within ${(pending.record.timeoutMs / 1000).toFixed(1)}s`
    }
    try {
      await this.persistCall(expired)
    } catch (error) {
      /* Durability failed, but the caller must still be released: the pending
       * entry is already gone, so nothing else could ever settle its promise. */
      console.warn('[subagents] could not persist the expired call:', error)
    } finally {
      pending.resolve(expired)
    }
  }

  /** Recent call history (newest first), for the phone log. */
  async history(limit = 100): Promise<CallRecord[]> {
    const bounded = Math.min(1000, Math.max(1, Math.floor(limit) || 100))
    const doc = await this.readDocument()
    return [...doc.calls]
      .sort((a, b) => b.placedAt.localeCompare(a.placedAt))
      .slice(0, bounded)
      .map((call) => ({ ...call }))
  }

  /** One call record. */
  async getCall(callId: string): Promise<CallRecord> {
    const found = (await this.readDocument()).calls.find((call) => call.id === callId)
    if (!found) {
      throw new SubagentSwitchboardError(
        'call_not_found',
        `call ${callId} does not exist`
      )
    }
    return { ...found }
  }

  /**
   * Walks the live graph: each pending call is its caller waiting on its
   * callee. If the new callee already waits (directly or transitively) on the
   * new caller, the new call would close a cycle. Returns the path when it
   * does.
   */
  private wouldCloseCycle(callerId: string, calleeId: string): string[] | null {
    const edges = new Map<string, string>()
    for (const pending of this.pending.values()) {
      edges.set(pending.record.callerId, pending.record.calleeId)
    }
    const path = [callerId]
    const seen = new Set<string>([callerId])
    let cursor: string | undefined = calleeId
    while (cursor !== undefined) {
      if (seen.has(cursor)) return [...path, cursor]
      seen.add(cursor)
      path.push(cursor)
      cursor = edges.get(cursor)
    }
    return null
  }

  private async landRefused(
    draft: Omit<CallRecord, 'id' | 'answeredAt' | 'completedAt' | 'answer'>
  ): Promise<CallRecord> {
    const record: CallRecord = {
      id: newId('cld'),
      ...draft,
      answeredAt: null,
      completedAt: nowIso(),
      answer: null
    }
    await this.persistCall(record)
    return { ...record }
  }

  private async persistCall(record: CallRecord): Promise<void> {
    await this.updateDocument((doc) => {
      const index = doc.calls.findIndex((call) => call.id === record.id)
      if (index === -1) doc.calls.push({ ...record })
      else doc.calls[index] = { ...record }
    })
  }
}

/* ── Helpers ──────────────────────────────────────────────────────────── */

/** True when a run has reached any terminal state. */
export function isRunSettled(run: Pick<SubagentRunRecord, 'status'>): boolean {
  return run.status !== 'spawning' && run.status !== 'running'
}

/**
 * Every run spawned below `rootRunId`, transitively, in discovery order.
 * Lineage is `parentRunId` (the run that issued the spawn), not the parent
 * agent id, because one agent can issue many runs. The walk is bounded by the
 * document itself and cycle-proof: a malformed document that points a run at
 * its own descendant can never loop.
 */
function descendantRunIds(doc: SwitchboardDocument, rootRunId: string): string[] {
  const children = new Map<string, string[]>()
  for (const run of doc.runs) {
    if (run.parentRunId === null) continue
    const list = children.get(run.parentRunId)
    if (list) list.push(run.id)
    else children.set(run.parentRunId, [run.id])
  }
  const seen = new Set<string>([rootRunId])
  const found: string[] = []
  const frontier: string[] = [rootRunId]
  while (frontier.length > 0 && found.length < doc.runs.length) {
    const current = frontier.shift()!
    for (const child of children.get(current) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      found.push(child)
      frontier.push(child)
    }
  }
  return found
}

/** A copy a caller can mutate without touching the stored record. */
function cloneRun(run: SubagentRunRecord): SubagentRunRecord {
  return {
    ...run,
    mandate: {
      ...run.mandate,
      allowedTools: [...run.mandate.allowedTools],
      writablePrefixes: [...run.mandate.writablePrefixes]
    }
  }
}

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 9)}…` : id
}

/**
 * True when a settle lost a race it does not need to report as a fault: the
 * run was already settled by another path (same outcome or a conflicting
 * one), or it was pruned. Background settlors (watcher, sweep, cascade)
 * treat all of these as "someone else owns the outcome now".
 */
function isSettlementRace(error: unknown): boolean {
  return (
    error instanceof SubagentSwitchboardError &&
    (error.code === 'run_settled' ||
      error.code === 'settle_conflict' ||
      error.code === 'run_not_found')
  )
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message || error.name
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error) ?? String(error)
  } catch {
    return String(error)
  }
}
