/**
 * loop.ts - the embodied turn engine.
 *
 * PURPOSE: one utterance (typed or spoken) -> one TURN. A turn is:
 *
 *   1. STOP-WORD CHECK   "stop"/"alto"/"توقف"/"停止" bypasses the model
 *                        entirely -> emergencyStop() + a 'stopped' turn
 *                        record. Later submissions are refused with
 *                        EMBODIED_STOPPED until the switch is cleared.
 *   2. INSTANT CHECK     the zero-model-latency table - any produced line
 *                        still passes gate.assess.
 *   3. MODEL TURN        planner stream -> StreamGuard (at-most-once lines)
 *                        -> strict parse -> gate.assess (assessments run
 *                        CONCURRENTLY with streaming) -> ordered dispatch
 *                        via the action sink (ask/deny never dispatch).
 *   4. SETTLE/VERIFY     on stream end: decider step_done (score below
 *                        threshold -> a budgeted feedback turn "not done,
 *                        continue"; very low score -> decider needs_replan
 *                        -> "replan" turn). All lines are audited.
 *
 * FENCING (injection doctrine): the system prompt commands the strict DSL
 * and NOTHING else; the screen element table and memory/feedback notes are
 * fenced as <<<UNTRUSTED ...>>> blocks - model replies are data-in,
 * command-lines-out.
 *
 * GUARDS:
 *   - one active turn; busyPolicy 'reject' -> EMBODIED_TURN_BUSY, 'queue' ->
 *     bounded FIFO queue (EMBODIED_TURN_QUEUE_FULL when full);
 *   - spoken utterances may BARGE IN: abort the active turn + preempt queue;
 *   - REPEAT GUARD (model turns): two identical consecutive turns block the
 *     third's identical first acting line - the whole turn refuses with
 *     EMBODIED_REPEAT_GUARD and remaining lines are skipped;
 *   - STALE TARGET: sink observed=false -> EMBODIED_STALE_TARGET feedback
 *     note fenced into the next model prompt;
 *   - AUDIT: every turn is persisted (FsPort) with every gate verdict, every
 *     sink result, the StreamGuard report, and the settle/verify decision;
 *     typing bound for secure fields is masked before persist.
 *
 * THREAT MODEL (why this file is strict): model output is untrusted
 * (grammar + gate + StreamGuard), screen state is untrusted (fencing), the
 * decider is untrusted-ish (deadlines, fail-closed), the sink can lie
 * (observed flags become feedback), and the model can loop (repeat guard +
 * budgets). Time is injected; ids are CSPRNG; the queue is bounded.
 *
 * Imports only module-local files - zero external dependencies beyond
 * node:path for the session store paths.
 */

import { join } from 'node:path'
import {
  DECIDER_TIMEOUT_MS,
  EmbodiedModeSchema,
  EmbodiedUtteranceSchema,
  MAX_BATCH_LINES,
  MAX_FENCED_ELEMENTS,
  MAX_FEEDBACK_NOTES,
  MAX_TURN_LINES,
  REPLAN_THRESHOLD,
  STEP_DONE_THRESHOLD,
  SessionStateSchema,
  TurnRecordSchema,
  blankSessionState,
  embodiedError,
  embodiedIssues,
  isActingCommand,
  newEmbodiedId,
  redactEmbodied,
  serializeEmbodiedError,
  type ActionSinkPort,
  type AppKind,
  type BusyPolicy,
  type DeciderPort,
  type EmbodiedClock,
  type EmbodiedErrorCode,
  type EmbodiedMode,
  type EmbodiedResult,
  type EpochMs,
  type FsPort,
  type GateAssessmentAudit,
  type LineAudit,
  type LineOutcome,
  type ModelProviderPort,
  type ModelRequest,
  type ParsedCommandLine,
  type ScreenStatePort,
  type SessionState,
  type TurnOrigin,
  type TurnRecord,
  type TurnVerification,
} from './contracts'
import { parseCommandLine } from './grammar'
import { StreamGuard, type StreamGuardLine } from './streamGuard'
import type { ActionSafetyGate, GateContext, GateDecision } from './gate'
import { InstantCommands, isStopWord } from './instant'
import { buildSystemPrompt, buildUserMessage, maskTypeLine, type PromptElement } from './prompt'

export interface AgentLoopDeps {
  readonly fs: FsPort
  readonly sessionDir: string
  readonly provider: ModelProviderPort
  readonly decider: DeciderPort
  readonly sink: ActionSinkPort
  readonly gate: ActionSafetyGate
  readonly instant: InstantCommands
  /** Injected screen state (element tables for gate context + fencing). */
  readonly screen?: ScreenStatePort
  /** Current app kind + name resolvers (gate context + instant gating). */
  readonly appKind?: () => AppKind
  readonly appName?: () => string
  readonly clock?: EmbodiedClock
  /** Verification decider deadline (default 2.5s). */
  readonly verifyTimeoutMs?: number
  /** Applied when the session is first created (persisted thereafter). */
  readonly initial?: {
    readonly busyPolicy?: BusyPolicy
    readonly bargeIn?: boolean
    readonly feedbackBudgetMax?: number
  }
}

interface QueuedItem {
  readonly text: string
  readonly spoken: boolean
  readonly now: EpochMs
  readonly turnId: string
  /** Instant-command lines (zero-model-latency turn) when matched. */
  readonly instantLines?: readonly ParsedCommandLine[]
}

interface ActiveTurn {
  readonly turnId: string
  readonly abort: AbortController
  readonly done: Promise<void>
}

/** One streamed/preparsed line moving through the parse -> assess -> dispatch pipe. */
interface LineTask {
  readonly raw: string
  parsed: ParsedCommandLine | null
  parseError: string | null
  gateCtx: GateContext | null
  assess: Promise<GateDecision> | null
}

/** A turn being assembled (audit fields accumulate here). */
interface TurnBuild {
  readonly turn: TurnRecord
  lines: LineAudit[]
  dispatchedActing: string[]
  stopDispatching: boolean
  repeatGuarded: boolean
  endedWithDone: boolean
  anyObserved: boolean
  /** Repeat guard applies to model-origin turns only. */
  readonly applyRepeatGuard: boolean
  elements: ReadonlyMap<number, PromptElement>
}

const SESSION_FILE = 'session.json'
const TURNS_FILE = 'turns.ndjson'

// ---------------------------------------------------------------------------
// AgentLoop
// ---------------------------------------------------------------------------

export class AgentLoop {
  private readonly deps: AgentLoopDeps
  private readonly clock: EmbodiedClock
  private readonly verifyTimeoutMs: number
  private session: SessionState
  private sessionLoaded = false
  private sessionCorruptLoad = false
  private active: ActiveTurn | null = null
  private readonly queue: QueuedItem[] = []
  private readonly idleWaiters: Array<() => void> = []

  constructor(deps: AgentLoopDeps) {
    this.deps = deps
    this.clock = deps.clock ?? { now: () => 0 }
    this.verifyTimeoutMs = deps.verifyTimeoutMs ?? DECIDER_TIMEOUT_MS
    this.session = blankSessionState(this.clock.now())
  }

  // -- public surface -------------------------------------------------------

  /** Submit one utterance -> one turn (or a queued turn id). */
  async submitUtterance(input: {
    text: string
    spoken: boolean
    now: EpochMs
  }): Promise<EmbodiedResult<{ turnId: string }>> {
    const parsedInput = EmbodiedUtteranceSchema.safeParse(input)
    if (!parsedInput.success) {
      return serializeEmbodiedError(
        embodiedError('EMBODIED_INVALID_INPUT', 'utterance failed validation', {
          issues: embodiedIssues(parsedInput.error),
        }),
        input.now,
      )
    }
    const { text, spoken, now } = parsedInput.data
    await this.ensureSessionLoaded()
    const turnId = newEmbodiedId()

    // 1 - stop words bypass the model and hit the kill switch.
    if (isStopWord(text)) {
      await this.handleStopWord(turnId, text, spoken, now)
      return { ok: true, value: { turnId } }
    }

    // 2 - kill switch active: refuse everything until cleared.
    if (this.session.stopped) {
      await this.recordRefusedTurn(turnId, text, spoken, 'EMBODIED_STOPPED', now)
      return serializeEmbodiedError(
        embodiedError(
          'EMBODIED_STOPPED',
          'emergency stop is active: acting is frozen until cleared',
          { turnId },
        ),
        now,
      )
    }

    // 3 - instant commands (zero-model latency, still gated). Queued like
    // any other turn while one is active (one-active-turn policy).
    const instantMatch = this.deps.instant.match(text, {
      appKind: this.currentAppKind(),
      lastActingLine: this.session.lastActingLine,
    })
    const instantLines =
      instantMatch !== null && instantMatch.kind === 'lines' ? instantMatch.lines : undefined

    // 4 - busy policy / barge-in.
    if (this.active !== null) {
      if (spoken && this.session.bargeIn) {
        // Queue the barging utterance FIRST so the finishing turn's cleanup
        // picks it up before anything that was already waiting.
        this.queue.unshift({ text, spoken, now, turnId, instantLines })
        this.active.abort.abort()
        await this.active.done
        return { ok: true, value: { turnId } }
      }
      if (this.session.busyPolicy === 'reject') {
        await this.recordRefusedTurn(turnId, text, spoken, 'EMBODIED_TURN_BUSY', now)
        return serializeEmbodiedError(
          embodiedError('EMBODIED_TURN_BUSY', 'another turn is active and busyPolicy is reject', {
            turnId,
          }),
          now,
        )
      }
      if (this.queue.length >= this.session.maxQueue) {
        await this.recordRefusedTurn(turnId, text, spoken, 'EMBODIED_TURN_QUEUE_FULL', now)
        return serializeEmbodiedError(
          embodiedError('EMBODIED_TURN_QUEUE_FULL', 'busy queue is full', {
            turnId,
            queue: this.queue.length,
          }),
          now,
        )
      }
      this.queue.push({ text, spoken, now, turnId, instantLines })
      return { ok: true, value: { turnId } }
    }
    return this.runTurnChain({ text, spoken, now, turnId, instantLines })
  }

  async setMode(mode: EmbodiedMode, now: EpochMs): Promise<EmbodiedMode> {
    await this.ensureSessionLoaded()
    const check = EmbodiedModeSchema.safeParse(mode)
    if (!check.success) throw embodiedError('EMBODIED_INVALID_INPUT', 'unknown mode')
    this.session = { ...this.session, mode: check.data, updatedAt: now }
    await this.persistSession()
    return check.data
  }

  async emergencyStop(now: EpochMs): Promise<void> {
    await this.ensureSessionLoaded()
    this.deps.gate.emergencyStop(now)
    this.session = { ...this.session, stopped: true, stoppedAt: now, updatedAt: now }
    if (this.active !== null) this.active.abort.abort()
    await this.persistSession()
  }

  async clearEmergencyStop(now: EpochMs): Promise<void> {
    await this.ensureSessionLoaded()
    this.deps.gate.clearEmergencyStop()
    this.session = { ...this.session, stopped: false, stoppedAt: null, updatedAt: now }
    await this.persistSession()
  }

  sessionState(): SessionState {
    return this.session
  }

  wasSessionCorruptOnLoad(): boolean {
    return this.sessionCorruptLoad
  }

  /** Resolve when no turn is active and the queue is drained (tests/UI). */
  async whenIdle(): Promise<void> {
    if (this.active === null && this.queue.length === 0) return
    await new Promise<void>((resolve) => this.idleWaiters.push(resolve))
  }

  /** Load every persisted turn record (audit trail), oldest first. */
  async loadTurns(): Promise<readonly TurnRecord[]> {
    const path = this.turnsPath()
    if (!(await this.deps.fs.exists(path))) return []
    const raw = await this.deps.fs.readFileUtf8(path)
    const out: TurnRecord[] = []
    for (const line of raw.split('\n')) {
      if (line.trim().length === 0) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        continue // torn tail line of a crashed append - audit is append-only
      }
      const rec = TurnRecordSchema.safeParse(parsed)
      if (rec.success) out.push(rec.data)
    }
    return out
  }

  // -- session persistence --------------------------------------------------

  private async ensureSessionLoaded(): Promise<void> {
    if (this.sessionLoaded) return
    this.sessionLoaded = true
    try {
      const raw = await this.deps.fs.readFileUtf8(this.sessionPath())
      const parsed: unknown = JSON.parse(raw)
      const checked = SessionStateSchema.safeParse(parsed)
      if (checked.success) {
        this.session = checked.data
      } else {
        // Corrupt state: quarantine signal + fresh session (crash-heal).
        this.sessionCorruptLoad = true
        this.session = this.applyInitial(blankSessionState(this.clock.now()))
      }
    } catch {
      this.session = this.applyInitial(blankSessionState(this.clock.now())) // absent -> fresh
    }
    await this.persistSession()
  }

  private applyInitial(state: SessionState): SessionState {
    const initial = this.deps.initial
    if (initial === undefined) return state
    return {
      ...state,
      busyPolicy: initial.busyPolicy ?? state.busyPolicy,
      bargeIn: initial.bargeIn ?? state.bargeIn,
      feedbackBudgetMax: initial.feedbackBudgetMax ?? state.feedbackBudgetMax,
    }
  }

  private async persistSession(): Promise<void> {
    const path = this.sessionPath()
    const tmp = path + '.tmp'
    await this.deps.fs.mkdir(this.deps.sessionDir)
    await this.deps.fs.writeFileUtf8(tmp, JSON.stringify(this.session) + '\n')
    await this.deps.fs.rename(tmp, path)
  }

  private sessionPath(): string {
    return join(this.deps.sessionDir, SESSION_FILE)
  }

  private turnsPath(): string {
    return join(this.deps.sessionDir, TURNS_FILE)
  }

  // -- stop / refused -------------------------------------------------------

  private async handleStopWord(
    turnId: string,
    text: string,
    spoken: boolean,
    now: EpochMs,
  ): Promise<void> {
    await this.emergencyStop(now)
    const turn = this.blankTurn(turnId, turnId, text, spoken, { kind: 'stop', origin: 'stop_word' })
    turn.startedAt = now
    turn.status = 'stopped'
    await this.commitTurn(turn, { updateRepeatGuard: false, updateLastActing: false })
  }

  private async recordRefusedTurn(
    turnId: string,
    text: string,
    spoken: boolean,
    code: EmbodiedErrorCode,
    now: EpochMs,
  ): Promise<void> {
    const turn = this.blankTurn(turnId, turnId, text, spoken, { kind: 'user', origin: 'refused' })
    turn.startedAt = now
    turn.status = 'refused'
    turn.code = code
    await this.commitTurn(turn, { updateRepeatGuard: false, updateLastActing: false })
  }

  // -- instant turn ---------------------------------------------------------

  private async runInstantTurn(
    turnId: string,
    text: string,
    spoken: boolean,
    lines: readonly ParsedCommandLine[],
    now: EpochMs,
  ): Promise<void> {
    const elements = await this.fetchElements()
    const build = this.blankBuild(turnId, turnId, text, spoken, 'instant', 'instant', now, elements)
    const guard = new StreamGuard() // reject-skipping discipline without a stream
    for (const parsed of lines) {
      if (build.stopDispatching) break
      const task = this.makeParsedTask(build, parsed)
      await this.processLineTask(build, task, guard)
    }
    build.turn.status = build.repeatGuarded ? 'guarded' : 'completed'
    await this.commitTurn(this.sealTurnAudit(build), {
      updateRepeatGuard: false,
      updateLastActing: true,
    })
  }

  // -- the model turn chain -------------------------------------------------

  private async runTurnChain(item: QueuedItem): Promise<EmbodiedResult<{ turnId: string }>> {
    const abort = new AbortController()
    let resolveDone: () => void = () => undefined
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve
    })
    this.active = { turnId: item.turnId, abort, done }
    try {
      if (item.instantLines !== undefined) {
        await this.runInstantTurn(item.turnId, item.text, item.spoken, item.instantLines, item.now)
        return { ok: true, value: { turnId: item.turnId } }
      }
      return await this.runModelTurn(item, item.turnId, this.session.feedbackBudgetMax)
    } finally {
      this.active = null
      resolveDone()
      const next = this.queue.shift()
      if (next !== undefined) {
        void this.runTurnChain(next).catch(() => undefined)
      } else {
        this.notifyIdle()
      }
    }
  }

  private async runModelTurn(
    item: QueuedItem,
    chainId: string,
    budget: number,
  ): Promise<EmbodiedResult<{ turnId: string }>> {
    const { text, spoken, now, turnId } = item
    const elements = await this.fetchElements()
    const kind: 'user' | 'feedback' = text.startsWith('feedback:') ? 'feedback' : 'user'
    const build = this.blankBuild(turnId, chainId, text, spoken, kind, 'model', now, elements)
    const guard = new StreamGuard()
    const signal = this.active?.abort.signal
    const tasks: LineTask[] = []
    let sawDone = false
    let truncated = false
    let streamSettled = false

    const req: ModelRequest = {
      system: buildSystemPrompt(),
      user: buildUserMessage({
        utterance: text,
        appKind: this.currentAppKind(),
        appName: this.deps.appName?.() ?? '',
        elements,
        lastActingLine: this.session.lastActingLine,
        feedbackNotes: this.session.feedbackNotes,
      }),
      signal,
    }

    // Consume the provider stream: complete lines -> concurrent assess tasks.
    // The closure RETURNS the failure message (TS cannot narrow async-closure
    // writes into captured `let`s, so failure travels via the return value).
    const consume = (async (): Promise<string | null> => {
      try {
        for await (const delta of this.deps.provider.stream(req)) {
          if (delta.done) {
            sawDone = true
            truncated = delta.truncated ?? false
          }
          for (const ln of guard.feed(delta)) {
            tasks.push(this.makeStreamedTask(build, ln))
          }
          if (tasks.length >= MAX_TURN_LINES) {
            guard.noteRejected() // hard line cap - the rest of the reply is skipped
          }
        }
        return null
      } catch (e) {
        return e instanceof Error ? e.message : String(e)
      } finally {
        streamSettled = true
      }
    })()

    // Ordered dispatcher: awaits each line's (already running) assessment and
    // dispatches via the sink - concurrent with the stream, ordered by seq.
    const dispatch = (async () => {
      let i = 0
      while (true) {
        if (i < tasks.length) {
          const task = tasks[i]
          if (task !== undefined) await this.processLineTask(build, task, guard)
          i++
          continue
        }
        if (streamSettled) break
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
    })()

    await Promise.all([consume, dispatch])
    const failureMsg = await consume

    // Clean end: flush the final (newline-less) line unless torn.
    const fin = guard.finish({ torn: !sawDone || truncated })
    for (const ln of fin.lines) {
      const task = this.makeStreamedTask(build, ln)
      await this.processLineTask(build, task, guard)
    }
    build.turn.streamReport.replyChars = fin.report.replyChars
    build.turn.streamReport.tornTail = fin.report.tornTail
    build.turn.streamReport.droppedDuplicateChars = fin.report.droppedDuplicateChars
    build.turn.streamReport.skippedAfterReject = fin.report.skippedAfterReject
    build.turn.streamReport.restarts = fin.report.restarts

    // Status + error surface.
    let chainResult: EmbodiedResult<{ turnId: string }> = { ok: true, value: { turnId } }
    if (signal?.aborted === true) {
      build.turn.status = 'aborted'
    } else if (failureMsg !== null) {
      build.turn.status = 'failed'
      build.turn.code = 'EMBODIED_PROVIDER_FAILED'
      chainResult = serializeEmbodiedError(
        embodiedError('EMBODIED_PROVIDER_FAILED', `planner stream failed: ${failureMsg.slice(0, 256)}`, {
          turnId,
        }),
        this.clock.now(),
      )
    } else {
      build.turn.status = build.repeatGuarded ? 'guarded' : 'completed'
    }

    // Settle/verify + budgeted feedback chain (model turns that acted).
    //
    // The parent turn's audit is committed BEFORE any feedback child runs so
    // the append-only trail stays chronological (cause precedes effect).
    let committed = false
    const commitNow = async (): Promise<void> => {
      if (committed) return
      committed = true
      await this.commitTurn(this.sealTurnAudit(build), {
        updateRepeatGuard: true,
        updateLastActing: true,
      })
    }
    if (
      build.turn.status === 'completed' &&
      !build.endedWithDone &&
      build.dispatchedActing.length > 0
    ) {
      const verification = await this.settleAndVerify(build)
      if (verification !== null && verification.outcome !== 'done') {
        if (budget > 0) {
          const note =
            verification.outcome === 'replan'
              ? 'replan: the previous command plan was not working - choose different commands'
              : 'not done, continue: the goal was not verified complete - keep working, avoid repeating identical commands'
          this.pushFeedbackNote(note)
          await commitNow() // parent audit lands before its feedback child
          const feedbackResult = await this.runModelTurn(
            {
              text: `feedback: ${note}`,
              spoken: false,
              now: this.clock.now(),
              turnId: newEmbodiedId(),
            },
            chainId,
            budget - 1,
          )
          if (feedbackResult.ok === false) chainResult = feedbackResult
        } else {
          this.pushFeedbackNote('feedback budget exhausted: goal still not verified done')
        }
      }
    }
    if (build.repeatGuarded) {
      chainResult = serializeEmbodiedError(
        embodiedError(
          'EMBODIED_REPEAT_GUARD',
          'third consecutive identical turn was blocked by the repeat guard',
          { turnId, chainId },
        ),
        this.clock.now(),
      )
    }

    await commitNow()
    return chainResult
  }

  /** Settle/verify: decider step_done (+ needs_replan at very low scores). */
  private async settleAndVerify(build: TurnBuild): Promise<TurnVerification | null> {
    if (!build.anyObserved) {
      const v: TurnVerification = {
        asked: false,
        kind: null,
        score: null,
        outcome: 'failed',
        feedbackQueued: false,
        code: 'EMBODIED_STALE_TARGET',
      }
      build.turn.verification = v
      this.pushFeedbackNote(
        'no observed screen change after last commands: targets may be stale - re-read the screen state',
      )
      return v
    }
    let score: number | null = null
    try {
      const answer = await this.withVerifyTimeout(
        this.deps.decider.ask({
          kind: 'step_done',
          payload: {
            utterance: build.turn.utterance,
            dispatchedLines: build.dispatchedActing.slice(0, MAX_TURN_LINES),
            endedWithDone: build.endedWithDone,
          },
        }),
      )
      if (typeof answer.score === 'number' && Number.isFinite(answer.score)) {
        score = Math.max(0, Math.min(1, answer.score))
      }
    } catch {
      score = null
    }
    if (score === null) {
      // Decider failed or timed out - fail closed: no further acting.
      const v: TurnVerification = {
        asked: true,
        kind: 'step_done',
        score: null,
        outcome: 'failed',
        feedbackQueued: false,
        code: 'EMBODIED_DECIDER_TIMEOUT',
      }
      build.turn.verification = v
      return v
    }
    if (score >= STEP_DONE_THRESHOLD) {
      const v: TurnVerification = {
        asked: true,
        kind: 'step_done',
        score,
        outcome: 'done',
        feedbackQueued: false,
        code: null,
      }
      build.turn.verification = v
      return v
    }
    let outcome: 'continue' | 'replan' = 'continue'
    let askedKind: 'step_done' | 'needs_replan' = 'step_done'
    if (score < REPLAN_THRESHOLD) {
      askedKind = 'needs_replan'
      try {
        const answer = await this.withVerifyTimeout(
          this.deps.decider.ask({
            kind: 'needs_replan',
            payload: { utterance: build.turn.utterance, score },
          }),
        )
        outcome = answer.choice === 'replan' ? 'replan' : 'continue'
      } catch {
        outcome = 'replan' // fail closed: very low confidence -> assume the plan is wrong
      }
    }
    const v: TurnVerification = {
      asked: true,
      kind: askedKind,
      score,
      outcome,
      feedbackQueued: true,
      code: null,
    }
    build.turn.verification = v
    return v
  }

  private withVerifyTimeout<T>(p: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new Error('verify deadline exceeded')
        err.name = 'TimeoutError'
        reject(err)
      }, this.verifyTimeoutMs)
      const unref = (timer as { unref?: () => void }).unref
      if (typeof unref === 'function') unref.call(timer)
      p.then(
        (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        (e) => {
          clearTimeout(timer)
          reject(e instanceof Error ? e : new Error(String(e)))
        },
      )
    })
  }

  // -- line pipeline --------------------------------------------------------

  private makeStreamedTask(build: TurnBuild, ln: StreamGuardLine): LineTask {
    return this.makeTask(build, ln.line)
  }

  private makeParsedTask(build: TurnBuild, parsed: ParsedCommandLine): LineTask {
    const task: LineTask = { raw: parsed.line, parsed, parseError: null, gateCtx: null, assess: null }
    task.gateCtx = this.gateContextFor(parsed, build.elements)
    const assess = this.deps.gate.assess(parsed, task.gateCtx)
    void assess.catch(() => undefined)
    task.assess = assess
    return task
  }

  private makeTask(build: TurnBuild, raw: string): LineTask {
    const task: LineTask = { raw, parsed: null, parseError: null, gateCtx: null, assess: null }
    try {
      task.parsed = parseCommandLine(raw)
    } catch (e) {
      task.parseError = e instanceof Error ? e.message : String(e)
      return task
    }
    const parsed = task.parsed
    if (parsed !== null) {
      task.gateCtx = this.gateContextFor(parsed, build.elements)
      // Assessment starts NOW - concurrent with the still-arriving stream.
      const assess = this.deps.gate.assess(parsed, task.gateCtx)
      void assess.catch(() => undefined)
      task.assess = assess
    }
    return task
  }

  private async processLineTask(
    build: TurnBuild,
    task: LineTask,
    guard: StreamGuard,
  ): Promise<void> {
    const at = this.clock.now()
    if (build.stopDispatching || this.active?.abort.signal.aborted === true) {
      build.lines.push(this.lineAudit(build, task, 'skipped', null, null, at, false))
      return
    }
    if (task.parseError !== null || task.parsed === null) {
      build.lines.push(this.lineAudit(build, task, 'parse_failed', null, null, at, false))
      guard.noteRejected()
      build.stopDispatching = true
      return
    }
    const parsed = task.parsed

    // Repeat guard (model turns): two identical consecutive turns block the
    // third's identical first acting line - the whole turn refuses.
    if (
      build.applyRepeatGuard &&
      build.dispatchedActing.length === 0 &&
      isActingCommand(parsed.name) &&
      this.repeatGuardTrips(parsed.line)
    ) {
      build.repeatGuarded = true
      build.stopDispatching = true
      build.turn.repeatGuarded = true
      build.turn.code = 'EMBODIED_REPEAT_GUARD'
      const decision = await this.awaitAssessment(task)
      build.lines.push(this.lineAudit(build, task, 'repeat_guard', decision, null, at, false))
      guard.noteRejected()
      return
    }

    const decision = await this.awaitAssessment(task)
    if (decision === null) {
      build.lines.push(this.lineAudit(build, task, 'skipped', null, null, at, false))
      return
    }
    if (decision.verdict === 'allow') {
      const signal = this.active?.abort.signal
      const sink = await this.callSink(parsed, signal)
      if (signal?.aborted === true) {
        // Barge-in won the race: this line never dispatched.
        build.stopDispatching = true
        build.lines.push(this.lineAudit(build, task, 'skipped', decision, null, at, false))
        return
      }
      const stale = sink.observed === false && isActingCommand(parsed.name)
      if (sink.observed) build.anyObserved = true
      if (stale) this.pushFeedbackNote(`EMBODIED_STALE_TARGET: ${parsed.line.slice(0, 128)}`)
      if (parsed.name === 'done') build.endedWithDone = true
      if (isActingCommand(parsed.name)) build.dispatchedActing.push(parsed.line)
      build.turn.dispatchedCount++
      build.lines.push(this.lineAudit(build, task, 'dispatched', decision, sink, at, stale))
      return
    }
    if (decision.verdict === 'ask') {
      // A confirmation awaits a human decision - the line never dispatches.
      build.lines.push(this.lineAudit(build, task, 'blocked', decision, null, at, false))
      return
    }
    // Hard deny: reject the line and skip the remainder of this turn.
    build.lines.push(this.lineAudit(build, task, 'blocked', decision, null, at, false))
    guard.noteRejected()
    build.stopDispatching = true
  }

  private async awaitAssessment(task: LineTask): Promise<GateAssessmentAudit | null> {
    const assess = task.assess
    if (assess === null) return null
    try {
      const decision = await assess
      return this.auditOf(decision)
    } catch {
      // The gate itself never throws; a transport-level fault fails closed.
      return {
        verdict: 'deny',
        reason: 'assess-failed-fail-closed',
        ruleFamily: 'hard_deny',
        riskScore: 1,
        askedAt: null,
        code: 'EMBODIED_INTERNAL',
      }
    }
  }

  private auditOf(decision: GateDecision): GateAssessmentAudit {
    return {
      verdict: decision.verdict,
      reason: decision.reason,
      ruleFamily: decision.ruleFamily,
      riskScore: decision.riskScore,
      askedAt: decision.askedAt,
      code: decision.code,
    }
  }

  private repeatGuardTrips(firstLine: string): boolean {
    const prev = this.session.prevTurnLines
    const last = this.session.lastTurnLines
    if (prev.length === 0 || last.length === 0 || prev.length !== last.length) return false
    for (let i = 0; i < last.length; i++) {
      if ((prev[i] ?? '') !== (last[i] ?? '')) return false
    }
    return (last[0] ?? '') === firstLine
  }

  private async callSink(
    parsed: ParsedCommandLine,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; observed: boolean; error?: string }> {
    const executed = this.deps.sink.execute(parsed).then(
      (r) => r,
      (e): { ok: boolean; observed: boolean; error: string } => ({
        ok: false,
        observed: false,
        error: (e instanceof Error ? e.message : String(e)).slice(0, 256),
      }),
    )
    if (signal === undefined || !signal.aborted) {
      const abortRace = new Promise<{ ok: boolean; observed: boolean; error: string }>((resolve) => {
        const onAbort = () => resolve({ ok: false, observed: false, error: 'aborted' })
        if (signal !== undefined) signal.addEventListener('abort', onAbort, { once: true })
      })
      void abortRace.then(() => undefined)
      return await Promise.race([executed, abortRace])
    }
    return { ok: false, observed: false, error: 'aborted' }
  }

  // -- audit + persistence --------------------------------------------------

  private lineAudit(
    build: TurnBuild,
    task: LineTask,
    outcome: LineOutcome,
    gate: GateAssessmentAudit | null,
    sink: { ok: boolean; observed: boolean; error?: string } | null,
    at: EpochMs,
    stale: boolean,
  ): LineAudit {
    let raw = task.raw
    let parsed = task.parsed
    // Masking: typing bound for secure (password) fields never lands in the
    // audit trail - raw line and parsed args are masked before persist.
    const secure =
      task.parsed !== null &&
      task.parsed.name === 'type' &&
      ((task.gateCtx?.secureField ?? false) || gate?.reason === 'secure-field')
    if (secure && parsed !== null) {
      raw = maskTypeLine(parsed.elementRef)
      const args = [...parsed.args]
      if (args.length > 0) args[args.length - 1] = '***MASKED***'
      parsed = { ...parsed, line: raw, args }
    }
    return {
      seq: build.lines.length,
      raw,
      parsed,
      parseError: task.parseError,
      gate,
      outcome,
      sink: sink === null ? null : { ok: sink.ok, observed: sink.observed, error: sink.error ?? null },
      stale,
      at,
    }
  }

  private blankBuild(
    turnId: string,
    chainId: string,
    utterance: string,
    spoken: boolean,
    kind: 'user' | 'feedback' | 'instant' | 'stop',
    origin: TurnOrigin,
    now: EpochMs,
    elements: ReadonlyMap<number, PromptElement>,
  ): TurnBuild {
    const turn = this.blankTurn(turnId, chainId, utterance, spoken, { kind, origin })
    turn.startedAt = now
    return {
      turn,
      lines: [],
      dispatchedActing: [],
      stopDispatching: false,
      repeatGuarded: false,
      endedWithDone: false,
      anyObserved: false,
      applyRepeatGuard: origin === 'model',
      elements,
    }
  }

  private blankTurn(
    turnId: string,
    chainId: string,
    utterance: string,
    spoken: boolean,
    o: { kind: 'user' | 'feedback' | 'instant' | 'stop'; origin: TurnOrigin },
  ): TurnRecord {
    return {
      turnId,
      chainId,
      seq: this.session.turnSeq,
      kind: o.kind,
      origin: o.origin,
      utterance: redactEmbodied(utterance),
      spoken,
      mode: this.session.mode,
      status: 'running',
      lines: [],
      streamReport: {
        replyChars: 0,
        tornTail: false,
        droppedDuplicateChars: 0,
        skippedAfterReject: 0,
        restarts: 0,
      },
      dispatchedCount: 0,
      staleTargets: 0,
      repeatGuarded: false,
      endedWithDone: false,
      verification: null,
      code: null,
      startedAt: 0,
      finishedAt: 0,
    }
  }

  /** Fold the accumulated per-line audits + turn flags into the record. */
  private sealTurnAudit(build: TurnBuild): TurnRecord {
    const turn = build.turn
    turn.lines = build.lines.slice(0, MAX_BATCH_LINES)
    turn.endedWithDone = build.endedWithDone
    turn.staleTargets = build.lines.reduce((n, l) => n + (l.stale ? 1 : 0), 0)
    return turn
  }

  private async commitTurn(
    turn: TurnRecord,
    opts: { updateRepeatGuard: boolean; updateLastActing: boolean },
  ): Promise<void> {
    const dispatched = turn.lines
      .filter((l) => l.outcome === 'dispatched' && l.parsed !== null && isActingCommand(l.parsed.name))
      .map((l) => l.raw)
    turn.finishedAt = this.clock.now()
    const checked = TurnRecordSchema.safeParse(turn)
    if (!checked.success) {
      throw embodiedError('EMBODIED_INTERNAL', 'turn record failed boundary validation', {
        issues: embodiedIssues(checked.error),
      })
    }
    await this.deps.fs.mkdir(this.deps.sessionDir)
    await this.deps.fs.appendFileUtf8(this.turnsPath(), JSON.stringify(checked.data) + '\n')
    if (opts.updateRepeatGuard) {
      this.session = {
        ...this.session,
        prevTurnLines: this.session.lastTurnLines,
        lastTurnLines: dispatched.slice(0, MAX_TURN_LINES),
      }
    }
    if (opts.updateLastActing) {
      const lastActing = dispatched[dispatched.length - 1]
      this.session = {
        ...this.session,
        lastActingLine: lastActing !== undefined ? lastActing : this.session.lastActingLine,
      }
    }
    this.session = { ...this.session, turnSeq: this.session.turnSeq + 1, updatedAt: this.clock.now() }
    await this.persistSession()
  }

  private pushFeedbackNote(note: string): void {
    const notes = [...this.session.feedbackNotes, note.slice(0, 512)]
    const trimmed =
      notes.length > MAX_FEEDBACK_NOTES ? notes.slice(notes.length - MAX_FEEDBACK_NOTES) : notes
    this.session = { ...this.session, feedbackNotes: trimmed }
  }

  private currentAppKind(): AppKind {
    return this.deps.appKind?.() ?? 'unknown'
  }

  private gateContextFor(
    parsed: ParsedCommandLine,
    elements: ReadonlyMap<number, PromptElement>,
  ): GateContext {
    const el = parsed.elementRef !== null ? elements.get(parsed.elementRef) ?? null : null
    return {
      targetName: el?.name,
      targetRole: el?.role,
      appName: this.deps.appName?.(),
      appKind: this.currentAppKind(),
      secureField: el?.secure ?? false,
      mode: this.session.mode,
    }
  }

  private async fetchElements(): Promise<ReadonlyMap<number, PromptElement>> {
    const map = new Map<number, PromptElement>()
    if (this.deps.screen === undefined) return map
    try {
      const res = await this.deps.screen.elementTable()
      if (!res.ok) return map
      for (const entry of res.value.slice(0, MAX_FENCED_ELEMENTS)) {
        map.set(entry.ref, {
          name: entry.name,
          role: entry.role,
          secure: entry.secure,
          editable: entry.editable,
        })
      }
    } catch {
      return map // screen source unavailable -> empty table (fail-closed context)
    }
    return map
  }

  private notifyIdle(): void {
    if (this.active === null && this.queue.length === 0) {
      const waiters = [...this.idleWaiters]
      this.idleWaiters.length = 0
      for (const w of waiters) w()
    }
  }
}
