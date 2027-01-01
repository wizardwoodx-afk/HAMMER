/**
 * SelfImpulse — the accessibility manager.
 *
 * The single front door for zero-screenshot OS control: it selects the
 * platform bridge (AT-SPI on Linux, UIA on Windows, AX on macOS, DOM for
 * browser pages), captures snapshots with timing and caching, routes
 * planned steps to the active bridge's action port, and drives batch
 * execution with mid-batch pausing on the inspector's verdict.
 */
import { SelfImpulseError } from '../sovereign-support/contracts'
import type { A11yBatch, A11ySnapshot, A11yStep } from '@shared/sovereign'
import { nowIso } from '../sovereign-support/fs-utils'
import { buildDomSnapshot } from './dombridge'
import type { DomCapture } from './dombridge'
import { AllowAllPolicy, BatchLedger, inspectBatch, cursorAfterPause, advanceCursor, mayExecuteAt } from './batch'
import type { BatchCursor, BatchInspection, BatchPolicyPort } from './batch'
import { resolveStep } from './planner'
import type { PlannerIntent } from './planner'

// ---------------------------------------------------------------------------
// The bridge seam
// ---------------------------------------------------------------------------

/** The action surface every bridge adapter implements. */
export interface BridgeActionPort {
  /** Which bridge this port executes for. */
  readonly bridge: A11ySnapshot['bridge']
  click(ref: string): Promise<void>
  focus(ref: string): Promise<void>
  set_value(ref: string, text: string): Promise<void>
  select(ref: string): Promise<void>
  toggle(ref: string): Promise<void>
  scroll(ref: string): Promise<void>
  activate(ref: string): Promise<void>
}

/** A captured bridge session: one snapshot + its action port. */
export interface BridgeSession {
  snapshot: A11ySnapshot
  actions: BridgeActionPort
}

/**
 * The seam the platform bridges plug into. One adapter per platform; each
 * `capture` returns a fresh session (snapshot + bound action port).
 */
export interface BridgeAdapter {
  readonly bridge: A11ySnapshot['bridge']
  /** Capture one window / page / application by target label. */
  capture(target: string): Promise<BridgeSession>
}

// ---------------------------------------------------------------------------
// The DOM adapter (browser pages — works on every platform)
// ---------------------------------------------------------------------------

/** Adapter over a caller-supplied DOM capture (the CDP/Playwright path). */
export class DomBridgeAdapter implements BridgeAdapter {
  readonly bridge = 'dom' as const

  constructor(private readonly captureDoc: () => Promise<DomCapture>) {}

  async capture(target: string): Promise<BridgeSession> {
    const doc = await this.captureDoc()
    if (doc.target !== target && target !== '' && target !== doc.target) {
      // The label is advisory: the snapshot keeps the capture's own target.
      void target
    }
    const snapshot = buildDomSnapshot(doc)
    return { snapshot, actions: new DomActionPort(snapshot) }
  }
}

/** DOM pages act through the browser driver, not the OS tree; the port is
 *  supplied by the caller (computeruse owns the CDP connection). */
export class DomActionPort implements BridgeActionPort {
  readonly bridge = 'dom' as const

  constructor(private readonly snapshot: A11ySnapshot) {}

  private refIn(ref: string): void {
    if (!this.snapshot.elements.some((el) => el.ref === ref)) {
      throw new SelfImpulseError('NOT_FOUND', `dom bridge: ref '${ref}' is not in the snapshot`)
    }
  }

  async click(ref: string): Promise<void> {
    this.refIn(ref)
    await this.invoke()
  }

  async focus(ref: string): Promise<void> {
    this.refIn(ref)
    await this.invoke()
  }

  async set_value(ref: string, _text: string): Promise<void> {
    this.refIn(ref)
    await this.invoke()
  }

  async select(ref: string): Promise<void> {
    this.refIn(ref)
    await this.invoke()
  }

  async toggle(ref: string): Promise<void> {
    this.refIn(ref)
    await this.invoke()
  }

  async scroll(ref: string): Promise<void> {
    this.refIn(ref)
    await this.invoke()
  }

  async activate(ref: string): Promise<void> {
    this.refIn(ref)
    await this.invoke()
  }

  /**
   * DOM steps are executed by the browser driver the caller registered;
   * when none is wired, the action is refused loudly (never silently
   * faked).
   */
  private async invoke(): Promise<void> {
    throw new SelfImpulseError(
      'NOT_IMPLEMENTED',
      'dom bridge actions require the browser driver session; use the computeruse manager for pages'
    )
  }
}

// ---------------------------------------------------------------------------
// The manager
// ---------------------------------------------------------------------------

/** Cache entry for one bridge session. */
interface CacheEntry {
  session: BridgeSession
  at: number
}

export interface A11yManagerOptions {
  /** Adapter registry; `bridge` field is the key. */
  adapters: readonly BridgeAdapter[]
  /** Snapshot cache TTL in ms (default 2_000 — trees go stale fast). */
  cacheTtlMs?: number
  /** The batch policy port (kernel gate); defaults to allow-all local mode. */
  policy?: BatchPolicyPort
  /** Directory for the batch ledger. */
  storeDir?: string
}

/** Result of a batch execution that paused midway. */
export interface PausedBatch {
  batch: A11yBatch
  cursor: BatchCursor
  /** Step index it paused before. */
  pausedAt: number
}

/** The manager's per-batch execution outcome. */
export type BatchOutcome =
  | { kind: 'completed'; batch: A11yBatch }
  | { kind: 'paused'; paused: PausedBatch }
  | { kind: 'blocked'; batch: A11yBatch; inspection: BatchInspection }

/**
 * Selects bridges, captures snapshots, executes steps and batches.
 */
export class A11yManager {
  private readonly adapters = new Map<A11ySnapshot['bridge'], BridgeAdapter>()
  private readonly cache = new Map<string, CacheEntry>()
  private readonly cacheTtlMs: number
  private readonly policy: BatchPolicyPort
  private ledger: BatchLedger | null = null
  private readonly storeDir: string | null
  /** First step not yet executed, per batch lineage; survives mid-batch resumes. */
  private readonly progress = new Map<string, number>()

  constructor(options: A11yManagerOptions) {
    if (options.adapters.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'a11y manager needs at least one bridge adapter')
    }
    for (const adapter of options.adapters) this.adapters.set(adapter.bridge, adapter)
    this.cacheTtlMs = options.cacheTtlMs ?? 2_000
    this.policy = options.policy ?? new AllowAllPolicy()
    this.storeDir = options.storeDir ?? null
  }

  /** Which bridges are registered. */
  bridges(): A11ySnapshot['bridge'][] {
    return [...this.adapters.keys()]
  }

  /** The default bridge for this platform (dom when no native adapter). */
  static defaultBridge(platform: NodeJS.Platform = process.platform): A11ySnapshot['bridge'] {
    switch (platform) {
      case 'linux':
        return 'atspi'
      case 'win32':
        return 'uia'
      case 'darwin':
        return 'axapi'
      default:
        return 'dom'
    }
  }

  private ledgerRef(): BatchLedger {
    if (this.ledger === null) {
      if (this.storeDir === null) {
        throw new SelfImpulseError('INVALID_INPUT', 'a11y manager needs storeDir to persist batches')
      }
      this.ledger = new BatchLedger(this.storeDir)
    }
    return this.ledger
  }

  private progressOf(batchId: string): number {
    return this.progress.get(batchId) ?? 0
  }

  /**
   * Record progress for the lineage and for the batch record the caller just
   * received, so the next resume works from either id.
   */
  private recordProgressFor(lineageId: string, batchId: string, nextIndex: number): void {
    this.recordProgress(lineageId, nextIndex)
    if (batchId !== lineageId) {
      this.recordProgress(batchId, nextIndex)
    }
  }

  /** Remember the first unexecuted step for a lineage; bounded FIFO. */
  private recordProgress(batchId: string, nextIndex: number): void {
    this.progress.delete(batchId)
    this.progress.set(batchId, nextIndex)
    if (this.progress.size > 200) {
      const oldest = this.progress.keys().next().value
      if (oldest !== undefined) this.progress.delete(oldest)
    }
  }

  /** Capture a snapshot (cached within the TTL), via the chosen bridge. */
  async snapshot(
    target: string,
    bridge: A11ySnapshot['bridge'] = A11yManager.defaultBridge()
  ): Promise<A11ySnapshot> {
    const adapter = this.adapters.get(bridge)
    if (adapter === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `a11y bridge '${bridge}' is not registered`)
    }
    const cacheKey = `${bridge}\x00${target}`
    const hit = this.cache.get(cacheKey)
    const now = Date.now()
    if (hit !== undefined && now - hit.at <= this.cacheTtlMs) {
      return hit.session.snapshot
    }
    const session = await adapter.capture(target)
    this.cache.set(cacheKey, { session, at: now })
    return session.snapshot
  }

  /** Resolve one intent into a step against a fresh snapshot. */
  async planStep(
    target: string,
    intent: PlannerIntent,
    bridge?: A11ySnapshot['bridge']
  ): Promise<A11yStep> {
    const snapshot = await this.snapshot(target, bridge)
    const { step } = resolveStep(intent, snapshot.elements)
    return step
  }

  /** Execute one step immediately on its bridge. */
  async executeStep(step: A11yStep, bridge?: A11ySnapshot['bridge']): Promise<void> {
    const session = await this.sessionFor(step, bridge)
    await this.runOn(session.actions, step)
  }

  /**
   * Inspect and execute a whole batch with mid-batch pausing: the batch is
   * inspected upfront, recorded, then steps run one by one; when a pause
   * point is reached the manager stops *before* the step and returns the
   * cursor so the caller can resume after approval.
   */
  async executeBatch(
    steps: readonly A11yStep[],
    runId: string | null,
    bridge?: A11ySnapshot['bridge'],
    resume?: BatchCursor
  ): Promise<BatchOutcome> {
    const session = await this.sessionFor(steps[0] ?? null, bridge)
    const inspection = await inspectBatch(steps, this.policy)
    const batch = await this.ledgerRef().record(steps, inspection, runId)
    if (inspection.verdict === 'block') {
      return { kind: 'blocked', batch, inspection }
    }

    let cursor: BatchCursor =
      resume ??
      cursorAfterPause(batch, 0, inspection.pauseBefore.includes(0) ? [] : inspection.pauseBefore.filter((p) => p === 0).length > 0 ? [0] : [])
    // Fresh batches start at 0 with nothing cleared; a verdict of allow has
    // no pause points at all.
    if (resume === undefined) {
      cursor = { batchId: batch.id, nextIndex: 0, clearedPauses: [], done: false }
      if (inspection.pauseBefore.includes(0)) {
        return {
          kind: 'paused',
          paused: { batch, cursor: cursorAfterPause(batch, 0), pausedAt: 0 }
        }
      }
    }

    // A resumed batch never goes backwards: the lineage's recorded progress
    // wins over an approval list that might name an already executed step.
    const lineageId = resume?.batchId ?? batch.id
    const recorded = this.progressOf(lineageId)
    if (recorded > cursor.nextIndex) {
      cursor = { ...cursor, nextIndex: recorded }
    }

    let index = cursor.nextIndex
    while (index < steps.length) {
      if (mayExecuteAt(batch, cursor, index)) {
        const step = steps[index]
        await this.runOn(session.actions, step)
        cursor = advanceCursor(batch, cursor)
        this.recordProgressFor(lineageId, batch.id, cursor.nextIndex)
        index = cursor.nextIndex
      } else {
        this.recordProgressFor(lineageId, batch.id, index)
        return { kind: 'paused', paused: { batch, cursor: cursorAfterPause(batch, index), pausedAt: index } }
      }
    }
    this.recordProgressFor(lineageId, batch.id, steps.length)
    return { kind: 'completed', batch }
  }

  /**
   * Resume a paused batch after approvals cleared the pause points.
   *
   * The resume point is the batch's recorded progress, never index 0: a step
   * that already executed is never executed again. With no cleared pause
   * points there is nothing to resume, so the batch stays paused where it is.
   */
  async resumeBatch(
    batch: A11yBatch,
    clearedPauses: readonly number[],
    bridge?: A11ySnapshot['bridge']
  ): Promise<BatchOutcome> {
    const progress = this.progressOf(batch.id)
    if (clearedPauses.length === 0) {
      if (progress >= batch.steps.length) {
        return { kind: 'completed', batch }
      }
      const pausedAt = Math.min(Math.max(progress, batch.inspection.pauseBefore[0] ?? progress), batch.steps.length - 1)
      return { kind: 'paused', paused: { batch, cursor: cursorAfterPause(batch, pausedAt), pausedAt } }
    }
    const cleared = [...clearedPauses].sort((a, b) => a - b)
    const nextIndex = Math.max(progress, cleared[0] ?? progress)
    const cursor: BatchCursor = {
      batchId: batch.id,
      nextIndex,
      clearedPauses: cleared.filter((p) => p >= nextIndex),
      done: false
    }
    return this.executeBatch(batch.steps, batch.runId, bridge, cursor)
  }

  /** Recent batch records from the ledger. */
  async batches(limit = 50): Promise<A11yBatch[]> {
    return this.ledgerRef().list(limit)
  }

  private async sessionFor(step: A11yStep | null, bridge?: A11ySnapshot['bridge']): Promise<BridgeSession> {
    const want = bridge ?? A11yManager.defaultBridge()
    const adapter = this.adapters.get(want)
    if (adapter === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `a11y bridge '${want}' is not registered`)
    }
    const cacheKey = `${want}\x00${step?.elementRef ?? 'latest'}`
    void cacheKey
    const entry = [...this.cache.values()].find((e) => e.session.snapshot.bridge === want)
    if (entry !== undefined && Date.now() - entry.at <= this.cacheTtlMs) {
      return entry.session
    }
    const session = await adapter.capture(entry?.session.snapshot.target ?? 'default')
    this.cache.set(`${want}\x00${session.snapshot.target}`, { session, at: Date.now() })
    return session
  }

  private async runOn(port: BridgeActionPort, step: A11yStep): Promise<void> {
    switch (step.action) {
      case 'click':
        await port.click(step.elementRef)
        return
      case 'focus':
        await port.focus(step.elementRef)
        return
      case 'set_value':
        await port.set_value(step.elementRef, step.text ?? '')
        return
      case 'select':
        await port.select(step.elementRef)
        return
      case 'toggle':
        await port.toggle(step.elementRef)
        return
      case 'scroll':
        await port.scroll(step.elementRef)
        return
      case 'activate':
        await port.activate(step.elementRef)
        return
      default: {
        const exhaustive: never = step.action
        throw new SelfImpulseError('INVALID_INPUT', `a11y manager: unknown action ${String(exhaustive)}`)
      }
    }
  }
}

/** Timestamp helper for tests and cache assertions. */
export function isFresh(at: number, now: number, ttlMs: number): boolean {
  void nowIso
  return now - at <= ttlMs
}
