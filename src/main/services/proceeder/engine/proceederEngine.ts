/**
 * ProceederEngine — the streaming see/act loop (CONTRACT.md §Engine).
 *
 * One run:
 *   capture initial frame (FrameDiffer-gated) -> planner stream, executing
 *   each completed line immediately -> per effectful command, in order:
 *   blocker -> safety gate -> confirmer (when `ask`) -> mode handling
 *   (dry-run records a skipped step, guide emits highlights, drive/background
 *   actuate) -> verification screenshot (drive/background only, fed through
 *   the FrameDiffer so an unchanged frame is never resent to the planner;
 *   the last sent frame is reused) -> decider judge (fail-closed) -> journal.
 *
 * Multi-turn: a SCREENSHOT command (or appended flushed screenshot) ends the
 * current planner turn, refreshes the frame, and starts a new planner turn
 * with the step history. DONE ends the run successfully. ASK is judged by
 * the decider when configured, otherwise the run stops paused with the
 * question as its summary. Stream end without DONE is a successful finish
 * carrying a "planner stream ended" summary. `maxSteps` / `maxFrames` are
 * hard caps that stop the run with a typed summary. `stop()` aborts the
 * in-flight run (idempotent; first reason wins). Journal entries never
 * contain unredacted secret-looking TYPE text.
 */
import {
  isAbortError,
  type ActuatorPort,
  type BlockerPort,
  type ConfirmerPort,
  type DeciderPort,
  type PlannerProvider,
  type ProceedCommand,
  type ProceedEvent,
  type ProceedMode,
  type ProceedRunRequest,
  type ProceedRunResult,
  type ProceedRunState,
  type ProceedStepRecord,
  type ScreenFrame,
} from '@shared/proceeder/core'
import { CommandParser, type ParsedCommandLine } from './commandParser'
import { FrameDiffer } from './frameDiffer'
import { ProceedJournal, redactSecrets, type JournalEntryInput } from './journal'
import { SafetyGate } from './safetyGate'

export interface ProceederEnginePorts {
  actuator: ActuatorPort
  plannerFor: (ref: string) => PlannerProvider
  decider?: DeciderPort
  confirmer: ConfirmerPort
  blocker: BlockerPort
  journal?: ProceedJournal
  onEvent?: (e: ProceedEvent) => void
  now?: () => number
  /** FrameDiffer throttle for this engine; 0 (default) sends every changed frame. */
  minFrameIntervalMs?: number
}

export type ProceederEngineOptions = ProceederEnginePorts

export const DEFAULT_MAX_STEPS = 50
export const DEFAULT_MAX_FRAMES = 20
export const DEFAULT_CONFIRM_COUNTDOWN_SECONDS = 30

interface TerminalOutcome {
  ok: boolean
  summary: string
  error?: string
  state: ProceedRunState
}

type CommandOutcome =
  | { type: 'continue' }
  | { type: 'next-turn' }
  | { type: 'terminal'; terminal: TerminalOutcome }

type CaptureOutcome =
  | { kind: 'captured'; sent: boolean }
  | { kind: 'max-frames' }

function labelFor(command: ProceedCommand): string {
  switch (command.kind) {
    case 'click':
      return 'click'
    case 'clickRef':
      return `clickRef ${command.ref}`
    case 'fillRef':
      return `fillRef ${command.ref}`
    case 'type':
      return 'type'
    case 'hotkey':
      return `hotkey ${command.keys.join('+')}`
    case 'scroll':
      return `scroll ${command.direction}`
    case 'drag':
      return 'drag'
    case 'move':
      return 'move'
    case 'focus':
      return 'focus'
    case 'screenshot':
      return 'screenshot'
    case 'ask':
      return 'ask'
    case 'done':
      return 'done'
  }
}

function redactCommand(command: ProceedCommand): ProceedCommand {
  switch (command.kind) {
    case 'type':
      return { ...command, text: redactSecrets(command.text) }
    case 'fillRef':
      return { ...command, text: redactSecrets(command.text) }
    case 'ask':
      return { ...command, question: redactSecrets(command.question) }
    case 'done':
      return { ...command, summary: redactSecrets(command.summary) }
    case 'focus':
      return { ...command, title: redactSecrets(command.title) }
    default:
      return command
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function boundedCap(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.max(0, Math.floor(value))
}

export class ProceederEngine {
  private readonly actuator: ActuatorPort
  private readonly plannerFor: (ref: string) => PlannerProvider
  private readonly decider?: DeciderPort
  private readonly confirmer: ConfirmerPort
  private readonly blocker: BlockerPort
  private readonly journal?: ProceedJournal
  private readonly onEvent?: (e: ProceedEvent) => void
  private readonly nowFn: () => number
  private readonly minFrameIntervalMs: number

  private stateInternal: ProceedRunState = 'idle'
  private activeRun = false
  private stopController: AbortController | null = null
  private stopReason: string | null = null

  constructor(ports: ProceederEnginePorts) {
    this.actuator = ports.actuator
    this.plannerFor = ports.plannerFor
    this.decider = ports.decider
    this.confirmer = ports.confirmer
    this.blocker = ports.blocker
    this.journal = ports.journal
    this.onEvent = ports.onEvent
    this.nowFn = ports.now ?? (() => Date.now())
    this.minFrameIntervalMs = ports.minFrameIntervalMs ?? 0
  }

  get state(): ProceedRunState {
    return this.stateInternal
  }

  /** Idempotent: aborts the in-flight run. The first reason wins. */
  stop(reason?: string): void {
    if (!this.activeRun || !this.stopController) return
    if (this.stopReason !== null) return
    const trimmed = reason?.trim()
    this.stopReason = trimmed ? trimmed : 'stopped by request'
    try {
      this.stopController.abort()
    } catch {
      // AbortController.abort() does not throw in practice; never let stop() fail.
    }
  }

  async run(req: ProceedRunRequest): Promise<ProceedRunResult> {
    const mode: ProceedMode = req.mode ?? 'dry-run'
    if (this.activeRun) {
      return {
        ok: false,
        summary: 'Run already in progress',
        steps: [],
        framesSent: 0,
        framesSkipped: 0,
        mode,
        error: 'Run already in progress',
      }
    }

    const maxSteps = boundedCap(req.maxSteps, DEFAULT_MAX_STEPS)
    const maxFrames = boundedCap(req.maxFrames, DEFAULT_MAX_FRAMES)
    const countdownSeconds = req.confirmCountdownSeconds ?? DEFAULT_CONFIRM_COUNTDOWN_SECONDS

    const controller = new AbortController()
    this.activeRun = true
    this.stopController = controller
    this.stopReason = null
    const onExternalAbort = (): void => {
      controller.abort()
    }
    if (req.signal) {
      // An already-aborted signal fires no future event: honour it now,
      // otherwise the run would proceed (and could actuate) despite it.
      if (req.signal.aborted) controller.abort()
      else req.signal.addEventListener('abort', onExternalAbort, { once: true })
    }

    const steps: ProceedStepRecord[] = []
    const history: string[] = []
    const differ = new FrameDiffer({ minIntervalMs: this.minFrameIntervalMs, now: this.nowFn })
    const gate = new SafetyGate()
    let currentFrame: ScreenFrame | undefined
    let lastFocusTitle: string | null = null
    let lastKnownPointer: { x: number; y: number } | null = null
    let lastAskQuestion: string | null = null
    // Set per-command once classified: credential/payment TYPE / FILL_REF
    // text is journalled as `***` wholesale (pattern redaction alone cannot
    // catch a bare secret typed into a password field).
    let redactTextFully = false

    const emit = (e: ProceedEvent): void => {
      try {
        this.onEvent?.(e)
      } catch {
        // Listener failures never break a run.
      }
    }
    const setState = (s: ProceedRunState): void => {
      if (this.stateInternal !== s) {
        this.stateInternal = s
        emit({ type: 'state', state: s })
      }
    }
    const isStopped = (): boolean => controller.signal.aborted

    const stoppedTerminal = (): TerminalOutcome => {
      const reason = this.stopReason ?? 'stopped'
      const summary = `Stopped: ${reason}`
      return { ok: false, summary, error: summary, state: 'idle' }
    }
    const errorTerminal = (summary: string): TerminalOutcome => ({
      ok: false,
      summary,
      error: summary,
      state: 'error',
    })

    const jappend = async (input: JournalEntryInput): Promise<void> => {
      if (this.journal) await this.journal.append(input)
    }

    const captureAndConsider = async (): Promise<CaptureOutcome> => {
      const actuator = this.actuator as ActuatorPort | undefined
      if (!actuator) throw new Error('No actuator configured')
      const frame = await actuator.screenshot()
      if (differ.wouldSend(frame) && differ.framesSent >= maxFrames) {
        return { kind: 'max-frames' }
      }
      const res = differ.consider(frame)
      emit({ type: 'frame', frameId: frame.id, sent: res.send })
      if (res.send) currentFrame = frame
      return { kind: 'captured', sent: res.send }
    }

    /* The one redacted form for a parsed command. The journal and the live
       `command` event both use it, so an event listener can never see text the
       journal would hide (credential/payment TYPE text is `***` wholesale once
       the safety gate has classified it). */
    const redactedForm = (parsed: ParsedCommandLine): { raw: string; command: ProceedCommand } => {
      const raw =
        parsed.command.kind === 'type' && redactTextFully
          ? 'TYPE "***"'
          : parsed.command.kind === 'fillRef' && redactTextFully
            ? `FILL_REF ${parsed.command.ref} "***"`
            : redactSecrets(parsed.raw)
      const command: ProceedCommand =
        (parsed.command.kind === 'type' || parsed.command.kind === 'fillRef') && redactTextFully
          ? { ...parsed.command, text: '***' }
          : redactCommand(parsed.command)
      return { raw, command }
    }

    const recordStep = async (
      index: number,
      parsed: ParsedCommandLine,
      label: string,
      outcome: ProceedStepRecord['outcome'],
      detail?: string,
    ): Promise<void> => {
      const record: ProceedStepRecord = {
        index,
        command: parsed.command,
        raw: parsed.raw,
        label,
        outcome,
        at: this.nowFn(),
        ...(detail !== undefined ? { detail } : {}),
      }
      steps.push(record)
      emit({
        type: 'step',
        index,
        label,
        status: outcome,
        ...(detail !== undefined ? { detail } : {}),
      })
      const { raw: journalRaw, command: journalCommand } = redactedForm(parsed)
      history.push(`${journalRaw} -> ${outcome}`)
      await jappend({
        kind: 'step',
        index,
        label,
        outcome,
        ...(detail !== undefined ? { detail: redactSecrets(detail) } : {}),
        raw: journalRaw,
        command: journalCommand,
      })
    }

    const maxStepsTerminal = (): TerminalOutcome =>
      errorTerminal(`Stopped: maxSteps exceeded (${maxSteps})`)
    const maxFramesTerminal = (): TerminalOutcome =>
      errorTerminal(`Stopped: maxFrames exceeded (${maxFrames})`)

    const executeCommand = async (parsed: ParsedCommandLine): Promise<CommandOutcome> => {
      redactTextFully = false
      const { command } = parsed
      const index = steps.length
      const label = labelFor(command)
      /* Classification is pure; computing it before the command event lets the
         event carry the same redacted form the journal will. Observable gating
         order is unchanged: the blocker still decides first and the confirmer
         is never consulted when either the blocker or the gate stops the
         command. */
      const classification = gate.classifyCommand(command, req.task)
      redactTextFully =
        (command.kind === 'type' || command.kind === 'fillRef') &&
        (classification.capability === 'credentials' || classification.capability === 'payments')
      const announced = redactedForm(parsed)
      emit({ type: 'command', command: announced.command, raw: announced.raw })
      emit({ type: 'step', index, label, status: 'started' })
      if (command.kind !== 'done') setState('working')

      // DONE — planner-declared completion.
      if (command.kind === 'done') {
        await recordStep(index, parsed, label, 'done', 'planner-done')
        return {
          type: 'terminal',
          terminal: { ok: true, summary: command.summary, state: 'done' },
        }
      }

      // ASK — decider-judged question; without a decider the run pauses on it.
      if (command.kind === 'ask') {
        lastAskQuestion = command.question
        if (!this.decider) {
          await recordStep(index, parsed, label, 'error', 'ask-no-decider')
          return {
            type: 'terminal',
            terminal: {
              ok: false,
              summary: command.question,
              error: `Planner asked a question but no decider is configured: ${command.question}`,
              state: 'paused',
            },
          }
        }
        let approved: boolean
        try {
          approved = await this.decider.judge(command.question, currentFrame, controller.signal)
        } catch (error) {
          await recordStep(index, parsed, label, 'error', 'decider-error')
          return {
            type: 'terminal',
            terminal: errorTerminal(
              `Decider failed on ASK: ${redactSecrets(errorMessage(error))}`,
            ),
          }
        }
        if (isStopped()) {
          await recordStep(index, parsed, label, 'error', 'stopped')
          return { type: 'terminal', terminal: stoppedTerminal() }
        }
        if (!approved) {
          await recordStep(index, parsed, label, 'error', 'decider-rejected')
          return {
            type: 'terminal',
            terminal: errorTerminal(`Decider rejected: ${redactSecrets(command.question)}`),
          }
        }
        await recordStep(index, parsed, label, 'done', 'decider-approved')
        return { type: 'continue' }
      }

      // SCREENSHOT — refresh the frame for the next planner turn.
      if (command.kind === 'screenshot') {
        if (mode === 'dry-run') {
          await recordStep(index, parsed, label, 'skipped', 'dry-run: screenshot skipped')
          return { type: 'next-turn' }
        }
        let capture: CaptureOutcome
        try {
          capture = await captureAndConsider()
        } catch (error) {
          if (isStopped() || isAbortError(error)) {
            await recordStep(index, parsed, label, 'error', 'stopped')
            return { type: 'terminal', terminal: stoppedTerminal() }
          }
          await recordStep(index, parsed, label, 'error', 'screenshot-failed')
          return {
            type: 'terminal',
            terminal: errorTerminal(
              `Screenshot capture failed: ${redactSecrets(errorMessage(error))}`,
            ),
          }
        }
        if (capture.kind === 'max-frames') {
          await recordStep(index, parsed, label, 'error', 'max-frames-exceeded')
          return { type: 'terminal', terminal: maxFramesTerminal() }
        }
        await recordStep(
          index,
          parsed,
          label,
          'done',
          capture.sent ? 'frame refreshed' : 'frame unchanged: reused last sent frame',
        )
        return { type: 'next-turn' }
      }

      // Effectful commands from here: blocker -> gate -> confirmer -> mode.
      if (isStopped()) {
        await recordStep(index, parsed, label, 'error', 'stopped')
        return { type: 'terminal', terminal: stoppedTerminal() }
      }

      // Classification was computed before the command event (see above), so
      // the journal step below fully redacts credential/payment TYPE text even
      // on the blocker path.
      const blockerReason = this.blocker?.blockReason() ?? null
      if (blockerReason !== null) {
        await recordStep(index, parsed, label, 'blocked', `blocked: ${blockerReason}`)
        return {
          type: 'terminal',
          terminal: errorTerminal(`Blocked: ${blockerReason}`),
        }
      }

      if (classification.action === 'block') {
        const detail = `${classification.capability}: ${classification.summary}`
        await recordStep(index, parsed, label, 'blocked', detail)
        return {
          type: 'terminal',
          terminal: errorTerminal(
            `Blocked by safety gate (${classification.capability}): ${classification.summary}`,
          ),
        }
      }
      if (classification.action === 'ask') {
        const kind = classification.kind ?? 'irreversible'
        let approved = false
        try {
          approved = await this.confirmer.confirm({
            kind,
            summary: classification.summary,
            countdownSeconds,
          })
        } catch {
          approved = false // fail-closed: a broken confirmer denies
        }
        emit({ type: 'confirm', kind, summary: classification.summary, approved })
        await jappend({
          kind: 'confirm',
          confirmKind: kind,
          capability: classification.capability,
          summary: redactSecrets(classification.summary),
          approved,
          index,
          label,
        })
        if (isStopped()) {
          await recordStep(index, parsed, label, 'error', 'stopped')
          return { type: 'terminal', terminal: stoppedTerminal() }
        }
        if (!approved) {
          await recordStep(index, parsed, label, 'blocked', `confirmation-denied ${kind}`)
          return {
            type: 'terminal',
            terminal: errorTerminal(
              `Confirmation denied (${kind}): ${classification.summary}`,
            ),
          }
        }
      }

      if (isStopped()) {
        await recordStep(index, parsed, label, 'error', 'stopped')
        return { type: 'terminal', terminal: stoppedTerminal() }
      }

      // Track intended pointer position in every mode (guide TYPE highlight).
      if (command.kind === 'click') lastKnownPointer = { x: command.x, y: command.y }
      else if (command.kind === 'move') lastKnownPointer = { x: command.x, y: command.y }
      else if (command.kind === 'drag') lastKnownPointer = { x: command.x2, y: command.y2 }

      if (mode === 'dry-run') {
        await recordStep(index, parsed, label, 'skipped', `dry-run: would execute ${label}`)
        return { type: 'continue' }
      }

      if (mode === 'guide') {
        if (command.kind === 'click') {
          emit({ type: 'highlight', x: command.x, y: command.y, label: 'click' })
        } else if (command.kind === 'move') {
          emit({ type: 'highlight', x: command.x, y: command.y, label: 'move' })
        } else if (command.kind === 'drag') {
          emit({ type: 'highlight', x: command.x1, y: command.y1, label: 'drag-start' })
          emit({ type: 'highlight', x: command.x2, y: command.y2, label: 'drag-end' })
        } else if (command.kind === 'type') {
          const at = lastKnownPointer ??
            (currentFrame
              ? { x: Math.floor(currentFrame.width / 2), y: Math.floor(currentFrame.height / 2) }
              : { x: 0, y: 0 })
          emit({ type: 'highlight', x: at.x, y: at.y, label: 'type' })
        }
        await recordStep(index, parsed, label, 'skipped', 'guide: highlighted only')
        return { type: 'continue' }
      }

      // drive / background actuation.
      const actuator = this.actuator as ActuatorPort | undefined
      if (!actuator) {
        await recordStep(index, parsed, label, 'error', 'no-actuator')
        return {
          type: 'terminal',
          terminal: errorTerminal('No actuator configured for effectful command'),
        }
      }

      const details: string[] = []
      try {
        if (mode === 'background' && command.kind === 'click') {
          let invoked = false
          if (actuator.invokeByName && lastAskQuestion) {
            try {
              invoked = await actuator.invokeByName(lastAskQuestion)
            } catch {
              invoked = false // fall through to the honest pointer fallback
            }
          }
          if (invoked) {
            details.push('background-uia-invoke')
          } else {
            const savedPointer = actuator.pointerPosition
              ? await actuator.pointerPosition().catch(() => null)
              : null
            const savedFocus = lastFocusTitle
            await actuator.click(command.x, command.y, {
              button: command.button,
              count: command.count,
            })
            // Only claim a restore when something was actually saved.
            details.push('background-fallback')
            if (savedPointer || savedFocus) details.push('background-pointer-restore')
            if (savedPointer) await actuator.movePointer(savedPointer.x, savedPointer.y)
            if (savedFocus) await actuator.focusWindow(savedFocus)
          }
        } else {
          switch (command.kind) {
            case 'clickRef': {
              // UIA-grounded activation only: no pixel-click fallback, ever.
              // Absent/false is an honest actuator-failed stop (caught below).
              if (!actuator.invokeByRef) {
                throw new Error(`actuator-failed: actuator does not support invokeByRef for ${command.ref}`)
              }
              const invokedRef = await actuator.invokeByRef(command.ref)
              if (!invokedRef) {
                throw new Error(`actuator-failed: invokeByRef returned false for ${command.ref} (unknown ref or not invokable)`)
              }
              details.push('uia-invoke-ref')
              break
            }
            case 'fillRef': {
              if (!actuator.fillByRef) {
                throw new Error(`actuator-failed: actuator does not support fillByRef for ${command.ref}`)
              }
              const filledRef = await actuator.fillByRef(command.ref, command.text)
              if (!filledRef) {
                throw new Error(`actuator-failed: fillByRef returned false for ${command.ref} (unknown ref or no ValuePattern)`)
              }
              details.push('uia-fill-ref')
              break
            }
            case 'click':
              await actuator.click(command.x, command.y, {
                button: command.button,
                count: command.count,
              })
              break
            case 'type':
              await actuator.type(command.text)
              break
            case 'hotkey':
              await actuator.hotkey(command.keys)
              break
            case 'scroll':
              await actuator.scroll(command.direction, command.amount)
              break
            case 'drag':
              await actuator.drag(command.x1, command.y1, command.x2, command.y2)
              break
            case 'move':
              await actuator.movePointer(command.x, command.y)
              break
            case 'focus':
              await actuator.focusWindow(command.title)
              lastFocusTitle = command.title
              break
            default:
              break
          }
          if (mode === 'background' && command.kind === 'click') {
            details.push('background-fallback: background-pointer-restore')
          }
        }
      } catch (error) {
        if (isStopped() || isAbortError(error)) {
          await recordStep(index, parsed, label, 'error', 'stopped')
          return { type: 'terminal', terminal: stoppedTerminal() }
        }
        await recordStep(index, parsed, label, 'error', 'actuator-failed')
        return {
          type: 'terminal',
          terminal: errorTerminal(
            `Actuator failed on ${label}: ${redactSecrets(errorMessage(error))}`,
          ),
        }
      }

      if (isStopped()) {
        await recordStep(index, parsed, label, 'done', [...details, 'stopped'].join('; '))
        return { type: 'terminal', terminal: stoppedTerminal() }
      }

      // Verification screenshot (drive/background only) — becomes the next
      // frame when the differ sends it; otherwise the last sent frame stands.
      let verification: CaptureOutcome
      try {
        verification = await captureAndConsider()
      } catch (error) {
        if (isStopped() || isAbortError(error)) {
          await recordStep(index, parsed, label, 'error', 'stopped')
          return { type: 'terminal', terminal: stoppedTerminal() }
        }
        await recordStep(index, parsed, label, 'error', 'verification-screenshot-failed')
        return {
          type: 'terminal',
          terminal: errorTerminal(
            `Verification screenshot failed after ${label}: ${redactSecrets(errorMessage(error))}`,
          ),
        }
      }
      if (verification.kind === 'max-frames') {
        await recordStep(index, parsed, label, 'done', [...details, 'max-frames-exceeded'].join('; '))
        return { type: 'terminal', terminal: maxFramesTerminal() }
      }
      details.push(verification.sent ? 'verified-frame-sent' : 'verified-frame-unchanged')

      if (this.decider) {
        let proceed: boolean
        try {
          proceed = await this.decider.judge(
            `Step ${index} (${label}) completed. Should Proceeder continue?`,
            currentFrame,
            controller.signal,
          )
        } catch (error) {
          if (isStopped() || isAbortError(error)) {
            await recordStep(index, parsed, label, 'error', 'stopped')
            return { type: 'terminal', terminal: stoppedTerminal() }
          }
          await recordStep(index, parsed, label, 'error', 'decider-error')
          return {
            type: 'terminal',
            terminal: errorTerminal(
              `Decider failed after ${label}: ${redactSecrets(errorMessage(error))}`,
            ),
          }
        }
        if (isStopped()) {
          await recordStep(index, parsed, label, 'done', [...details, 'stopped'].join('; '))
          return { type: 'terminal', terminal: stoppedTerminal() }
        }
        if (!proceed) {
          await recordStep(index, parsed, label, 'done', [...details, 'decider-rejected'].join('; '))
          return {
            type: 'terminal',
            terminal: errorTerminal(`Decider rejected continuation after ${label}`),
          }
        }
        details.push('decider-approved')
      }

      await recordStep(index, parsed, label, 'done', details.join('; ') || undefined)
      return { type: 'continue' }
    }

    let terminal: TerminalOutcome | null = null
    let result: ProceedRunResult | null = null

    try {
      if (!req.task || req.task.trim() === '') {
        terminal = errorTerminal('Task text is required')
      }
      if (!terminal && (!req.planner || req.planner.trim() === '')) {
        terminal = errorTerminal('Planner reference is required')
      }

      if (!terminal) {
        setState('thinking')
        await jappend({
          kind: 'run-start',
          task: redactSecrets(req.task),
          mode,
          planner: req.planner,
        })

        if (isStopped()) {
          terminal = stoppedTerminal()
        } else {
          // Initial frame: dry-run/guide tolerate a capture failure (they
          // never actuate); drive/background fail closed without a frame.
          try {
            const initial = await captureAndConsider()
            if (initial.kind === 'max-frames') terminal = maxFramesTerminal()
          } catch (error) {
            if (isAbortError(error) || isStopped()) {
              terminal = stoppedTerminal()
            } else if (mode === 'drive' || mode === 'background') {
              terminal = errorTerminal(
                `Initial screenshot capture failed: ${redactSecrets(errorMessage(error))}`,
              )
            }
            // dry-run / guide: continue without a frame.
          }
        }
      }

      let screenshotOnlyTurns = 0
      while (!terminal) {
        if (isStopped()) {
          terminal = stoppedTerminal()
          break
        }
        if (steps.length >= maxSteps) {
          terminal = maxStepsTerminal()
          break
        }

        let provider: PlannerProvider
        try {
          provider = this.plannerFor(req.planner)
        } catch (error) {
          terminal = errorTerminal(
            `Planner provider unavailable for "${req.planner}": ${redactSecrets(errorMessage(error))}`,
          )
          break
        }
        if (!provider || typeof provider.plan !== 'function') {
          terminal = errorTerminal(`Planner provider for "${req.planner}" is not usable`)
          break
        }

        setState('thinking')
        const stepCountAtTurnStart = steps.length
        const parser = new CommandParser()
        let needNextTurn = false
        let streamExhausted = false

        const runParsedList = async (list: ParsedCommandLine[]): Promise<void> => {
          for (const parsed of list) {
            if (terminal) return
            if (isStopped()) {
              terminal = stoppedTerminal()
              return
            }
            if (steps.length >= maxSteps) {
              terminal = maxStepsTerminal()
              return
            }
            const outcome = await executeCommand(parsed)
            if (outcome.type === 'terminal') {
              terminal = outcome.terminal
              return
            }
            if (outcome.type === 'next-turn') {
              needNextTurn = true
              return
            }
          }
        }

        try {
          // Enumerate accessibility elements for this turn so the planner
          // can emit CLICK_REF/FILL_REF against live refs (also refreshes
          // the actuator's ref cache). Best-effort: pixel grounding still
          // works when enumeration is unavailable or fails.
          let turnElements: import('@shared/proceeder/core').DesktopElement[] | undefined
          const turnActuator = this.actuator as ActuatorPort | undefined
          if (turnActuator?.elements && !isStopped()) {
            try {
              const listed = await turnActuator.elements()
              if (listed && listed.length > 0) turnElements = listed.slice(0, 200)
            } catch {
              turnElements = undefined
            }
          }
          const stream = provider.plan({
            task: req.task,
            mode,
            ...(currentFrame !== undefined ? { frame: currentFrame } : {}),
            signal: controller.signal,
            history: [...history],
            ...(turnElements ? { elements: turnElements } : {}),
          })
          for await (const chunkRaw of stream) {
            if (terminal || needNextTurn) break
            if (isStopped()) {
              terminal = stoppedTerminal()
              break
            }
            if (steps.length >= maxSteps) {
              terminal = maxStepsTerminal()
              break
            }
            const chunk = typeof chunkRaw === 'string' ? chunkRaw : String(chunkRaw)
            let parsedList: ParsedCommandLine[]
            try {
              parsedList = parser.push(chunk)
            } catch (error) {
              terminal = errorTerminal(
                `Parse error: ${redactSecrets(errorMessage(error))}`,
              )
              break
            }
            await runParsedList(parsedList)
          }

          if (!terminal && !needNextTurn && !isStopped()) {
            let flushed: ParsedCommandLine[]
            try {
              flushed = parser.flush()
            } catch (error) {
              terminal = errorTerminal(
                `Parse error: ${redactSecrets(errorMessage(error))}`,
              )
              flushed = []
            }
            if (!terminal) await runParsedList(flushed)
            if (!terminal && !needNextTurn) streamExhausted = true
          }
        } catch (error) {
          if (isStopped() || isAbortError(error)) {
            terminal = stoppedTerminal()
          } else {
            terminal = errorTerminal(
              `Planner stream failed: ${redactSecrets(errorMessage(error))}`,
            )
          }
        }

        if (terminal) break
        if (isStopped()) {
          terminal = stoppedTerminal()
          break
        }
        if (needNextTurn) {
          // Planner-loop guard: a turn whose only steps are SCREENSHOT made
          // no progress. Three in a row means the planner is replaying
          // itself (stateless provider, confused model) — stop typed
          // instead of burning the whole step budget.
          const turnSteps = steps.slice(stepCountAtTurnStart)
          const screenshotOnly =
            turnSteps.length > 0 &&
            turnSteps.every((s) => s.command?.kind === 'screenshot')
          screenshotOnlyTurns = screenshotOnly ? screenshotOnlyTurns + 1 : 0
          if (screenshotOnlyTurns >= 3) {
            terminal = errorTerminal(
              'Planner loop detected: repeated SCREENSHOT turns with no progress',
            )
            break
          }
          continue
        }
        if (streamExhausted) {
          terminal = {
            ok: true,
            summary: 'Planner stream ended without DONE',
            state: 'done',
          }
          break
        }
        // Defensive: a turn that neither terminated nor exhausted cannot spin.
        terminal = errorTerminal('Planner stream ended unexpectedly')
      }
    } catch (error) {
      if (isStopped() || isAbortError(error)) {
        terminal = stoppedTerminal()
      } else {
        terminal = errorTerminal(`Run failed: ${redactSecrets(errorMessage(error))}`)
      }
    } finally {
      const finalTerminal: TerminalOutcome =
        terminal ?? errorTerminal('Run ended without an outcome')
      result = {
        ok: finalTerminal.ok,
        summary: finalTerminal.summary,
        steps: [...steps],
        framesSent: differ.framesSent,
        framesSkipped: differ.framesSkipped,
        mode,
        ...(finalTerminal.error !== undefined ? { error: finalTerminal.error } : {}),
      }
      try {
        await jappend({
          kind: 'run-end',
          ok: finalTerminal.ok,
          summary: redactSecrets(finalTerminal.summary),
          ...(finalTerminal.error !== undefined
            ? { error: redactSecrets(finalTerminal.error) }
            : {}),
          framesSent: differ.framesSent,
          framesSkipped: differ.framesSkipped,
        })
      } catch {
        // A failing journal sink must not mask the run outcome already decided.
      }
      setState(finalTerminal.state)
      if (finalTerminal.ok) {
        emit({ type: 'done', summary: finalTerminal.summary })
      } else {
        emit({ type: 'error', message: redactSecrets(finalTerminal.error ?? finalTerminal.summary) })
      }
      req.signal?.removeEventListener('abort', onExternalAbort)
      this.activeRun = false
      if (this.stopController === controller) this.stopController = null
      this.stopReason = null
    }

    return result as ProceedRunResult
  }
}
