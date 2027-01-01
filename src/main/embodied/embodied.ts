/**
 * embodied.ts - the composed public agent of the embodied module.
 *
 * COMPOSITION (planner/decider split):
 *   EmbodiedAgent
 *     +- ActionSafetyGate   (gate.ts)     - constructed with the injected
 *     |                                    DeciderPort; the kill switch
 *     |                                    lives here (emergencyStop/clear)
 *     +- InstantCommands    (instant.ts)  - zero-latency voice table
 *     +- AgentLoop          (loop.ts)     - turns, StreamGuard, settle/verify,
 *     |                                    busy queue + barge-in, audit trail
 *     +- ModelProviderPort / ActionSinkPort / ScreenStatePort - INJECTED
 *
 * The port surface:
 *   submitUtterance({text, spoken, now}) -> turn id (or a typed error)
 *   setMode(mode)                       -> dry-run | background | drive | guide
 *   emergencyStop(now)                  -> kill switch, synchronous on the gate
 *
 * ONE ACTIVE TURN AT A TIME: the loop enforces it; busyPolicy 'reject' ->
 * EMBODIED_TURN_BUSY, 'queue' -> bounded FIFO (EMBODIED_TURN_QUEUE_FULL).
 * Spoken utterances barge in and abort the active turn when bargeIn is on.
 *
 * THREAT MODEL (why this file is strict):
 *  - Every boundary crossing is validated; every error is serialized with
 *    redaction - secrets never leak through error messages.
 *  - emergencyStop is synchronous on the gate: even a mid-turn stream stops
 *    being able to act the moment the switch flips (assessments freeze).
 *  - Session state and the audit trail persist through the injected FsPort
 *    (session.json + turns.ndjson under sessionDir).
 *
 * Imports only module-local files - zero external dependencies.
 */

import {
  systemEmbodiedClock,
  serializeEmbodiedError,
  type ActionSinkPort,
  type AppKind,
  type BusyPolicy,
  type DeciderPort,
  type EmbodiedClock,
  type EmbodiedMode,
  type EmbodiedResult,
  type EpochMs,
  type FsPort,
  type ModelProviderPort,
  type ScreenStatePort,
  type SessionState,
  type TurnRecord,
} from './contracts'
import { ActionSafetyGate } from './gate'
import { InstantCommands, type InstantMatch } from './instant'
import { AgentLoop } from './loop'

export interface EmbodiedAgentDeps {
  readonly fs: FsPort
  readonly sessionDir: string
  readonly provider: ModelProviderPort
  readonly decider: DeciderPort
  readonly sink: ActionSinkPort
  /** Injected screen state source (element tables + takeover passthrough). */
  readonly screen?: ScreenStatePort
  readonly appKind?: () => AppKind
  readonly appName?: () => string
  readonly clock?: EmbodiedClock
  /** Gate override (tests inject deterministic gates); default: built here. */
  readonly gate?: ActionSafetyGate
  /** Instant table override (tests); default: built here. */
  readonly instant?: InstantCommands
  /** First-session busy policy + barge-in + feedback budget. */
  readonly initial?: {
    readonly busyPolicy?: BusyPolicy
    readonly bargeIn?: boolean
    readonly feedbackBudgetMax?: number
  }
  /** Decider deadline inside the gate (default 2.5s). */
  readonly deciderTimeoutMs?: number
}

/** The composed voice + screen agent. */
export class EmbodiedAgent {
  private readonly loop: AgentLoop
  private readonly gate: ActionSafetyGate
  private readonly instant: InstantCommands
  private readonly clock: EmbodiedClock

  constructor(deps: EmbodiedAgentDeps) {
    this.clock = deps.clock ?? systemEmbodiedClock()
    this.gate =
      deps.gate ??
      new ActionSafetyGate({
        decider: deps.decider,
        clock: this.clock,
        deciderTimeoutMs: deps.deciderTimeoutMs,
      })
    this.instant = deps.instant ?? new InstantCommands()
    this.loop = new AgentLoop({
      fs: deps.fs,
      sessionDir: deps.sessionDir,
      provider: deps.provider,
      decider: deps.decider,
      sink: deps.sink,
      gate: this.gate,
      instant: this.instant,
      screen: deps.screen,
      appKind: deps.appKind,
      appName: deps.appName,
      clock: this.clock,
      initial: deps.initial,
    })
  }

  // -- the command port -----------------------------------------------------

  async submitUtterance(input: {
    text: string
    spoken: boolean
    now: EpochMs
  }): Promise<EmbodiedResult<{ turnId: string }>> {
    return this.loop.submitUtterance(input)
  }

  async setMode(mode: EmbodiedMode): Promise<EmbodiedResult<EmbodiedMode>> {
    try {
      const applied = await this.loop.setMode(mode, this.clock.now())
      return { ok: true, value: applied }
    } catch (e) {
      return serializeEmbodiedError(e, this.clock.now())
    }
  }

  async emergencyStop(now: EpochMs): Promise<EmbodiedResult<{ stopped: boolean }>> {
    try {
      await this.loop.emergencyStop(now)
      return { ok: true, value: { stopped: true } }
    } catch (e) {
      return serializeEmbodiedError(e, now)
    }
  }

  // -- module surface (renderer / tests / composition root) -----------------

  /** Clear the kill switch (explicit user action). */
  async clearEmergencyStop(now: EpochMs): Promise<EmbodiedResult<{ stopped: boolean }>> {
    try {
      await this.loop.clearEmergencyStop(now)
      return { ok: true, value: { stopped: false } }
    } catch (e) {
      return serializeEmbodiedError(e, now)
    }
  }

  /** Full audit trail (oldest first) - every gate verdict + actuator result. */
  async auditTrail(): Promise<readonly TurnRecord[]> {
    return this.loop.loadTurns()
  }

  /** Current session snapshot (mode, stopped, queue policy, notes). */
  sessionSnapshot(): SessionState {
    return this.loop.sessionState()
  }

  /** True when the persisted session was corrupt and crash-healed on load. */
  sessionWasCorruptOnLoad(): boolean {
    return this.loop.wasSessionCorruptOnLoad()
  }

  /** Instant-table preview (renderer hint; the loop runs the real path). */
  instantMatch(text: string, appKind: AppKind): InstantMatch | null {
    return this.instant.match(text, {
      appKind,
      lastActingLine: this.loop.sessionState().lastActingLine,
    })
  }

  /** Resolve when no turn is active and the busy queue is drained. */
  async whenIdle(): Promise<void> {
    await this.loop.whenIdle()
  }
}
