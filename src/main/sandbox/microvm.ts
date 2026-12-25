/**
 * SelfImpulse — the microVM: ephemeral isolated JS workers under real
 * resource ceilings (the sandbox's execution layer).
 *
 * Every untrusted compute task runs inside a `node:worker_threads` worker
 * spawned from an inline source string — never in the main process, never in
 * a shared isolate. The pool:
 *
 * - keeps a warm set of workers (spawn on demand up to a cap, one task per
 *   worker at a time, queued beyond that);
 * - injects a task registry at worker boot: each registered task function
 *   is serialized (`fn.toString()`) by the *trusted main-process code* that
 *   constructs the pool and compiled once inside the worker. This is the
 *   safety boundary, and it is whitelisting, not sandboxing-in-the-abstract:
 *   a sandbox caller can only name a registered task and pass function-free
 *   JSON arguments (validated on the pool side before dispatch and again in
 *   the worker before results are accepted). Arbitrary code never crosses
 *   the boundary — there is no `eval` of anything a sandbox caller supplies;
 * - enforces three ceilings per run: wall-clock (pool-side timer +
 *   `worker.terminate()`), CPU (worker-side `performance.eventLoopUtilization`
 *   sampling feeding a pool-side post-hoc check) and memory (worker-side RSS
 *   sampling plus the V8 `resourceLimits` old-generation cap as the hard
 *   backstop, set one headroom above the soft grant so the runtime baseline
 *   fits under trivial grants);
 * - records every grant breach into the run's `violations` and drives the
 *   `running -> completed | violated | timeout | failed` state machine;
 * - routes WebAssembly through the parser/validator first: `runWasm`
 *   validates the bytes before anything else happens, and only valid
 *   modules are handed to the sandboxed digest task. There is no wasm
 *   interpreter in this layer — validation plus digested metadata is the
 *   sandbox's contract with the module boundary.
 *
 * Node builtins only.
 */

import { Worker } from 'node:worker_threads'
import { performance } from 'node:perf_hooks'
import {
  SelfImpulseError, type CapabilityGrants, type SandboxRun, type SandboxRunId, type WasmReport } from '@shared/sovereign'
import { newId } from '../sovereign-support/contracts'
import { normalizeGrants } from './capabilities'
import { validateWasmModule } from './wasm-validator'

/** Pool-level ceilings; per-run grants may only tighten below these. */
export interface MicroVmLimits {
  cpuSeconds: number
  memoryMb: number
  timeoutMs: number
}

/**
 * A sandbox task. Runs inside a worker; therefore it must be
 * self-contained: no closures over module imports (they do not survive
 * serialization). Node builtins arrive through the injected `require`
 * argument. Arguments and results are JSON-safe by contract.
 */
export type SandboxTask = (
  args: unknown,
  require: (id: string) => unknown
) => unknown | Promise<unknown>

/** Hard backstop added on top of the per-run memory grant. */
const MEMORY_HEADROOM_MB = 64

/** Default maximum number of concurrent workers. */
const DEFAULT_MAX_WORKERS = 4

/** Default worker self-sampling interval for CPU / RSS ceilings. */
const MONITOR_EVERY_MS = 40

/** Estimated argument payload ceiling (postMessage clone safety). */
const MAX_ARGS_BYTES = 8 * 1024 * 1024

/** In-memory run registry bound (stats and recent-run queries). */
const RUN_HISTORY = 200

/**
 * The inline worker source. Static — nothing is interpolated into it, so
 * nothing can inject code through it. Tasks travel as data in the init
 * message and are compiled exactly once, from trusted sources only.
 */
const WORKER_SOURCE: string = [
  "const { parentPort } = require('node:worker_threads')",
  "const { performance } = require('node:perf_hooks')",
  'let registry = {}',
  'let current = null',
  'let monitor = null',
  'function post(msg) { try { parentPort.postMessage(msg) } catch (e) {} }',
  'function jsonSafe(v) {',
  '  if (v === null) return true',
  '  switch (typeof v) {',
  '    case "string": case "boolean": return true',
  '    case "number": return isFinite(v)',
  '    case "object": {',
  '      if (Array.isArray(v)) {',
  '        for (let i = 0; i < v.length; i++) if (!jsonSafe(v[i])) return false',
  '        return true',
  '      }',
  '      const proto = Object.getPrototypeOf(v)',
  '      if (proto !== Object.prototype && proto !== null) return false',
  '      for (const k of Object.keys(v)) if (!jsonSafe(v[k])) return false',
  '      return true',
  '    }',
  '    default: return false',
  '  }',
  '}',
  'function stopMonitor() {',
  '  if (monitor) { clearInterval(monitor); monitor = null }',
  '}',
  'function startMonitor(limits) {',
  '  stopMonitor()',
  '  const everyMs = limits.monitorEveryMs || 40',
  '  const cpuMicrosCeiling = limits.cpuMicros || Infinity',
  '  const memoryBytesCeiling = limits.memoryBytes || Infinity',
  '  monitor = setInterval(function () {',
  '    if (!current || current.reported) return',
  '    const wallMs = performance.now() - current.t0',
  '    const elu = performance.eventLoopUtilization(current.elu0)',
  '    const cpuMicros = elu.utilization * wallMs * 1000',
  '    if (cpuMicros > cpuMicrosCeiling) {',
  '      current.reported = true',
  "      post({ type: 'violation', taskId: current.taskId, kind: 'cpu',",
  "        detail: 'cpu time ' + Math.round(cpuMicros / 1000) + 'ms exceeds the ' + Math.round(cpuMicrosCeiling / 1000) + 'ms ceiling' })",
  '      return',
  '    }',
  '    const rss = process.memoryUsage().rss',
  '    if (rss > memoryBytesCeiling) {',
  '      current.reported = true',
  "      post({ type: 'violation', taskId: current.taskId, kind: 'memory',",
  "        detail: 'rss ' + Math.round(rss / 1048576) + 'MB exceeds the ' + Math.round(memoryBytesCeiling / 1048576) + 'MB ceiling' })",
  '    }',
  '  }, everyMs)',
  '  if (typeof monitor.unref === "function") monitor.unref()',
  '}',
  'async function runTask(msg) {',
  '  if (current !== null) {',
  "    post({ type: 'error', taskId: msg.taskId, message: 'worker is busy' })",
  '    return',
  '  }',
  '  const task = registry[msg.taskName]',
  '  if (!task) {',
  "    post({ type: 'error', taskId: msg.taskId, message: 'unknown task: ' + msg.taskName })",
  '    return',
  '  }',
  '  const t0 = performance.now()',
  '  const elu0 = performance.eventLoopUtilization()',
  '  current = { taskId: msg.taskId, t0: t0, elu0: elu0, reported: false }',
  '  startMonitor(msg.limits || {})',
  '  try {',
  '    const result = await task(msg.args, require)',
  '    if (!jsonSafe(result)) {',
  '      stopMonitor()',
  "      post({ type: 'error', taskId: msg.taskId, message: 'task result is not JSON-safe' })",
  '      return',
  '    }',
  '    const wallMs = performance.now() - t0',
  '    const elu = performance.eventLoopUtilization(elu0)',
  '    const cpuMicros = Math.round(elu.utilization * wallMs * 1000)',
  '    stopMonitor()',
  "    post({ type: 'done', taskId: msg.taskId, result: result,",
  '      stats: { wallMs: wallMs, cpuMicros: cpuMicros, rssBytes: process.memoryUsage().rss } })',
  '  } catch (e) {',
  '    stopMonitor()',
  "    post({ type: 'error', taskId: msg.taskId, message: String((e && e.message) || e) })",
  '  } finally {',
  '    current = null',
  '  }',
  '}',
  'parentPort.on("message", function (msg) {',
  '  if (!msg || typeof msg !== "object") return',
  '  if (msg.type === "init") {',
  '    registry = {}',
  '    for (const task of msg.tasks || []) {',
  '      // Trust boundary: sources come only from the pool constructor',
  '      // (trusted main-process code); sandbox callers only ever send a',
  '      // NAME plus function-free JSON args.',
  '      registry[task.name] = Function("require", \'"use strict"; return (\' + task.src + ")")(require)',
  '    }',
  "    post({ type: 'ready' })",
  '    return',
  '  }',
  '  if (msg.type === "run") {',
  '    runTask(msg)',
  '  }',
  '})'
].join('\n')

/** The built-in, self-contained task registry every pool may reuse. */
export const CORE_TASKS: Readonly<Record<string, SandboxTask>> = {
  /** Sorts an array of numbers (or strings) into a new array. */
  sort: (args: unknown): unknown => {
    if (args === null || typeof args !== 'object' || !Array.isArray((args as { items?: unknown }).items)) {
      throw new Error('sort task requires { items: array }')
    }
    const items = (args as { items: unknown[] }).items
    const first = items.length > 0 ? items[0] : null
    if (first !== null && typeof first === 'number') {
      return [...(items as number[])].sort((a, b) => a - b)
    }
    return [...(items as (string | number)[])].sort((a, b) => String(a).localeCompare(String(b)))
  },
  /** SHA-256 hex digest of a string (utf-8) or of base64 bytes. */
  sha256: (args: unknown, require: (id: string) => unknown): unknown => {
    const crypto = require('node:crypto') as {
      createHash: (a: string) => { update(d: string | Uint8Array): { digest(e: string): string } }
    }
    if (args === null || typeof args !== 'object') {
      throw new Error('sha256 task requires { text } or { base64 }')
    }
    const a = args as { text?: unknown; base64?: unknown }
    if (typeof a.text === 'string') {
      return crypto.createHash('sha256').update(a.text).digest('hex')
    }
    if (typeof a.base64 === 'string') {
      return crypto.createHash('sha256').update(Buffer.from(a.base64, 'base64')).digest('hex')
    }
    throw new Error('sha256 task requires { text } or { base64 }')
  },
  /** Digest + size of a (pre-validated) wasm module handed over base64. */
  'wasm.digest': (args: unknown, require: (id: string) => unknown): unknown => {
    const crypto = require('node:crypto') as {
      createHash: (a: string) => { update(d: string | Uint8Array): { digest(e: string): string } }
    }
    if (args === null || typeof args !== 'object' || typeof (args as { module?: unknown }).module !== 'string') {
      throw new Error('wasm.digest task requires { module: base64 }')
    }
    const bytes = Buffer.from((args as { module: string }).module, 'base64')
    return {
      digest: crypto.createHash('sha256').update(bytes).digest('hex'),
      byteLength: bytes.byteLength
    }
  }
}

/** One in-flight run as seen by the pool. */
interface PendingRun {
  taskId: number
  taskName: string
  args: unknown
  run: SandboxRun
  grants: CapabilityGrants
  resolve: (run: SandboxRun) => void
  timer: ReturnType<typeof setTimeout> | null
  settled: boolean
}

/** One pooled worker and its lifecycle state. */
interface PoolWorker {
  worker: Worker
  busy: PendingRun | null
  terminated: boolean
  /** False until the init handshake resolved — a booting worker is never handed out. */
  ready: boolean
}

/** Pool statistics snapshot. */
export interface MicroVmStats {
  runs: number
  active: number
  workers: number
  idleWorkers: number
  violations: number
}

/**
 * The worker pool. Construct it with the pool ceilings and the trusted task
 * registry; every `run` gets its own grants (which may only tighten below
 * the pool ceilings), an isolated execution slot, and a `SandboxRun`
 * record driven through the full status machine.
 */
export class MicroVm {
  readonly #limits: MicroVmLimits
  readonly #tasks: Readonly<Record<string, SandboxTask>>
  readonly #maxWorkers: number
  readonly #onRun: ((run: SandboxRun) => void) | null
  readonly #workers: PoolWorker[] = []
  readonly #waiters: Array<(worker: PoolWorker | null) => void> = []
  readonly #history: SandboxRun[] = []
  #nextTaskId = 1
  #totalRuns = 0
  #totalViolations = 0
  #shutdown = false

  constructor(opts: {
    limits: MicroVmLimits
    tasks: Record<string, SandboxTask>
    maxWorkers?: number
    onRun?: (run: SandboxRun) => void
  }) {
    this.#limits = normalizeLimits(opts.limits)
    const tasks: Record<string, SandboxTask> = {}
    for (const [name, fn] of Object.entries(opts.tasks ?? {})) {
      if (typeof fn !== 'function') {
        throw new SelfImpulseError('INVALID_INPUT', `task '${name}' must be a function`)
      }
      tasks[name] = fn
    }
    this.#tasks = tasks
    this.#maxWorkers = opts.maxWorkers ?? DEFAULT_MAX_WORKERS
    this.#onRun = opts.onRun ?? null
    if (!Number.isInteger(this.#maxWorkers) || this.#maxWorkers < 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'maxWorkers must be a positive integer')
    }
  }

  /** Names of every registered task (the whitelist, for diagnostics). */
  taskNames(): string[] {
    return Object.keys(this.#tasks).sort()
  }

  /** Current pool statistics. */
  stats(): MicroVmStats {
    let active = 0
    let idle = 0
    let booting = 0
    for (const w of this.#workers) {
      if (w.terminated) continue
      if (w.busy !== null) active++
      else if (w.ready) idle++
      else booting++
    }
    return {
      runs: this.#totalRuns,
      active,
      workers: active + idle + booting,
      idleWorkers: idle,
      violations: this.#totalViolations
    }
  }

  /**
   * Runs one task. Throws `INVALID_INPUT` for malformed calls (unknown
   * task, non-JSON args, grants looser than the pool ceilings); resolves
   * with the terminal `SandboxRun` in every other case — including every
   * violation path (completed / violated / timeout / failed).
   */
  async run(tool: string, taskName: string, args: unknown, grants: CapabilityGrants): Promise<SandboxRun> {
    this.#assertOpen()
    if (typeof tool !== 'string' || tool.length < 1 || tool.length > 128) {
      throw new SelfImpulseError('INVALID_INPUT', 'run: tool must be a string of 1..128 characters')
    }
    if (typeof taskName !== 'string' || !(taskName in this.#tasks)) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `run: unknown task '${String(taskName)}' (the task registry whitelists: ${this.taskNames().join(', ') || 'nothing'})`
      )
    }
    assertJsonArgs(args)
    const normalized = normalizeGrants(grants)
    assertWithinCeilings(normalized, this.#limits)
    const run: SandboxRun = {
      id: newId<SandboxRunId>('sbx'),
      tool,
      grants: normalized,
      startedAt: new Date().toISOString(),
      endedAt: null,
      status: 'running',
      violations: [],
      exitCode: null
    }
    this.#totalRuns++
    const pending: PendingRun = {
      taskId: this.#nextTaskId++,
      taskName,
      args,
      run,
      grants: normalized,
      resolve: () => undefined,
      timer: null,
      settled: false
    }
    const worker = await this.#acquire()
    const promise = new Promise<SandboxRun>((resolve) => {
      pending.resolve = resolve
    })
    this.#dispatch(worker, pending)
    const finished = await promise
    this.#pushHistory(finished)
    this.#onRun?.(finished)
    return finished
  }

  /**
   * Runs a WebAssembly module through the sovereign gates: parse + full
   * validation first, then — and only if valid — the digest task inside the
   * microVM. Invalid modules never reach a worker; their run records end
   * `failed` with the report's error list available to the caller.
   */
  async runWasm(
    tool: string,
    bytes: Uint8Array,
    grants: CapabilityGrants
  ): Promise<{ run: SandboxRun; report: WasmReport }> {
    if (!(bytes instanceof Uint8Array)) {
      throw new SelfImpulseError('INVALID_INPUT', 'runWasm: module bytes must be a Uint8Array')
    }
    const report = validateWasmModule(bytes)
    const normalized = normalizeGrants(grants)
    if (!report.valid) {
      const run: SandboxRun = {
        id: newId<SandboxRunId>('sbx'),
        tool,
        grants: normalized,
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        status: 'failed',
        violations: [],
        exitCode: null
      }
      this.#totalRuns++
      this.#pushHistory(run)
      this.#onRun?.(run)
      return { run, report }
    }
    const moduleArg = Buffer.from(bytes).toString('base64')
    const run = await this.run(tool, 'wasm.digest', { module: moduleArg }, normalized)
    return { run, report }
  }

  /**
   * Resolves once every worker has been terminated and in-flight runs have
   * settled. Safe to call multiple times.
   */
  async shutdown(): Promise<void> {
    this.#shutdown = true
    const pending: Array<Promise<void>> = []
    for (const w of this.#workers) {
      const busy = w.busy
      if (busy !== null && !busy.settled) {
        busy.settled = true
        busy.run.status = 'failed'
        busy.run.endedAt = new Date().toISOString()
        busy.run.violations.push({
          kind: 'time',
          detail: 'sandbox shut down while the task was running'
        })
        pending.push(Promise.resolve(busy.resolve(busy.run)))
      }
      pending.push(this.#terminate(w))
    }
    for (const waiter of this.#waiters.splice(0)) {
      waiter(null)
    }
    await Promise.allSettled(pending)
    this.#workers.length = 0
  }

  /** The most recent runs (newest last), bounded. */
  history(): SandboxRun[] {
    return [...this.#history]
  }

  // -- internals ----------------------------------------------------------

  #assertOpen(): void {
    if (this.#shutdown) {
      throw new SelfImpulseError('CANCELLED', 'the microVM pool has been shut down')
    }
  }

  /** Takes an idle worker, spawns one, or queues until one frees. */
  async #acquire(): Promise<PoolWorker> {
    for (const w of this.#workers) {
      if (!w.terminated && w.ready && w.busy === null) return w
    }
    if (this.#workers.filter((w) => !w.terminated).length < this.#maxWorkers) {
      const w = await this.#spawn()
      return w
    }
    const worker = await new Promise<PoolWorker | null>((resolve) => {
      this.#waiters.push((w: PoolWorker | null) => resolve(w))
    })
    if (worker === null || worker.terminated) {
      throw new SelfImpulseError('CANCELLED', 'the microVM pool was shut down while waiting for a worker')
    }
    return worker
  }

  /** Spawns and boots one worker with the registry compiled in it. */
  async #spawn(): Promise<PoolWorker> {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      resourceLimits: {
        maxOldGenerationSizeMb: Math.ceil(this.#limits.memoryMb + MEMORY_HEADROOM_MB),
        maxYoungGenerationSizeMb: 16,
        stackSizeMb: 4
      }
    })
    const poolWorker: PoolWorker = { worker, busy: null, terminated: false, ready: false }
    this.#workers.push(poolWorker)
    const ready = new Promise<void>((resolve, reject) => {
      const onReady = (msg: WorkerMessage): void => {
        if (isWorkerMessage(msg) && msg.type === 'ready') {
          worker.off('message', onReady)
          resolve()
        }
      }
      worker.on('message', onReady)
      worker.once('error', (err: Error) => {
        worker.off('message', onReady)
        reject(err)
      })
    })
    worker.on('message', (msg: WorkerMessage) => this.#onMessage(poolWorker, msg))
    worker.on('exit', (code: number) => this.#onExit(poolWorker, code))
    worker.on('error', () => this.#onExit(poolWorker, 1))
    worker.postMessage({
      type: 'init',
      tasks: Object.entries(this.#tasks).map(([name, fn]) => ({ name, src: fn.toString() }))
    })
    await ready
    poolWorker.ready = true
    return poolWorker
  }

  /** Dispatches one pending run on one worker. */
  #dispatch(worker: PoolWorker, pending: PendingRun): void {
    worker.busy = pending
    pending.timer = setTimeout(() => {
      this.#onTimeout(worker, pending)
    }, pending.grants.timeoutMs)
    pending.timer.unref()
    worker.worker.postMessage({
      type: 'run',
      taskId: pending.taskId,
      taskName: pending.taskName,
      args: pending.args,
      limits: {
        cpuMicros: Math.round(pending.grants.cpuSeconds * 1_000_000),
        memoryBytes: pending.grants.memoryMb * 1024 * 1024,
        monitorEveryMs: MONITOR_EVERY_MS
      }
    })
  }

  /** Handles worker messages: done / error / violation. */
  #onMessage(worker: PoolWorker, msg: WorkerMessage): void {
    if (!isWorkerMessage(msg)) return
    if (msg.type === 'ready') return
    const pending = worker.busy
    if (pending === null || pending.settled || msg.taskId !== pending.taskId) return
    if (msg.type === 'done') {
      const cpuMicros = typeof msg.stats?.cpuMicros === 'number' ? msg.stats.cpuMicros : 0
      this.#settle(worker, pending, () => {
        const cpuSeconds = cpuMicros / 1_000_000
        if (cpuSeconds > pending.grants.cpuSeconds) {
          pending.run.violations.push({
            kind: 'cpu',
            detail: `task reported ${cpuSeconds.toFixed(3)}s of CPU against a ${pending.grants.cpuSeconds}s ceiling`
          })
          this.#totalViolations++
          pending.run.status = 'violated'
          pending.run.exitCode = 0
        } else {
          pending.run.status = 'completed'
          pending.run.exitCode = 0
        }
        pending.run.endedAt = new Date().toISOString()
      })
      return
    }
    if (msg.type === 'error') {
      this.#settle(worker, pending, () => {
        pending.run.status = 'failed'
        pending.run.endedAt = new Date().toISOString()
      })
      return
    }
    if (msg.type === 'violation') {
      const kind = msg.kind === 'memory' ? 'memory' : 'cpu'
      this.#settle(worker, pending, () => {
        pending.run.status = 'violated'
        pending.run.endedAt = new Date().toISOString()
        pending.run.violations.push({ kind, detail: msg.detail })
        this.#totalViolations++
      })
      void this.#terminate(worker)
    }
  }

  /** Wall-clock ceiling: terminate the worker and record a timeout. */
  #onTimeout(worker: PoolWorker, pending: PendingRun): void {
    if (pending.settled) return
    this.#settle(worker, pending, () => {
      pending.run.status = 'timeout'
      pending.run.endedAt = new Date().toISOString()
      pending.run.violations.push({
        kind: 'time',
        detail: `task exceeded the ${pending.grants.timeoutMs}ms wall-clock ceiling and was terminated`
      })
      this.#totalViolations++
    })
    void this.#terminate(worker)
  }

  /** Worker died: fail any in-flight run that has not settled. */
  #onExit(worker: PoolWorker, code: number): void {
    worker.terminated = true
    const pending = worker.busy
    if (pending !== null && !pending.settled) {
      this.#settle(worker, pending, () => {
        pending.run.status = 'failed'
        pending.run.endedAt = new Date().toISOString()
        pending.run.exitCode = Number.isInteger(code) ? code : null
      })
    }
    // Drop the dead entry so capacity checks and stats stay truthful.
    const idx = this.#workers.indexOf(worker)
    if (idx >= 0) this.#workers.splice(idx, 1)
    this.#notifyFree()
  }

  /** Settles a run exactly once, clears its timer, releases the worker. */
  #settle(worker: PoolWorker, pending: PendingRun, finalize: () => void): void {
    if (pending.settled) return
    pending.settled = true
    if (pending.timer !== null) clearTimeout(pending.timer)
    finalize()
    worker.busy = null
    pending.resolve(pending.run)
    if (!worker.terminated) this.#notifyFree()
  }

  /** Hands a freed worker to the next waiter, if any. */
  #notifyFree(): void {
    const waiter = this.#waiters.shift()
    if (waiter === undefined) return
    for (const w of this.#workers) {
      if (!w.terminated && w.ready && w.busy === null) {
        waiter(w)
        return
      }
    }
    // Every worker busy/terminated: spawn fresh capacity if allowed.
    if (this.#workers.filter((w) => !w.terminated).length < this.#maxWorkers && !this.#shutdown) {
      void this.#spawn().then(
        (w) => waiter(w),
        () => waiter(null)
      )
      return
    }
    // Capacity will free up or shutdown() will flush the waiters; keep the
    // waiter at the front of the line.
    this.#waiters.unshift(waiter)
  }

  /** Terminates one worker (idempotent). */
  async #terminate(worker: PoolWorker): Promise<void> {
    if (worker.terminated) return
    worker.terminated = true
    try {
      await worker.worker.terminate()
    } catch {
      // Termination races are benign: the worker is already gone.
    }
  }

  /** Bounded in-memory history. */
  #pushHistory(run: SandboxRun): void {
    this.#history.push(run)
    if (this.#history.length > RUN_HISTORY) this.#history.shift()
  }
}

/** Messages workers send to the pool. */
type WorkerMessage =
  | { type: 'ready' }
  | { type: 'done'; taskId: number; result: unknown; stats: { wallMs: number; cpuMicros: number; rssBytes: number } }
  | { type: 'error'; taskId: number; message: string }
  | { type: 'violation'; taskId: number; kind: 'cpu' | 'memory'; detail: string }

/** Runtime narrowing of worker messages. */
function isWorkerMessage(msg: unknown): msg is WorkerMessage {
  return typeof msg === 'object' && msg !== null && 'type' in msg
}

/** Validates pool-level limits. */
function normalizeLimits(limits: MicroVmLimits): MicroVmLimits {
  if (
    limits === null ||
    typeof limits !== 'object' ||
    typeof limits.cpuSeconds !== 'number' ||
    !Number.isFinite(limits.cpuSeconds) ||
    limits.cpuSeconds <= 0
  ) {
    throw new SelfImpulseError('INVALID_INPUT', 'microVM limits: cpuSeconds must be a positive number')
  }
  if (!Number.isInteger(limits.memoryMb) || limits.memoryMb <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'microVM limits: memoryMb must be a positive integer')
  }
  if (!Number.isInteger(limits.timeoutMs) || limits.timeoutMs <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'microVM limits: timeoutMs must be a positive integer')
  }
  return limits
}

/** Per-run grants may only tighten below the pool ceilings. */
function assertWithinCeilings(grants: CapabilityGrants, pool: MicroVmLimits): void {
  if (grants.cpuSeconds > pool.cpuSeconds) {
    throw new SelfImpulseError(
      'CAPABILITY_INVALID',
      `run grants ${grants.cpuSeconds}s of CPU but the pool ceiling is ${pool.cpuSeconds}s`
    )
  }
  if (grants.memoryMb > pool.memoryMb) {
    throw new SelfImpulseError(
      'CAPABILITY_INVALID',
      `run grants ${grants.memoryMb}MB of memory but the pool ceiling is ${pool.memoryMb}MB`
    )
  }
  if (grants.timeoutMs > pool.timeoutMs) {
    throw new SelfImpulseError(
      'CAPABILITY_INVALID',
      `run grants ${grants.timeoutMs}ms of wall clock but the pool ceiling is ${pool.timeoutMs}ms`
    )
  }
}

/**
 * Asserts arguments are function-free, cycle-free, finite JSON: plain
 * objects, arrays, strings, booleans, null and finite numbers only. This is
 * the pool-side half of the no-arbitrary-code contract (the worker re-checks
 * results before returning them).
 */
function assertJsonArgs(args: unknown): void {
  const seen = new Set<object>()
  const walk = (value: unknown, budget: { bytes: number }, path: string): void => {
    switch (typeof value) {
      case 'string':
        budget.bytes += value.length
        break
      case 'boolean':
        budget.bytes += 5
        break
      case 'number':
        if (!Number.isFinite(value)) {
          throw new SelfImpulseError('INVALID_INPUT', `task args at ${path}: NaN/Infinity are not JSON-safe`)
        }
        budget.bytes += 16
        break
      case 'object': {
        if (value === null) {
          budget.bytes += 4
          return
        }
        if (seen.has(value as object)) {
          throw new SelfImpulseError('INVALID_INPUT', `task args at ${path}: cyclic structure`)
        }
        seen.add(value as object)
        if (Array.isArray(value)) {
          for (let i = 0; i < value.length; i++) walk(value[i], budget, `${path}[${i}]`)
        } else {
          const proto = Object.getPrototypeOf(value)
          if (proto !== Object.prototype && proto !== null) {
            throw new SelfImpulseError(
              'INVALID_INPUT',
              `task args at ${path}: only plain objects and arrays cross the sandbox boundary`
            )
          }
          for (const key of Object.keys(value as Record<string, unknown>)) {
            walk((value as Record<string, unknown>)[key], budget, `${path}.${key}`)
          }
        }
        seen.delete(value as object)
        break
      }
      default:
        throw new SelfImpulseError(
          'INVALID_INPUT',
          `task args at ${path}: values of type ${typeof value} (functions, undefined, symbols, bigints) never cross the sandbox boundary`
        )
    }
    if (budget.bytes > MAX_ARGS_BYTES) {
      throw new SelfImpulseError('INVALID_INPUT', `task args exceed the ${MAX_ARGS_BYTES}-byte budget`)
    }
  }
  walk(args, { bytes: 0 }, 'args')
}

/** Monotonic-ish microsecond clock for latency instrumentation. */
export function nowMicros(): number {
  return Math.round(performance.now() * 1000)
}
