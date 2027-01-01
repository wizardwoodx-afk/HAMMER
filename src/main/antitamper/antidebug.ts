/**
 * SelfImpulse anti-tamper - runtime anti-analysis heuristics.
 *
 * Best effort by construction, and honest about it. The analysis tooling that
 * actually works against an Electron desktop app is small: the V8 inspector
 * (`--inspect` family, reachable through argv or NODE_OPTIONS), running the
 * binary as plain Node (`ELECTRON_RUN_AS_NODE`, which discards every Electron
 * protection), and hooking frameworks that perturb timing and stack depth.
 *
 * Every detector is advisory: it returns findings with a confidence in 0..1
 * and never crashes, blocks or exits on its own. `IntegrityPolicy` is the
 * executor that turns findings into actions (report / trip / lockdown), and
 * the host wires the handlers to its canary and lockdown flow.
 *
 * Everything is injectable - argv/env getters, clock, work unit, stack prober
 * - so tests drive deterministic sequences instead of real timing noise.
 */

import { SelfImpulseError } from '@shared/contracts'
import { hmacSha256 } from './crypto'

export const ANTIDEBUG_VERSION = 1 as const

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

export type AntiDebugKind =
  | 'inspector-flag'
  | 'node-options'
  | 'run-as-node'
  | 'timing-erratic'
  | 'stack-depth-anomaly'

export interface AntiDebugFinding {
  readonly kind: AntiDebugKind
  /** 0..1 - a calibrated heuristic, never binary certainty. */
  readonly confidence: number
  readonly detail: string
  /** When the detector fired (ISO time). */
  readonly at: string
}

/** Clamps a number into the confidence range. */
export function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value
}

function finding(kind: AntiDebugKind, confidence: number, detail: string): AntiDebugFinding {
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new SelfImpulseError('INVALID_INPUT', 'finding confidence out of range', {
      details: { confidence }
    })
  }
  return { kind, confidence, detail, at: new Date().toISOString() }
}

// ---------------------------------------------------------------------------
// argv / environment inspection
// ---------------------------------------------------------------------------

const INSPECT_FLAGS = new Set([
  '--inspect',
  '--inspect-brk',
  '--inspect-wait',
  '--inspect-port',
  '--debug',
  '--debug-brk',
  '--debug-port',
  '--remote-debugging-port'
])

const INSPECT_PREFIXES = [
  '--inspect=',
  '--inspect-brk=',
  '--inspect-wait=',
  '--inspect-port=',
  '--debug=',
  '--debug-brk=',
  '--debug-port=',
  '--remote-debugging-port='
]

function inspectMatch(token: string): string | null {
  if (INSPECT_FLAGS.has(token)) return token
  for (const prefix of INSPECT_PREFIXES) {
    if (token.startsWith(prefix)) return prefix.slice(0, -1)
  }
  return null
}

/** Scans process argv for inspector/debugger flags. */
export function detectInspectorFlags(argv: readonly string[]): AntiDebugFinding[] {
  const out: AntiDebugFinding[] = []
  for (const arg of argv) {
    const match = inspectMatch(arg)
    if (match) out.push(finding('inspector-flag', 0.95, `argv carries ${match}`))
  }
  return out
}

/** Scans NODE_OPTIONS for smuggled inspector flags. */
export function detectNodeOptions(nodeOptions: string | undefined): AntiDebugFinding[] {
  if (typeof nodeOptions !== 'string' || nodeOptions.length === 0) return []
  const out: AntiDebugFinding[] = []
  for (const token of nodeOptions.split(/\s+/).filter((part) => part.length > 0)) {
    const match = inspectMatch(token)
    if (match) out.push(finding('node-options', 0.98, `NODE_OPTIONS carries ${match}`))
  }
  return out
}

/**
 * ELECTRON_RUN_AS_NODE detection. Sub-process helpers that legitimately set it
 * are marked by the host with `allowRunAsNode`; the main window process never
 * is.
 */
export function detectRunAsNode(
  env: Readonly<Record<string, string | undefined>>,
  opts: { allowRunAsNode?: boolean } = {}
): AntiDebugFinding[] {
  if (opts.allowRunAsNode) return []
  const value = env['ELECTRON_RUN_AS_NODE']
  if (value === undefined) return []
  if (value === '') {
    return [finding('run-as-node', 0.5, 'ELECTRON_RUN_AS_NODE present but empty')]
  }
  return [
    finding('run-as-node', 0.9, 'ELECTRON_RUN_AS_NODE is set while Electron mode is expected')
  ]
}

export interface InspectEnv {
  readonly getArgv?: () => readonly string[]
  readonly getEnv?: () => Readonly<Record<string, string | undefined>>
}

/**
 * One-shot environment sweep. Default getters read the real `process`
 * defensively so the same code runs in main, preload and renderer.
 */
export function scanEnvironment(env: InspectEnv = {}): AntiDebugFinding[] {
  const argv = env.getArgv
    ? env.getArgv()
    : ((globalThis as { process?: { argv?: string[] } }).process?.argv ?? [])
  const processEnv = env.getEnv
    ? env.getEnv()
    : ((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ??
      {})
  return [
    ...detectInspectorFlags(argv),
    ...detectNodeOptions(processEnv['NODE_OPTIONS']),
    ...detectRunAsNode(processEnv)
  ]
}

// ---------------------------------------------------------------------------
// Timing detector - fixed work unit, calibrated baseline, EWMA + variance
// ---------------------------------------------------------------------------

/**
 * Fixed work unit: HMAC-SHA256 churn over 16 KiB x 12 blocks. Deterministic
 * CPU load, so elapsed time measures the machine (and anything hooked into
 * it), not the data.
 */
export function defaultTimingWorkUnit(): void {
  const block = new Uint8Array(16 * 1024).fill(0x61)
  const key = new Uint8Array(32).fill(0x5a)
  for (let i = 0; i < 12; i++) {
    block[0] = i
    hmacSha256(key, block)
  }
}

export interface TimingDetectorOptions {
  /** Monotonic-ish clock (`performance.now` by default); injectable. */
  readonly now?: () => number
  /** Fixed work unit executed per sample. */
  readonly work?: () => void
  /** Samples used to establish the baseline (default 12). */
  readonly calibrateSamples?: number
  /** EWMA smoothing factor (default 0.25). */
  readonly alpha?: number
  /** Erratic when elapsed > spikeFactor x baseline (default 6). */
  readonly spikeFactor?: number
  /** Erratic when |deviation| > varianceFactor x baseline deviation (default 10). */
  readonly varianceFactor?: number
  /** Warm-up samples discarded before calibration (default 2). */
  readonly warmup?: number
}

export interface TimingBaseline {
  readonly ewmaMs: number
  readonly ewmaDevMs: number
  readonly samples: number
}

/**
 * Erratic-timing detector. A debugger stepping through code, or a hooking
 * framework interposing on the engine, stalls the work unit far beyond
 * scheduler noise; the smoothed baseline catches the magnitude.
 *
 * A busy machine can false-positive on the spike heuristic - which is exactly
 * why findings are advisory and the policy layer decides.
 */
export class TimingDetector {
  private readonly now: () => number
  private readonly work: () => void
  private readonly calibrateSamples: number
  private readonly alpha: number
  private readonly spikeFactor: number
  private readonly varianceFactor: number
  private readonly warmup: number
  private ewmaMs: number | null = null
  private ewmaDevMs: number | null = null
  private sampleCount = 0

  constructor(opts: TimingDetectorOptions = {}) {
    this.now = opts.now ?? (() => performance.now())
    this.work = opts.work ?? defaultTimingWorkUnit
    this.calibrateSamples = opts.calibrateSamples ?? 12
    this.alpha = opts.alpha ?? 0.25
    this.spikeFactor = opts.spikeFactor ?? 6
    this.varianceFactor = opts.varianceFactor ?? 10
    this.warmup = opts.warmup ?? 2
    for (const [name, value] of [
      ['calibrateSamples', this.calibrateSamples],
      ['warmup', this.warmup]
    ] as const) {
      if (!Number.isSafeInteger(value) || value < 0 || value > 4096) {
        throw new SelfImpulseError('INVALID_INPUT', `timing detector ${name} out of range`, {
          details: { [name]: value }
        })
      }
    }
    if (!(this.alpha > 0 && this.alpha <= 1)) {
      throw new SelfImpulseError('INVALID_INPUT', 'timing detector alpha must be in (0, 1]')
    }
  }

  private measureOnce(): number {
    const start = this.now()
    this.work()
    return this.now() - start
  }

  private absorb(elapsed: number): void {
    this.sampleCount++
    if (this.ewmaMs === null) {
      this.ewmaMs = elapsed
      this.ewmaDevMs = 0
      return
    }
    const deviation = Math.abs(elapsed - this.ewmaMs)
    this.ewmaMs = this.ewmaMs * (1 - this.alpha) + elapsed * this.alpha
    this.ewmaDevMs = (this.ewmaDevMs ?? 0) * (1 - this.alpha) + deviation * this.alpha
  }

  /** (Re)establishes the baseline and returns it. */
  calibrate(): TimingBaseline {
    this.ewmaMs = null
    this.ewmaDevMs = null
    this.sampleCount = 0
    for (let i = 0; i < this.warmup; i++) this.measureOnce()
    for (let i = 0; i < this.calibrateSamples; i++) this.absorb(this.measureOnce())
    return this.baseline()
  }

  baseline(): TimingBaseline {
    if (this.ewmaMs === null) this.calibrate()
    return {
      ewmaMs: this.ewmaMs as number,
      ewmaDevMs: this.ewmaDevMs ?? 0,
      samples: this.sampleCount
    }
  }

  /** Runs one timed sample; returns a finding when it is erratic, else null. */
  check(): AntiDebugFinding | null {
    if (this.ewmaMs === null || this.sampleCount < this.calibrateSamples) this.calibrate()
    const elapsed = this.measureOnce()
    const baseline = this.ewmaMs as number
    const deviation = this.ewmaDevMs ?? 0

    const spike = baseline > 0 && elapsed > this.spikeFactor * baseline && elapsed - baseline > 2
    const variance = deviation > 0 && Math.abs(elapsed - baseline) > this.varianceFactor * deviation
    const stall = elapsed > 5_000 && elapsed > 20 * baseline

    if (spike || variance || stall) {
      const confidence = clamp01(
        0.55 + (spike ? 0.2 : 0) + (variance ? 0.15 : 0) + (stall ? 0.2 : 0)
      )
      const detail = spike
        ? `work unit took ${elapsed.toFixed(2)}ms vs calibrated ${baseline.toFixed(2)}ms`
        : variance
          ? `timing deviation ${Math.abs(elapsed - baseline).toFixed(2)}ms vs calibrated noise ${deviation.toFixed(2)}ms`
          : `event-loop stall ${elapsed.toFixed(2)}ms`
      return finding('timing-erratic', confidence, detail)
    }
    this.absorb(elapsed)
    return null
  }
}

// ---------------------------------------------------------------------------
// Stack-depth anomaly probe
// ---------------------------------------------------------------------------

export interface StackDepthOptions {
  /** Injectable prober returning an observed stack budget. */
  readonly probe?: () => number
  /** Max recursion frames per probe (default 8192). */
  readonly maxFrames?: number
  /** Relative drift from baseline that counts as an anomaly (default 0.35). */
  readonly driftThreshold?: number
}

/**
 * Measures usable JS stack depth by recursing to RangeError, bounded by
 * `maxFrames`. Debuggers, hooking trampolines and deep instrumentation eat
 * frames; comparing against a calibrated baseline flags them.
 */
export function probeStackDepth(maxFrames = 8192): number {
  let depth = 0
  const recurse = (): void => {
    depth++
    if (depth > maxFrames) throw new Error('stack probe budget exceeded')
    recurse()
  }
  try {
    recurse()
  } catch {
    // RangeError is the normal measurement; the budget error returns
    // maxFrames+1, which still reads as "deeper than baseline allows".
  }
  return depth
}

export class StackDepthMonitor {
  private readonly probeFn: () => number
  private readonly driftThreshold: number
  private baselineDepth: number | null = null

  constructor(opts: StackDepthOptions = {}) {
    this.probeFn = opts.probe ?? (() => probeStackDepth(opts.maxFrames ?? 8192))
    this.driftThreshold = opts.driftThreshold ?? 0.35
    if (!(this.driftThreshold > 0 && this.driftThreshold <= 1)) {
      throw new SelfImpulseError('INVALID_INPUT', 'stack drift threshold must be in (0, 1]')
    }
  }

  /** Median of three probes to shake off scheduler noise. */
  calibrate(): number {
    const samples = [this.probeFn(), this.probeFn(), this.probeFn()].sort((a, b) => a - b)
    this.baselineDepth = samples[1] as number
    return this.baselineDepth
  }

  check(): AntiDebugFinding | null {
    if (this.baselineDepth === null) this.calibrate()
    const observed = this.probeFn()
    const base = this.baselineDepth as number
    if (base <= 0) return null
    const drift = Math.abs(observed - base) / base
    if (drift > this.driftThreshold) {
      return finding(
        'stack-depth-anomaly',
        clamp01(0.5 + drift / 2),
        `stack depth ${observed} vs calibrated ${base} (${(drift * 100).toFixed(1)}% drift)`
      )
    }
    return null
  }
}

// ---------------------------------------------------------------------------
// IntegrityPolicy - turns findings into host actions
// ---------------------------------------------------------------------------

export type PolicyAction = 'ignore' | 'report' | 'trip' | 'lockdown'

/** Canary id the policy trips by default; hosts can name another. */
export const ANTIDEBUG_CANARY_ID = 'can_watchdog_debugger'

export interface IntegrityPolicyOptions {
  /** Confidence at or above which the policy trips (default 0.7). */
  readonly tripConfidence?: number
  /** Confidence at or above which it escalates to lockdown (default 0.9). */
  readonly lockdownConfidence?: number
  /** Same-kind repeats before confidence escalates (default 3). */
  readonly repeatsToEscalate?: number
  /** Confidence added per repeat past the escalation point (default 0.15). */
  readonly escalationBump?: number
  /** Advisory sink - every finding lands here first. */
  readonly onFinding?: (finding: AntiDebugFinding) => void
  readonly onTrip?: (finding: AntiDebugFinding) => void
  /** Host decides the lockdown response (disable features / exit / wipe). */
  readonly onLockdown?: (finding: AntiDebugFinding) => void
  /** Canary wiring; the host passes its registry's trip function. */
  readonly tripCanary?: (id: string, context?: Readonly<Record<string, unknown>>) => unknown
  readonly canaryTokenId?: string
}

/**
 * Pure decision logic over findings:
 *   confidence >= lockdownConfidence        -> lockdown
 *   confidence >= tripConfidence            -> trip
 *   repeated same-kind sub-threshold noise  -> escalated confidence
 *   otherwise                               -> report only
 *
 * Never throws and never exits - the host's lockdown handler is the only
 * place that can decide to stop the app.
 */
export class IntegrityPolicy {
  private readonly tripConfidence: number
  private readonly lockdownConfidence: number
  private readonly repeatsToEscalate: number
  private readonly escalationBump: number
  private readonly kindCounts = new Map<AntiDebugKind, { count: number; lastAt: number }>()
  private readonly seenFindings: AntiDebugFinding[] = []

  constructor(private readonly opts: IntegrityPolicyOptions = {}) {
    this.tripConfidence = opts.tripConfidence ?? 0.7
    this.lockdownConfidence = opts.lockdownConfidence ?? 0.9
    this.repeatsToEscalate = opts.repeatsToEscalate ?? 3
    this.escalationBump = opts.escalationBump ?? 0.15
    if (this.lockdownConfidence < this.tripConfidence) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        'lockdown confidence must be at or above trip confidence',
        { details: { trip: this.tripConfidence, lockdown: this.lockdownConfidence } }
      )
    }
  }

  /** Escalated confidence for a finding given its repeat history. */
  escalate(value: AntiDebugFinding): number {
    const record = this.kindCounts.get(value.kind)
    let confidence = value.confidence
    if (record) {
      record.count++
      record.lastAt = Date.now()
      if (record.count >= this.repeatsToEscalate) {
        const bumps = Math.floor(record.count - this.repeatsToEscalate + 1)
        confidence = clamp01(confidence + bumps * this.escalationBump)
      }
    } else {
      this.kindCounts.set(value.kind, { count: 1, lastAt: Date.now() })
    }
    return confidence
  }

  /** Feeds one finding through the policy and returns the action taken. */
  report(raw: AntiDebugFinding): PolicyAction {
    const escalated = this.escalate(raw)
    const value: AntiDebugFinding =
      escalated !== raw.confidence ? { ...raw, confidence: escalated } : raw
    this.seenFindings.push(value)
    this.opts.onFinding?.(value)

    if (value.confidence >= this.lockdownConfidence) {
      this.opts.tripCanary?.(this.opts.canaryTokenId ?? ANTIDEBUG_CANARY_ID, {
        surface: 'antidebug-policy',
        action: 'lockdown',
        kind: value.kind,
        confidence: value.confidence,
        detail: value.detail
      })
      this.opts.onLockdown?.(value)
      return 'lockdown'
    }
    if (value.confidence >= this.tripConfidence) {
      this.opts.tripCanary?.(this.opts.canaryTokenId ?? ANTIDEBUG_CANARY_ID, {
        surface: 'antidebug-policy',
        action: 'trip',
        kind: value.kind,
        confidence: value.confidence,
        detail: value.detail
      })
      this.opts.onTrip?.(value)
      return 'trip'
    }
    return 'report'
  }

  /** Reports an environment sweep and maps each finding to its action. */
  reportEnvironment(env: InspectEnv = {}): PolicyAction[] {
    return scanEnvironment(env).map((value) => this.report(value))
  }

  findings(): readonly AntiDebugFinding[] {
    return [...this.seenFindings]
  }

  kindRepeatCount(kind: AntiDebugKind): number {
    return this.kindCounts.get(kind)?.count ?? 0
  }

  reset(): void {
    this.kindCounts.clear()
    this.seenFindings.length = 0
  }
}

// ---------------------------------------------------------------------------
// Runtime wiring
// ---------------------------------------------------------------------------

export interface AntidebugRuntimeOptions extends IntegrityPolicyOptions {
  readonly timing?: TimingDetectorOptions
  readonly stack?: StackDepthOptions
  /** Explicit environment getters, winning over the real process read. */
  readonly envScan?: InspectEnv
  readonly getArgv?: () => readonly string[]
  readonly getEnv?: () => Readonly<Record<string, string | undefined>>
  /** Feed environment findings through the policy during the first sweep. */
  readonly runInitialScan?: boolean
}

export interface AntidebugRuntime {
  readonly policy: IntegrityPolicy
  readonly timing: TimingDetector
  readonly stack: StackDepthMonitor
  /** Runs every detector once and feeds findings through the policy. */
  sweep(): readonly AntiDebugFinding[]
}

/**
 * Builds the default best-effort runtime for the Electron main process:
 * environment sweep + timing check + stack probe, all routed through an
 * `IntegrityPolicy` whose handlers the host wires to its canary and lockdown
 * flow.
 */
export function createAntidebugRuntime(opts: AntidebugRuntimeOptions = {}): AntidebugRuntime {
  const policy = new IntegrityPolicy(opts)
  const timing = new TimingDetector(opts.timing)
  const stack = new StackDepthMonitor(opts.stack)
  const envScan: InspectEnv =
    opts.envScan ??
    (opts.getArgv !== undefined || opts.getEnv !== undefined
      ? { getArgv: opts.getArgv, getEnv: opts.getEnv }
      : {})
  return {
    policy,
    timing,
    stack,
    sweep() {
      const out: AntiDebugFinding[] = [...scanEnvironment(envScan)]
      if (opts.runInitialScan) for (const value of out) policy.report(value)
      const timingFinding = timing.check()
      if (timingFinding) {
        out.push(timingFinding)
        policy.report(timingFinding)
      }
      const stackFinding = stack.check()
      if (stackFinding) {
        out.push(stackFinding)
        policy.report(stackFinding)
      }
      return out
    }
  }
}
