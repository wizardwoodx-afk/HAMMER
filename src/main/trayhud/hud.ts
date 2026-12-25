/**
 * SelfImpulse — the tray HUD engine.
 *
 * The always-on control surface: a live snapshot of what the engine is
 * doing (active runs, tools in flight, tripped breakers, approvals
 * waiting) plus the four control verbs — pause, steer, interrupt and the
 * emergency kill switch. The Electron tray window renders the snapshot
 * this engine produces and dispatches the controls through it.
 */
import { SelfImpulseError, isId } from '../sovereign-support/contracts'
import type { HudRunState, HudState } from '@shared/sovereign'
import { EventEmitter } from 'node:events'

// ---------------------------------------------------------------------------
// Run tracking
// ---------------------------------------------------------------------------

/** A run the HUD is currently watching. */
export interface TrackedRun extends HudRunState {
  /** Whether the run is paused by the human. */
  paused: boolean
}

// ---------------------------------------------------------------------------
// The control plane seam
// ---------------------------------------------------------------------------

/** What a HUD control does to the engine (wired by the app). */
export interface HudControlPort {
  /** Pause one run (holds new steps; in-flight tool calls finish). */
  pause(runId: string): Promise<void>
  /** Resume a paused run. */
  resume(runId: string): Promise<void>
  /** Steer: inject a mid-run instruction. */
  steer(runId: string, instruction: string): Promise<void>
  /** Interrupt: stop the current step, keep the run parked for resume. */
  interrupt(runId: string): Promise<void>
  /** Emergency kill: stop everything now; runs park at their next checkpoint. */
  killSwitch(): Promise<void>
}

/** The HUD control verbs. */
export type HudControl = 'pause' | 'resume' | 'steer' | 'interrupt' | 'kill'

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

/**
 * The HUD engine. Runs register themselves with progress updates, the
 * engine keeps the live snapshot, computes the derived fields (online,
 * open breakers, pending approvals), and enforces the control verbs
 * through the injected port. Every state change is emitted as an event
 * so the tray window stays live without polling.
 */
export class HudEngine extends EventEmitter {
  private readonly runs = new Map<string, TrackedRun>()
  private readonly openBreakers = new Set<string>()
  private pendingApprovals = 0
  private readonly control: HudControlPort
  private engineOnline = false
  private lastSnapshotAt: string | null = null

  constructor(control: HudControlPort) {
    super()
    this.control = control
  }

  /** The engine came online (app boot finished). */
  markEngineOnline(online: boolean): void {
    this.engineOnline = online
    this.emitChange('engine')
  }

  /** A run starts being tracked. */
  trackRun(run: {
    runId: string
    coworkerId: string
    label: string
    progress: number | null
    status: HudRunState['status']
  }): void {
    if (!isId(run.runId, 'srun') || !isId(run.coworkerId, 'cwk')) {
      throw new SelfImpulseError('INVALID_INPUT', 'HUD tracking needs srun_ and cwk_ identifiers')
    }
    if (typeof run.label !== 'string' || run.label.length === 0 || run.label.length > 200) {
      throw new SelfImpulseError('INVALID_INPUT', 'HUD run label must be 1..200 characters')
    }
    this.runs.set(run.runId, {
      runId: run.runId,
      coworkerId: run.coworkerId,
      label: run.label,
      progress: run.progress,
      activeTools: [],
      status: run.status,
      paused: false
    })
    this.emitChange('run-added')
  }

  /** Update a run's progress/status. */
  updateRun(runId: string, patch: Partial<Pick<HudRunState, 'progress' | 'status' | 'label'>>): void {
    const run = this.requireRun(runId)
    if (
      patch.progress !== undefined &&
      patch.progress !== null &&
      (patch.progress < 0 || patch.progress > 1)
    ) {
      throw new SelfImpulseError('INVALID_INPUT', 'HUD progress must be within 0..1')
    }
    Object.assign(run, patch)
    this.emitChange('run-updated')
  }

  /** Report a tool call in flight for a run. */
  toolStarted(runId: string, tool: string, startedAt: string): void {
    const run = this.requireRun(runId)
    if (typeof tool !== 'string' || tool.length === 0 || tool.length > 128) {
      throw new SelfImpulseError('INVALID_INPUT', 'HUD tool name must be 1..128 characters')
    }
    run.activeTools = [...run.activeTools.filter((t) => t.tool !== tool), { tool, startedAt }]
    this.emitChange('tool-started')
  }

  /** A tool call finished. */
  toolFinished(runId: string, tool: string): void {
    const run = this.requireRun(runId)
    run.activeTools = run.activeTools.filter((t) => t.tool !== tool)
    this.emitChange('tool-finished')
  }

  /** A run left the board (done/failed and reaped). */
  untrackRun(runId: string): void {
    this.requireRun(runId)
    this.runs.delete(runId)
    this.emitChange('run-removed')
  }

  /** A breaker tripped (or cleared) — its scope label is the key. */
  breakerState(scopeLabel: string, open: boolean): void {
    if (typeof scopeLabel !== 'string' || scopeLabel.length === 0 || scopeLabel.length > 160) {
      throw new SelfImpulseError('INVALID_INPUT', 'HUD breaker label must be 1..160 characters')
    }
    if (open) this.openBreakers.add(scopeLabel)
    else this.openBreakers.delete(scopeLabel)
    this.emitChange('breaker')
  }

  /** Approvals waiting on the human. */
  approvalsPending(count: number): void {
    if (!Number.isInteger(count) || count < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'HUD approval count must be a non-negative integer')
    }
    this.pendingApprovals = count
    this.emitChange('approvals')
  }

  /** The current snapshot (the tray window's render input). */
  snapshot(): HudState {
    const runs: HudRunState[] = []
    for (const run of this.runs.values()) {
      runs.push({
        runId: run.runId,
        coworkerId: run.coworkerId,
        label: run.label,
        progress: run.progress,
        activeTools: run.activeTools.map((t) => ({ tool: t.tool, startedAt: t.startedAt })),
        status: run.paused ? 'suspended' : run.status
      })
    }
    this.lastSnapshotAt = new Date().toISOString()
    return {
      at: this.lastSnapshotAt,
      engineOnline: this.engineOnline,
      runs,
      openBreakers: [...this.openBreakers],
      pendingApprovals: this.pendingApprovals
    }
  }

  /** Dispatch a control verb through the port (the tray buttons). */
  async dispatch(control: HudControl, arg?: string): Promise<void> {
    switch (control) {
      case 'pause': {
        const runId = this.requireArg(arg, 'pause needs a runId')
        await this.control.pause(runId)
        const run = this.requireRun(runId)
        run.paused = true
        this.emitChange('paused')
        return
      }
      case 'resume': {
        const runId = this.requireArg(arg, 'resume needs a runId')
        await this.control.resume(runId)
        const run = this.requireRun(runId)
        run.paused = false
        this.emitChange('resumed')
        return
      }
      case 'steer': {
        // arg format: "<runId> <instruction>"
        const parts = String(arg ?? '').split(' ')
        const runId = parts.shift() ?? ''
        const instruction = parts.join(' ').trim()
        if (instruction.length === 0) {
          throw new SelfImpulseError('INVALID_INPUT', 'steer needs "<runId> <instruction>"')
        }
        this.requireRun(runId)
        await this.control.steer(runId, instruction)
        this.emitChange('steered')
        return
      }
      case 'interrupt': {
        const runId = this.requireArg(arg, 'interrupt needs a runId')
        await this.control.interrupt(runId)
        this.updateRun(runId, { status: 'suspended' })
        this.emitChange('interrupted')
        return
      }
      case 'kill': {
        await this.control.killSwitch()
        for (const run of this.runs.values()) {
          run.paused = true
          run.activeTools = []
          run.status = 'suspended'
        }
        this.emitChange('killed')
        return
      }
      default: {
        const exhaustive: never = control
        throw new SelfImpulseError('INVALID_INPUT', `HUD control ${String(exhaustive)} does not exist`)
      }
    }
  }

  private requireRun(runId: string): TrackedRun {
    const run = this.runs.get(runId)
    if (run === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `HUD is not tracking run ${runId}`)
    }
    return run
  }

  private requireArg(arg: string | undefined, message: string): string {
    if (typeof arg !== 'string' || arg.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', message)
    }
    return arg
  }

  private emitChange(kind: string): void {
    this.emit('hud-change', { kind, snapshot: this.snapshot() })
  }
}

/** Summarize a snapshot for the tray tooltip (one line). */
export function hudTooltip(state: HudState): string {
  const active = state.runs.filter((r) => r.status === 'running').length
  const suspended = state.runs.filter((r) => r.status === 'suspended' || r.status === 'blocked').length
  const tools = state.runs.reduce((sum, r) => sum + r.activeTools.length, 0)
  if (!state.engineOnline) return 'SelfImpulse — offline'
  const parts = [`${active} active`, `${suspended} parked`]
  if (tools > 0) parts.push(`${tools} tools in flight`)
  if (state.pendingApprovals > 0) parts.push(`${state.pendingApprovals} approvals`)
  if (state.openBreakers.length > 0) parts.push(`${state.openBreakers.length} breakers open`)
  return `SelfImpulse — ${parts.join(' · ')}`
}
