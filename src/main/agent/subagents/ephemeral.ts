/**
 * Event-Triggered Ephemeral Sub-Agents.
 *
 * Spawns short-lived, isolated, least-privilege leaf sub-agents in response to:
 * - `schedule`   — cron / proactive routine ticks
 * - `file`       — workspace / file change events
 * - `webhook`    — authenticated webhook or channel message events
 * - `delegation` — bounded delegation from a parent task or coworker
 *
 * Invariants enforced in code (never in prose):
 * 1. **Immutable engine binding**: every run is bound at spawn time to its
 *    parent's immutable engine (`'personal' | 'work'`). A caller attempting to
 *    switch or override a parent's engine fails closed with
 *    `ephemeral/engine_immutable`.
 * 2. **Least-privilege tool scoping**: candidate tools are intersected with
 *    both the read-only ephemeral allowlist AND `toolPermissionForEngine`
 *    (`modeGate` -> `engines/policy`). Mutating/shell/browser/GUI tools are
 *    always denied for ephemeral leaf runs and recorded in `deniedTools`.
 * 3. **Bounded concurrency & TTL**: simultaneous active runs are capped at
 *    `maxConcurrency`, and every run is guarded by a strict TTL timer that
 *    aborts its `AbortController` and settles it as `timed_out`.
 * 4. **Deterministic lifecycle & disposal**: every run emits structured
 *    lifecycle events (`spawned -> running -> terminal -> disposed`), clears
 *    timers/controllers/scratch memory inside `finally`, and persists a
 *    secret-free audit entry to the signed runtime audit ledger.
 */
import type { EngineId } from '@shared/engines'
import type { RuntimeAuditEvent } from '@shared/audit'
import type {
  EphemeralLifecycleStage,
  EphemeralSubagentLifecycleEvent,
  EphemeralSubagentListFilter,
  EphemeralSubagentRun,
  EphemeralSubagentSnapshot,
  EphemeralSubagentTriggerInput,
  EphemeralTriggerKind,
  SubagentStaffRole
} from '@shared/types'
import { runtimeAudit } from '../../audit/runtime'
import { assertEngineUnchanged, EngineImmutableError } from '../../engines/policy'
import { taskEngineId } from '../../engines/taskEngine'
import { store } from '../../store'
import { newId, nowIso } from '../../util'
import { toolPermissionForEngine } from '../tools/modeGate'
import type { AgentTool } from '../tools/types'
import { isSubagentRole } from './roles'

/* ── Constants ──────────────────────────────────────────────────────────── */

export const EPHEMERAL_TRIGGER_KINDS: readonly EphemeralTriggerKind[] = [
  'schedule',
  'file',
  'webhook',
  'delegation'
] as const

export const DEFAULT_EPHEMERAL_MAX_CONCURRENCY = 4
export const DEFAULT_EPHEMERAL_TTL_MS = 30_000
export const MIN_EPHEMERAL_TTL_MS = 250
export const MAX_EPHEMERAL_TTL_MS = 300_000
export const MAX_EPHEMERAL_HISTORY = 100
export const MAX_EPHEMERAL_INSTRUCTION_CHARS = 4_000

/**
 * Read-only tools an ephemeral event-triggered sub-agent may ever receive.
 * Writes, deletes, shell execution, browser actuation, and GUI control are
 * excluded by construction even if the parent runs on the Work engine.
 */
export const EPHEMERAL_READ_ONLY_TOOLS: readonly string[] = [
  'read_file',
  'search_files',
  'list_directory',
  'web_search',
  'list_tasks',
  'read_document'
] as const

const READ_ONLY_TOOL_SET: ReadonlySet<string> = new Set(EPHEMERAL_READ_ONLY_TOOLS)

/* ── Errors ─────────────────────────────────────────────────────────────── */

export type EphemeralSubagentErrorCode =
  | 'ephemeral/invalid_input'
  | 'ephemeral/engine_immutable'
  | 'ephemeral/concurrency_limit'
  | 'ephemeral/ttl_invalid'
  | 'ephemeral/policy_denied'
  | 'ephemeral/timed_out'
  | 'ephemeral/cancelled'
  | 'ephemeral/execution_failed'

export class EphemeralSubagentError extends Error {
  readonly code: EphemeralSubagentErrorCode

  constructor(code: EphemeralSubagentErrorCode, message: string) {
    super(message)
    this.name = 'EphemeralSubagentError'
    this.code = code
  }
}

/* ── Executor & Options ─────────────────────────────────────────────────── */

export interface EphemeralExecutionContext {
  run: Readonly<EphemeralSubagentRun>
  engineId: EngineId
  allowedTools: readonly string[]
  signal: AbortSignal
  /** Isolated per-run scratch storage, cleared unconditionally during disposal. */
  scratch: Map<string, unknown>
}

export interface EphemeralExecutionOutput {
  summary: string
  findings?: string[]
}

export type EphemeralSubagentExecutor = (
  ctx: EphemeralExecutionContext
) => Promise<EphemeralExecutionOutput>

export interface EphemeralAuditWriter {
  record: (event: RuntimeAuditEvent) => Promise<unknown> | unknown
}

export interface EphemeralSubagentLifecycleNotification {
  runId: string
  engineId: EngineId
  triggerKind: EphemeralTriggerKind
  event: EphemeralSubagentLifecycleEvent
  status: EphemeralLifecycleStage
}

export type EphemeralLifecycleListener = (
  notification: EphemeralSubagentLifecycleNotification
) => void

export interface EphemeralSubagentManagerOptions {
  maxConcurrency?: number
  defaultTtlMs?: number
  maxHistory?: number
  executor?: EphemeralSubagentExecutor
  audit?: EphemeralAuditWriter
  resolveParentEngine?: (input: {
    parentTaskId?: string
    parentCoworkerId?: string
  }) => EngineId | undefined
  now?: () => string
}

/* ── Tool Scoping ───────────────────────────────────────────────────────── */

function minimalToolStub(name: string): AgentTool {
  return {
    name,
    title: name,
    description: name,
    inputSchema: {},
    sideEffect: 'read',
    risk: 'low',
    approval: 'never',
    execute: async () => ({ content: '' })
  }
}

export interface EphemeralToolScopeResult {
  allowedTools: string[]
  deniedTools: string[]
}

/**
 * Compute least-privilege tools for an ephemeral sub-agent.
 * A tool survives only when it is in `EPHEMERAL_READ_ONLY_TOOLS` AND allowed
 * by `modeGate` (`toolPermissionForEngine` -> `engines/policy`).
 */
export function resolveEphemeralTools(
  engineId: EngineId,
  requestedTools?: readonly string[]
): EphemeralToolScopeResult {
  const candidates =
    requestedTools && requestedTools.length > 0
      ? [...new Set(requestedTools.map((t) => t.trim()).filter(Boolean))]
      : [...EPHEMERAL_READ_ONLY_TOOLS]

  const allowedTools: string[] = []
  const deniedTools: string[] = []

  for (const name of candidates) {
    if (!READ_ONLY_TOOL_SET.has(name)) {
      deniedTools.push(name)
      continue
    }
    const decision = toolPermissionForEngine(minimalToolStub(name), engineId)
    if (decision.allowed) {
      allowedTools.push(name)
    } else {
      deniedTools.push(name)
    }
  }

  return { allowedTools, deniedTools }
}

/* ── Helpers ────────────────────────────────────────────────────────────── */

function cloneRun(run: EphemeralSubagentRun): EphemeralSubagentRun {
  return {
    ...run,
    lifecycle: run.lifecycle.map((e) => ({ ...e })),
    allowedTools: [...run.allowedTools],
    deniedTools: [...run.deniedTools],
    ...(run.findings ? { findings: [...run.findings] } : {})
  }
}

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw
    .replace(/\b(sk|pk|xoxb|xoxp|ghp|gho|glpat)-[A-Za-z0-9_-]{8,}\b/g, '[redacted-token]')
    .replace(/(bearer\s+)[A-Za-z0-9._~+/-]+/gi, '$1[redacted]')
    .slice(0, 400)
}

function defaultParentEngineResolver(input: {
  parentTaskId?: string
}): EngineId | undefined {
  if (!input.parentTaskId) return undefined
  try {
    const task = store.getTask(input.parentTaskId)
    return task ? taskEngineId(task) : undefined
  } catch {
    return undefined
  }
}

function defaultExecutor(ctx: EphemeralExecutionContext): Promise<EphemeralExecutionOutput> {
  if (ctx.signal.aborted) {
    return Promise.reject(new EphemeralSubagentError('ephemeral/cancelled', 'Run aborted before execution.'))
  }
  const toolSummary =
    ctx.allowedTools.length > 0 ? ctx.allowedTools.join(', ') : 'none (strictly isolated)'
  const deniedCount = ctx.run.deniedTools.length
  return Promise.resolve({
    summary: `Ephemeral ${ctx.run.role} run handled ${ctx.run.triggerKind} event from "${ctx.run.triggerSource}" under ${ctx.engineId} engine.`,
    findings: [
      `Engine locked: ${ctx.engineId} (immutable)`,
      `Least-privilege tools granted: ${toolSummary}`,
      deniedCount > 0
        ? `Denied ${deniedCount} non-permitted tool(s): ${ctx.run.deniedTools.join(', ')}`
        : 'All requested tools passed read-only engine policy.',
      `TTL budget: ${ctx.run.ttlMs}ms`
    ]
  })
}

/* ── Manager ────────────────────────────────────────────────────────────── */

export class EphemeralSubagentManager {
  readonly maxConcurrency: number
  readonly defaultTtlMs: number
  private readonly maxHistory: number
  private readonly executor: EphemeralSubagentExecutor
  private readonly audit: EphemeralAuditWriter
  private readonly resolveParentEngine: (input: {
    parentTaskId?: string
    parentCoworkerId?: string
  }) => EngineId | undefined
  private readonly now: () => string

  private readonly byId = new Map<string, EphemeralSubagentRun>()
  private readonly order: string[] = []
  private readonly activeIds = new Set<string>()
  private readonly controllers = new Map<string, AbortController>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly scratches = new Map<string, Map<string, unknown>>()
  private readonly listeners = new Set<EphemeralLifecycleListener>()

  constructor(options: EphemeralSubagentManagerOptions = {}) {
    this.maxConcurrency = Math.max(
      1,
      Math.floor(options.maxConcurrency ?? DEFAULT_EPHEMERAL_MAX_CONCURRENCY)
    )
    this.defaultTtlMs = Math.min(
      MAX_EPHEMERAL_TTL_MS,
      Math.max(MIN_EPHEMERAL_TTL_MS, Math.floor(options.defaultTtlMs ?? DEFAULT_EPHEMERAL_TTL_MS))
    )
    this.maxHistory = Math.max(10, Math.floor(options.maxHistory ?? MAX_EPHEMERAL_HISTORY))
    this.executor = options.executor ?? defaultExecutor
    this.audit = options.audit ?? runtimeAudit
    this.resolveParentEngine = options.resolveParentEngine ?? defaultParentEngineResolver
    this.now = options.now ?? nowIso
  }

  /** Subscribe to structured lifecycle transitions. Returns an unsubscribe function. */
  onLifecycle(listener: EphemeralLifecycleListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  get activeCount(): number {
    return this.activeIds.size
  }

  /** Snapshot active and recent runs, newest first. */
  list(filter?: EphemeralSubagentListFilter): EphemeralSubagentSnapshot {
    const limit =
      filter?.limit && Number.isInteger(filter.limit) && filter.limit > 0
        ? Math.min(filter.limit, this.maxHistory)
        : this.maxHistory

    const runs: EphemeralSubagentRun[] = []
    for (let i = this.order.length - 1; i >= 0 && runs.length < limit; i -= 1) {
      const run = this.byId.get(this.order[i])
      if (!run) continue
      if (filter?.engineId && run.engineId !== filter.engineId) continue
      if (filter?.status && run.status !== filter.status) continue
      if (filter?.triggerKind && run.triggerKind !== filter.triggerKind) continue
      runs.push(cloneRun(run))
    }

    return {
      activeCount: this.activeIds.size,
      maxConcurrency: this.maxConcurrency,
      runs
    }
  }

  get(id: string): EphemeralSubagentRun | undefined {
    const run = this.byId.get(id)
    return run ? cloneRun(run) : undefined
  }

  /** Cancel an active run by id. Returns true if an active run was signalled. */
  cancel(id: string): boolean {
    const controller = this.controllers.get(id)
    if (!controller || !this.activeIds.has(id)) return false
    if (!controller.signal.aborted) {
      controller.abort('cancelled')
    }
    return true
  }

  /**
   * Validate, bind engine immutably, enforce concurrency/TTL/tool policy,
   * execute the ephemeral sub-agent, persist an audit entry, and unconditionally
   * dispose all per-run resources.
   */
  async trigger(
    input: EphemeralSubagentTriggerInput,
    options?: {
      parentEngineId?: EngineId
      executor?: EphemeralSubagentExecutor
    }
  ): Promise<EphemeralSubagentRun> {
    this.validateInput(input)

    const ttlMs = input.ttlMs ?? this.defaultTtlMs
    if (!Number.isFinite(ttlMs) || ttlMs < MIN_EPHEMERAL_TTL_MS || ttlMs > MAX_EPHEMERAL_TTL_MS) {
      throw new EphemeralSubagentError(
        'ephemeral/ttl_invalid',
        `TTL must be between ${MIN_EPHEMERAL_TTL_MS}ms and ${MAX_EPHEMERAL_TTL_MS}ms.`
      )
    }

    const engineId = this.bindImmutableEngine(input, options?.parentEngineId)

    if (this.activeIds.size >= this.maxConcurrency) {
      await this.recordAudit({
        actor: 'system',
        actorId: 'ephemeral-subagent-manager',
        taskId: input.parentTaskId,
        action: 'ephemeral_subagent.rejected',
        outcome: 'denied',
        target: input.triggerSource,
        detail: `Concurrency cap reached (${this.maxConcurrency}).`,
        metadata: {
          engineId,
          triggerKind: input.triggerKind,
          reason: 'concurrency_limit'
        }
      })
      throw new EphemeralSubagentError(
        'ephemeral/concurrency_limit',
        `Ephemeral sub-agent concurrency cap reached (${this.maxConcurrency}/${this.maxConcurrency}).`
      )
    }

    const role: SubagentStaffRole =
      input.role && isSubagentRole(input.role) ? input.role : 'analyze'
    const { allowedTools, deniedTools } = resolveEphemeralTools(engineId, input.requestedTools)

    const id = `eph_${newId()}`
    const spawnedAt = this.now()
    const run: EphemeralSubagentRun = {
      id,
      ...(input.parentTaskId ? { parentTaskId: input.parentTaskId } : {}),
      ...(input.parentCoworkerId ? { parentCoworkerId: input.parentCoworkerId } : {}),
      engineId,
      triggerKind: input.triggerKind,
      triggerSource: input.triggerSource.trim(),
      role,
      instruction: input.instruction.trim().slice(0, MAX_EPHEMERAL_INSTRUCTION_CHARS),
      status: 'spawned',
      lifecycle: [],
      allowedTools,
      deniedTools,
      ttlMs: Math.floor(ttlMs),
      spawnedAt,
      disposed: false,
      audited: false
    }

    this.storeRun(run)
    this.activeIds.add(id)

    const controller = new AbortController()
    const scratch = new Map<string, unknown>()
    this.controllers.set(id, controller)
    this.scratches.set(id, scratch)

    const startMs = Date.now()
    this.transition(run, 'spawned', `${run.triggerKind}:${run.triggerSource} [${engineId}]`)

    let timedOut = false
    let timeoutReject: ((err: Error) => void) | undefined
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutReject = reject
    })

    const timer = setTimeout(() => {
      timedOut = true
      if (!controller.signal.aborted) controller.abort('ttl_exceeded')
      timeoutReject?.(
        new EphemeralSubagentError(
          'ephemeral/timed_out',
          `Ephemeral sub-agent exceeded TTL of ${run.ttlMs}ms.`
        )
      )
    }, run.ttlMs)
    this.timers.set(id, timer)

    const activeExecutor = options?.executor ?? this.executor

    try {
      run.startedAt = this.now()
      this.transition(run, 'running', `Executing with ${allowedTools.length} read-only tool(s)`)

      const output = await Promise.race([
        activeExecutor({
          run: cloneRun(run),
          engineId,
          allowedTools,
          signal: controller.signal,
          scratch
        }),
        timeoutPromise
      ])

      if (timedOut) {
        throw new EphemeralSubagentError(
          'ephemeral/timed_out',
          `Ephemeral sub-agent exceeded TTL of ${run.ttlMs}ms.`
        )
      }
      if (controller.signal.aborted) {
        throw new EphemeralSubagentError('ephemeral/cancelled', 'Ephemeral sub-agent was cancelled.')
      }

      run.endedAt = this.now()
      run.durationMs = Date.now() - startMs
      run.summary = String(output?.summary ?? '').slice(0, 1_000)
      if (Array.isArray(output?.findings)) {
        run.findings = output.findings.map((f) => String(f).slice(0, 400)).slice(0, 12)
      }
      this.transition(run, 'completed', 'Completed within TTL and policy scope.')
    } catch (err) {
      run.endedAt = this.now()
      run.durationMs = Date.now() - startMs

      if (timedOut || (err instanceof EphemeralSubagentError && err.code === 'ephemeral/timed_out')) {
        run.errorCode = 'ephemeral/timed_out'
        run.error = `Timed out after ${run.ttlMs}ms.`
        this.transition(run, 'timed_out', run.error)
      } else if (
        controller.signal.aborted ||
        (err instanceof EphemeralSubagentError && err.code === 'ephemeral/cancelled')
      ) {
        run.errorCode = 'ephemeral/cancelled'
        run.error = 'Cancelled before completion.'
        this.transition(run, 'cancelled', run.error)
      } else {
        run.errorCode =
          err instanceof EphemeralSubagentError ? err.code : 'ephemeral/execution_failed'
        run.error = sanitizeErrorMessage(err)
        this.transition(run, 'failed', run.error)
      }
    } finally {
      this.disposeRun(run, scratch)
    }

    return cloneRun(run)
  }

  /** Abort all in-flight runs and dispose all resources cleanly. */
  disposeAll(): void {
    for (const id of [...this.activeIds]) {
      this.cancel(id)
    }
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
    this.controllers.clear()
    for (const scratch of this.scratches.values()) {
      scratch.clear()
    }
    this.scratches.clear()
  }

  /* ── Internals ────────────────────────────────────────────────────────── */

  private validateInput(input: EphemeralSubagentTriggerInput): void {
    if (!input || typeof input !== 'object') {
      throw new EphemeralSubagentError('ephemeral/invalid_input', 'Trigger input must be an object.')
    }
    if (!EPHEMERAL_TRIGGER_KINDS.includes(input.triggerKind)) {
      throw new EphemeralSubagentError(
        'ephemeral/invalid_input',
        `Unsupported trigger kind "${String(input.triggerKind)}".`
      )
    }
    if (typeof input.triggerSource !== 'string' || !input.triggerSource.trim()) {
      throw new EphemeralSubagentError(
        'ephemeral/invalid_input',
        'A non-empty triggerSource is required.'
      )
    }
    if (typeof input.instruction !== 'string' || !input.instruction.trim()) {
      throw new EphemeralSubagentError(
        'ephemeral/invalid_input',
        'A non-empty instruction is required.'
      )
    }
    if (input.engineId !== undefined && input.engineId !== 'personal' && input.engineId !== 'work') {
      throw new EphemeralSubagentError(
        'ephemeral/invalid_input',
        `Invalid engineId "${String(input.engineId)}". Expected "personal" or "work".`
      )
    }
  }

  private bindImmutableEngine(
    input: EphemeralSubagentTriggerInput,
    explicitParentEngine?: EngineId
  ): EngineId {
    const parentEngine =
      explicitParentEngine ??
      this.resolveParentEngine({
        parentTaskId: input.parentTaskId,
        parentCoworkerId: input.parentCoworkerId
      })

    if (parentEngine) {
      try {
        assertEngineUnchanged(parentEngine, input.engineId)
      } catch (err) {
        if (err instanceof EngineImmutableError) {
          throw new EphemeralSubagentError('ephemeral/engine_immutable', err.message)
        }
        throw err
      }
      return parentEngine
    }

    return input.engineId ?? 'personal'
  }

  private storeRun(run: EphemeralSubagentRun): void {
    this.byId.set(run.id, run)
    if (!this.order.includes(run.id)) this.order.push(run.id)
    while (this.order.length > this.maxHistory) {
      const oldest = this.order.shift()
      if (oldest && !this.activeIds.has(oldest)) {
        this.byId.delete(oldest)
      } else if (oldest) {
        this.order.push(oldest)
        break
      }
    }
  }

  private transition(
    run: EphemeralSubagentRun,
    stage: EphemeralLifecycleStage,
    detail?: string
  ): void {
    const event: EphemeralSubagentLifecycleEvent = {
      stage,
      at: this.now(),
      ...(detail ? { detail } : {})
    }
    run.status = stage
    run.lifecycle.push(event)

    const notification: EphemeralSubagentLifecycleNotification = {
      runId: run.id,
      engineId: run.engineId,
      triggerKind: run.triggerKind,
      event: { ...event },
      status: stage
    }
    for (const listener of this.listeners) {
      try {
        listener(notification)
      } catch {
        // Listener failures must never corrupt lifecycle or prevent disposal.
      }
    }
  }

  private disposeRun(run: EphemeralSubagentRun, scratch: Map<string, unknown>): void {
    const timer = this.timers.get(run.id)
    if (timer) {
      clearTimeout(timer)
      this.timers.delete(run.id)
    }
    this.controllers.delete(run.id)
    scratch.clear()
    this.scratches.delete(run.id)
    this.activeIds.delete(run.id)

    const terminalStatus = run.status
    run.disposed = true
    run.disposedAt = this.now()
    this.transition(run, 'disposed', `Disposed after ${terminalStatus}`)

    const outcome =
      terminalStatus === 'completed'
        ? 'ok'
        : terminalStatus === 'cancelled'
          ? 'denied'
          : 'error'

    void this.recordAudit({
      actor: 'system',
      actorId: 'ephemeral-subagent-manager',
      taskId: run.parentTaskId,
      runId: run.id,
      role: run.role,
      action: `ephemeral_subagent.${terminalStatus}`,
      outcome,
      target: `${run.triggerKind}:${run.triggerSource}`,
      detail: run.error ?? run.summary ?? terminalStatus,
      metadata: {
        engineId: run.engineId,
        triggerKind: run.triggerKind,
        allowedTools: run.allowedTools,
        deniedTools: run.deniedTools,
        ttlMs: run.ttlMs,
        durationMs: run.durationMs,
        disposed: true,
        errorCode: run.errorCode
      }
    }).then((ok) => {
      if (ok) run.audited = true
    })
  }

  private async recordAudit(event: RuntimeAuditEvent): Promise<boolean> {
    try {
      await this.audit.record(event)
      return true
    } catch {
      return false
    }
  }
}

export const ephemeralSubagentManager = new EphemeralSubagentManager()
