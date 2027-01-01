/**
 * ProceederService — the one wiring point between the Proceeder ports
 * (actuator / planner / decider / confirmer / blocker, all injected) and its
 * three doors: the agent tools, the IPC handlers, and the renderer bridge.
 * Runs delegate to `ProceederEngine` (`./proceeder/engine`), which owns
 * the stream loop, safety gate, frame differ, and hash-chained journal.
 *
 * Singleton law (mirrors SelfImpulse `agentSystems.ts`): exactly one
 * instance is initialized in main (`initProceederService`), and every
 * caller uses `getProceederService()` — never a second construction for
 * live traffic (tests construct their own and reset via
 * `resetProceederService()`).
 *
 * Lazy root law: importing this module touches no filesystem and no
 * Electron. The data root is resolved only on first use:
 * `PROCEEDER_DATA_DIR` env, else `<tmpdir>/proceeder`. SelfImpulse wiring
 * passes explicit `settingsPath` / `journalFile` under the profile root.
 *
 * Safe defaults: mode is dry-run unless settings or the request say
 * otherwise, and when no UI confirmer is wired the effective confirmer
 * DENIES every gated (ask-classified) action — ask-classified commands are
 * blocked, never executed unconfirmed.
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  PROCEED_MODES,
  ProceedError,
  parseModelRef,
  type ActuatorPort,
  type BlockerPort,
  type ConfirmerPort,
  type DeciderPort,
  type DesktopWindow,
  type PlannerProvider,
  type ProceedEvent,
  type ProceedMode,
  type ProceedRunResult,
  type ProceedRunState,
  type ScreenFrame,
  type SpeechToTextPort,
  type TextToSpeechPort
} from '@shared/proceeder/core'
import type {
  BrowserActRequest,
  BrowserCounts,
  BrowserSearchRequest,
  BrowserSearchResultPage,
  BrowserSnapshot,
  BrowserTierEvent,
  HeadedBrowserHostPort,
  HeadlessBrowserPort
} from '@shared/proceeder/browser'
import {
  ConfirmRoundTripConfirmer,
  ProceederEngine,
  FileJournalSink,
  ProceedJournal,
  type ConfirmRoundTripRequest,
  type ConfirmRoundTripResolution,
  type JournalEntry
} from './proceeder/engine'
import { BrowserService } from './proceeder/browser'
import {
  CapturePolicy,
  applyPrivacyToService,
  type CapturePolicyConfig
} from './proceeder/engine/capturePolicy'
import { FileFrameLedgerSink, FrameLedger } from './proceeder/engine/frameLedger'
import { SpeechAbortRegistry } from './proceeder/voice'
import type { DesktopElement } from '@shared/proceeder/core'

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

export const PROCEEDER_NOT_INITIALIZED =
  'Proceeder service is not initialized. Wire it in main (agentSystems/ipc) before using Proceeder tools.'

export function proceederNotInitializedError(): ProceedError {
  return new ProceedError('proceeder/not-initialized', PROCEEDER_NOT_INITIALIZED)
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export interface ProceederSettings {
  mode: ProceedMode
  plannerRef: string
  deciderRef?: string
  confirmCountdownSeconds: number
  /** Names only (e.g. `OPENAI_API_KEY`) — never secret values. */
  keyRefNames: string[]
  /** Preferred speech-to-text model ref; the host wiring decides if it is used. */
  sttRef?: string
}

export const DEFAULT_PROCEEDER_SETTINGS: ProceederSettings = {
  mode: 'dry-run',
  plannerRef: 'demo:scripted',
  confirmCountdownSeconds: 15,
  keyRefNames: []
}

export interface ProceederStatus {
  state: ProceedRunState
  mode: ProceedMode
  plannerRef: string
  framesSent: number
  framesSkipped: number
  stepsRun: number
  journalEntries: number
  /** Interactive confirmations waiting for a human answer right now. */
  pendingConfirms: number
  /** Secret-free completed-operation counts for the browser tiers. */
  browser: BrowserCounts
  lastError?: string
}

export interface ProceederRunRequest {
  task: string
  mode?: ProceedMode
  planner?: string
  decider?: string
  maxSteps?: number
  maxFrames?: number
  confirmCountdownSeconds?: number
  signal?: AbortSignal
  onEvent?: (event: ProceedEvent) => void
}

export interface ProceederObserveResult {
  frame: ScreenFrame
  windows: DesktopWindow[]
  framePath?: string
  /** UIA elements snapshot (refs e0..) when the actuator supports it. */
  elements?: DesktopElement[]
}

/**
 * Push channel for interactive confirmations. The host (IPC wiring) forwards
 * `emit` to the renderer and routes the renderer's answer back through
 * `ProceederService.answerConfirm`. Requests are secret-free by construction.
 */
export interface ProceederConfirmChannel {
  emit: (request: ConfirmRoundTripRequest) => void
  /** Observational: a request settled (answered, timed out, cancelled). */
  onResolved?: (resolution: ConfirmRoundTripResolution) => void
}

export interface ProceederServiceDeps {
  actuator: ActuatorPort
  plannerFor: (ref: string) => PlannerProvider
  deciderFor?: (ref: string) => DeciderPort
  /**
   * Optional. When omitted, every ask-classified (gated) action is DENIED
   * (see `denyAllConfirmer`). Wire a real confirmer (countdown UI / IPC
   * round-trip) before enabling non-dry-run modes with gated actions.
   */
  confirmer?: ConfirmerPort
  /**
   * Interactive confirmation round-trip. When present it takes precedence
   * over `confirmer`: each ask-classified action is pushed to the human
   * surface through `emit`, and the answer returns via
   * `ProceederService.answerConfirm`. Unanswered requests are DENIED after
   * their countdown. This is the production confirmer; `confirmer` remains
   * for headless/test injection.
   */
  confirmChannel?: ProceederConfirmChannel
  blocker?: BlockerPort
  settingsPath?: string
  journalFile?: string
  rootDir?: string
  /**
   * Optional frame privacy (capture-time contract). When present, the
   * actuator is wrapped so every screenshot passes the capture policy
   * (excluded apps fail closed, sensitivity verdicts enforced) and lands
   * in the hash-chained frame ledger. Omit for raw actuator behaviour;
   * the standalone shell passes `{}` to enable the default exclusions.
   */
  privacy?: {
    config?: CapturePolicyConfig
    ledgerFile?: string
    foregroundTitle?: () => Promise<string | undefined>
    destination?: string
  }
  stt?: SpeechToTextPort
  tts?: TextToSpeechPort
  /**
   * Optional browser tiers (Part 6). When `browserHeadless` is omitted,
   * every browser method throws typed `browser/unavailable` (tools surface
   * it as a tool error, never a crash). `browserHeaded` enables the
   * interactive tier; without it, interactive opens/acts are unavailable
   * while headless search/read still work.
   */
  browserHeadless?: HeadlessBrowserPort
  browserHeaded?: HeadedBrowserHostPort
  /** Secret-free browser lifecycle events (search/open/act/blocked/handoff). */
  browserOnEvent?: (event: BrowserTierEvent) => void
  /** Optional service-level live run event sink (wired to IPC push channel in main). */
  onEvent?: (event: ProceedEvent) => void
}

/** Fail-closed confirmer used when no UI confirmer is wired. */
export const denyAllConfirmer: ConfirmerPort = {
  confirm: async () => false
}

const neverBlocker: BlockerPort = { blockReason: () => null }

/* ------------------------------------------------------------------ */
/* Lazy root                                                           */
/* ------------------------------------------------------------------ */

export interface ProceederPaths {
  root: string
  settingsFile: string
  journalFile: string
}

/** Resolved ONLY on first use — never at import time. */
export function resolveProceederRoot(): string {
  const envRoot = process.env.PROCEEDER_DATA_DIR?.trim()
  return envRoot ? envRoot : join(tmpdir(), 'proceeder')
}

export function proceederPaths(
  deps: Pick<ProceederServiceDeps, 'settingsPath' | 'journalFile' | 'rootDir'>
): ProceederPaths {
  const root = deps.rootDir?.trim() ? deps.rootDir : resolveProceederRoot()
  return {
    root,
    settingsFile: deps.settingsPath ?? join(root, 'settings.json'),
    journalFile: deps.journalFile ?? join(root, 'journal.jsonl')
  }
}

/* ------------------------------------------------------------------ */
/* Settings validation                                                 */
/* ------------------------------------------------------------------ */

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function validateSettingsPatch(patch: Partial<ProceederSettings>): Partial<ProceederSettings> {
  const out: Partial<ProceederSettings> = {}
  if (patch.mode !== undefined) {
    if (!(PROCEED_MODES as readonly string[]).includes(patch.mode)) {
      throw new ProceedError('proceeder/invalid-settings', `Unknown Proceeder mode "${String(patch.mode)}".`)
    }
    out.mode = patch.mode
  }
  if (patch.plannerRef !== undefined) {
    try {
      parseModelRef(patch.plannerRef)
    } catch (error) {
      throw new ProceedError('proceeder/invalid-settings', errorMessage(error))
    }
    out.plannerRef = patch.plannerRef
  }
  if (patch.deciderRef !== undefined) {
    if (patch.deciderRef !== '') {
      try {
        parseModelRef(patch.deciderRef)
      } catch (error) {
        throw new ProceedError('proceeder/invalid-settings', errorMessage(error))
      }
    }
    out.deciderRef = patch.deciderRef || undefined
  }
  if (patch.confirmCountdownSeconds !== undefined) {
    const value = patch.confirmCountdownSeconds
    if (!Number.isFinite(value) || value < 0 || value > 120) {
      throw new ProceedError(
        'proceeder/invalid-settings',
        `confirmCountdownSeconds must be between 0 and 120, got ${String(value)}.`
      )
    }
    out.confirmCountdownSeconds = value
  }
  if (patch.keyRefNames !== undefined) {
    if (!Array.isArray(patch.keyRefNames)) {
      throw new ProceedError('proceeder/invalid-settings', 'keyRefNames must be an array of names.')
    }
    if (patch.keyRefNames.length > 50) {
      throw new ProceedError('proceeder/invalid-settings', 'keyRefNames is limited to 50 entries.')
    }
    const cleaned: string[] = []
    for (const name of patch.keyRefNames) {
      if (typeof name !== 'string' || !name.trim() || name.length > 200) {
        throw new ProceedError('proceeder/invalid-settings', `Invalid key reference name "${String(name)}".`)
      }
      const trimmed = name.trim()
      if (!cleaned.includes(trimmed)) cleaned.push(trimmed)
    }
    out.keyRefNames = cleaned
  }
  if (patch.sttRef !== undefined) {
    if (patch.sttRef !== '') {
      try {
        parseModelRef(patch.sttRef)
      } catch (error) {
        throw new ProceedError('proceeder/invalid-settings', errorMessage(error))
      }
    }
    out.sttRef = patch.sttRef || undefined
  }
  return out
}

function parseStoredSettings(raw: string, file: string): ProceederSettings {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new ProceedError(
      'proceeder/settings-corrupt',
      `Proceeder settings at ${file} are not valid JSON. The file was left unchanged — nothing was deleted or overwritten.`
    )
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ProceedError('proceeder/settings-corrupt', `Proceeder settings at ${file} must be a JSON object.`)
  }
  const record = parsed as Record<string, unknown>
  const patch: Partial<ProceederSettings> = {}
  if (typeof record.mode === 'string') patch.mode = record.mode as ProceedMode
  if (typeof record.plannerRef === 'string') patch.plannerRef = record.plannerRef
  if (typeof record.deciderRef === 'string') patch.deciderRef = record.deciderRef
  if (typeof record.confirmCountdownSeconds === 'number') patch.confirmCountdownSeconds = record.confirmCountdownSeconds
  if (Array.isArray(record.keyRefNames)) {
    patch.keyRefNames = record.keyRefNames.filter((v): v is string => typeof v === 'string')
  }
  if (typeof record.sttRef === 'string') patch.sttRef = record.sttRef
  try {
    return {
      ...DEFAULT_PROCEEDER_SETTINGS,
      keyRefNames: [...DEFAULT_PROCEEDER_SETTINGS.keyRefNames],
      ...validateSettingsPatch(patch)
    }
  } catch (error) {
    throw new ProceedError(
      'proceeder/settings-corrupt',
      `Proceeder settings at ${file} are invalid: ${errorMessage(error)} The file was left unchanged.`
    )
  }
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

/* ------------------------------------------------------------------ */
/* Service                                                             */
/* ------------------------------------------------------------------ */

export class ProceederService {
  private readonly deps: ProceederServiceDeps
  private readonly confirmer: ConfirmerPort
  private readonly roundTripConfirmer: ConfirmRoundTripConfirmer | null
  private readonly blocker: BlockerPort

  private state: ProceedRunState = 'idle'
  private lastError: string | undefined
  private framesSentTotal = 0
  private framesSkippedTotal = 0
  private stepsRunTotal = 0

  private settingsSnapshot: ProceederSettings = {
    ...DEFAULT_PROCEEDER_SETTINGS,
    keyRefNames: [...DEFAULT_PROCEEDER_SETTINGS.keyRefNames]
  }
  private settingsPromise: Promise<ProceederSettings> | null = null
  /** Serializes read-modify-write cycles for the settings file. */
  private settingsWrite: Promise<unknown> = Promise.resolve()
  private settingsWriteSeq = 0

  private journal: ProceedJournal | null = null
  private activeEngine: ProceederEngine | null = null
  private activeController: AbortController | null = null
  private browserServiceInstance: BrowserService | null = null
  private frameLedger: FrameLedger | null = null
  private capturePolicy: CapturePolicy | null = null
  /** Planner ref of the active run: the frame ledger's real destination. */
  private plannerDestination: string | undefined
  private readonly speechRegistry = new SpeechAbortRegistry()

  constructor(deps: ProceederServiceDeps) {
    if (!deps || typeof deps.actuator?.screenshot !== 'function') {
      throw new ProceedError('proceeder/invalid-deps', 'ProceederService requires an actuator port with screenshot().')
    }
    if (typeof deps.plannerFor !== 'function') {
      throw new ProceedError('proceeder/invalid-deps', 'ProceederService requires a plannerFor(ref) factory.')
    }
    this.deps = deps
    // The interactive round-trip is the production confirmer: when a channel
    // is wired it takes precedence over the injected fallback (deny-all by
    // default), so a live UI is never shadowed by the safe stub.
    this.roundTripConfirmer = deps.confirmChannel
      ? new ConfirmRoundTripConfirmer({
          emit: deps.confirmChannel.emit,
          ...(deps.confirmChannel.onResolved
            ? { onResolved: deps.confirmChannel.onResolved }
            : {})
        })
      : null
    this.confirmer = this.roundTripConfirmer ?? deps.confirmer ?? denyAllConfirmer
    this.blocker = deps.blocker ?? neverBlocker
    if (deps.privacy) {
      const applied = applyPrivacyToService(this.deps, {
        config: deps.privacy.config ?? {},
        ledger: this.getFrameLedger(),
        // The frame's real destination is the active run's planner ref; a
        // static 'local-only' default would misreport remote egress in the
        // audit ledger. Outside a run (observe) no planner is involved.
        providerRef: () => this.plannerDestination,
        ...(deps.privacy.foregroundTitle
          ? { foregroundTitle: deps.privacy.foregroundTitle }
          : {}),
        ...(deps.privacy.destination ? { destination: deps.privacy.destination } : {})
      })
      this.capturePolicy = applied.policy
    }
  }

  private getFrameLedger(): FrameLedger {
    if (!this.frameLedger) {
      this.frameLedger = new FrameLedger(
        new FileFrameLedgerSink(
          this.deps.privacy?.ledgerFile ?? join(this.paths().root, 'frames.jsonl')
        )
      )
    }
    return this.frameLedger
  }

  /**
   * Sensitivity preflight for a run: when a capture policy with a
   * sensitivity port is wired, `local-only` content may only go to a
   * local model and `block` stops the run before any capture. Called for
   * every provider ref that will receive captured frames (planner and
   * decider), since a frame sent to either one is egress.
   */
  private async sensitivityGate(providerRef: string): Promise<string | null> {
    if (!this.capturePolicy) return null
    const decision = await this.capturePolicy.decide({ providerRef })
    if (decision.action === 'block-sensitive') return decision.reason
    if (decision.action === 'capture' && decision.destination === 'local-only') {
      const vendor = providerRef.split(':')[0]?.toLowerCase()
      if (vendor !== 'local' && vendor !== 'demo' && vendor !== 'ollama' && vendor !== 'lmstudio') {
        return `Sensitivity policy restricts this content to a local model, but "${providerRef}" is remote. Run blocked before capture.`
      }
    }
    return null
  }

  /* ---------------------------- settings ---------------------------- */

  private paths(): ProceederPaths {
    return proceederPaths(this.deps)
  }

  /** Load settings lazily on first use. Missing file => defaults. */
  async loadSettings(): Promise<ProceederSettings> {
    if (!this.settingsPromise) {
      this.settingsPromise = (async () => {
        const file = this.paths().settingsFile
        if (!existsSync(file)) {
          this.settingsSnapshot = { ...DEFAULT_PROCEEDER_SETTINGS, keyRefNames: [] }
          return this.settingsSnapshot
        }
        const raw = await readFile(file, 'utf8')
        const loaded = parseStoredSettings(raw, file)
        this.settingsSnapshot = loaded
        return loaded
      })().catch((error: unknown) => {
        this.settingsPromise = null
        this.lastError = errorMessage(error)
        throw error
      })
    }
    const loaded = await this.settingsPromise
    return { ...loaded, keyRefNames: [...loaded.keyRefNames] }
  }

  async getSettings(): Promise<ProceederSettings> {
    return this.loadSettings()
  }

  async updateSettings(patch: Partial<ProceederSettings>): Promise<ProceederSettings> {
    const validated = validateSettingsPatch(patch)
    // Serialize read-modify-write cycles: concurrent patches would otherwise
    // read the same snapshot (losing one patch) and share one temp file (the
    // second rename failing with ENOENT).
    const operation = this.settingsWrite.then(() => this.applySettingsPatch(validated))
    this.settingsWrite = operation.then(
      () => undefined,
      () => undefined
    )
    return operation
  }

  private async applySettingsPatch(
    validated: Partial<ProceederSettings>
  ): Promise<ProceederSettings> {
    const current = await this.loadSettings()
    const next: ProceederSettings = {
      ...current,
      ...validated,
      keyRefNames: [...(validated.keyRefNames ?? current.keyRefNames)]
    }
    if (next.deciderRef === undefined) delete next.deciderRef
    if (next.sttRef === undefined) delete next.sttRef
    const file = this.paths().settingsFile
    await mkdir(dirname(file), { recursive: true })
    const tmp = `${file}.tmp-${process.pid}-${++this.settingsWriteSeq}`
    await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    await rename(tmp, file)
    this.settingsSnapshot = next
    // The load cache must follow the file, or the next reader/patch sees the
    // pre-update values and silently drops this change.
    this.settingsPromise = Promise.resolve(next)
    return { ...next, keyRefNames: [...next.keyRefNames] }
  }

  async setMode(mode: ProceedMode): Promise<ProceederSettings> {
    return this.updateSettings({ mode })
  }

  /* ---------------------------- status ------------------------------ */

  /**
   * Secret-free snapshot: state, mode, planner ref, counters, last error.
   * Key reference NAMES are deliberately excluded (values never exist in
   * this service), so nothing here can leak a secret.
   */
  status(): ProceederStatus {
    return {
      state: this.state,
      mode: this.settingsSnapshot.mode,
      plannerRef: this.settingsSnapshot.plannerRef,
      framesSent: this.framesSentTotal,
      framesSkipped: this.framesSkippedTotal,
      stepsRun: this.stepsRunTotal,
      journalEntries: this.journal?.length ?? 0,
      pendingConfirms: this.roundTripConfirmer?.pendingCount ?? 0,
      // Counts only, from the lazily built browser service when it exists.
      // status() never constructs it (lazy law) and never exposes values.
      browser: this.browserServiceInstance?.counts ?? { searches: 0, opens: 0, acts: 0 },
      ...(this.lastError ? { lastError: this.lastError } : {})
    }
  }

  /* ---------------------------- observe ----------------------------- */

  async observe(opts?: { saveDir?: string }): Promise<ProceederObserveResult> {
    const frame = await this.deps.actuator.screenshot()
    const windows = await this.deps.actuator.windows()
    const elements = this.deps.actuator.elements
      ? await this.deps.actuator.elements().catch(() => undefined)
      : undefined
    const base = elements ? { frame, windows, elements } : { frame, windows }
    if (!opts?.saveDir) return base
    await mkdir(opts.saveDir, { recursive: true })
    const framePath = join(opts.saveDir, `screen-${stamp()}.png`)
    await writeFile(framePath, frame.png)
    return { ...base, framePath }
  }

  /* ---------------------------- voice ------------------------------- */

  async transcribe(input: {
    audio: Uint8Array
    mimeType: string
    signal?: AbortSignal
  }): Promise<{ text: string; language?: string }> {
    if (!this.deps.stt) {
      throw new ProceedError(
        'proceeder/voice-not-configured',
        'Speech-to-text is not wired into the Proceeder service. Pass an stt port when constructing the service.'
      )
    }
    return this.deps.stt.transcribe(input.audio, { mimeType: input.mimeType, signal: input.signal })
  }

  async speak(text: string, opts?: { signal?: AbortSignal }): Promise<void> {
    if (!this.deps.tts) {
      throw new ProceedError(
        'proceeder/voice-not-configured',
        'Text-to-speech is not wired into the Proceeder service. Pass a tts port when constructing the service.'
      )
    }
    const handle = this.speechRegistry.begin(text, opts?.signal)
    try {
      await this.deps.tts.speak(text, { signal: handle.signal })
    } finally {
      handle.stop()
    }
  }

  /** Barge-in: abort in-flight TTS (e.g. when the user starts talking). */
  interruptSpeech(): boolean {
    return this.speechRegistry.interrupt()
  }

  isSpeaking(): boolean {
    return this.speechRegistry.isSpeaking()
  }

  /* ----------------------------- browser ----------------------------- */

  /**
   * Lazily construct the gated {@link BrowserService} on first browser
   * use, reusing this service's confirmer (deny-all by default) and
   * blocker. Throws typed `browser/unavailable` when no headless tier
   * was wired — callers (tools/IPC) surface that, never a crash.
   */
  private getBrowserService(): BrowserService {
    if (this.browserServiceInstance) return this.browserServiceInstance
    if (!this.deps.browserHeadless) {
      throw new ProceedError(
        'browser/unavailable',
        'The browser tier is not wired into the Proceeder service. Pass browserHeadless (and browserHeaded for interactive pages) when constructing the service.'
      )
    }
    this.browserServiceInstance = new BrowserService({
      headless: this.deps.browserHeadless,
      ...(this.deps.browserHeaded ? { headed: this.deps.browserHeaded } : {}),
      confirmer: this.confirmer,
      blocker: this.blocker,
      ...(this.deps.browserOnEvent ? { onEvent: this.deps.browserOnEvent } : {})
    })
    return this.browserServiceInstance
  }

  /** Tier 1 search (headless only; never touches the headed window). */
  async browserSearch(req: BrowserSearchRequest): Promise<BrowserSearchResultPage> {
    return this.getBrowserService().search(req)
  }

  /** Alias for {@link browserSearch}. */
  async search(req: BrowserSearchRequest): Promise<BrowserSearchResultPage> {
    return this.browserSearch(req)
  }

  /**
   * Open a page: headless read by default, or the visible headed window
   * when `interactive` is set (login pages land there for the human).
   */
  async browserOpen(
    url: string,
    opts?: { interactive?: boolean }
  ): Promise<BrowserSnapshot> {
    return this.getBrowserService().open(url, opts)
  }

  /** Alias for {@link browserOpen}. */
  async open(url: string, opts?: { interactive?: boolean }): Promise<BrowserSnapshot> {
    return this.browserOpen(url, opts)
  }

  /** Current headed snapshot (read; allowed under a blocker). */
  async browserSnapshot(): Promise<BrowserSnapshot> {
    return this.getBrowserService().snapshot()
  }

  /**
   * One classified headed act. Password-field targets are blocked as a
   * handoff, submit/send/pay targets need confirmation, and a blocker
   * refuses every act (see BrowserService).
   */
  async browserAct(req: BrowserActRequest): Promise<BrowserSnapshot> {
    return this.getBrowserService().act(req)
  }

  /** Alias for {@link browserAct}. */
  async act(req: BrowserActRequest): Promise<BrowserSnapshot> {
    return this.browserAct(req)
  }

  /**
   * Auth probe on the headed tier: is `marker` (case-sensitive) present
   * in the current page text? Fail-closed false when unwired/unknown.
   */
  async browserVerifyAuth(marker: string): Promise<boolean> {
    return this.getBrowserService().verifyAuth(marker)
  }

  /** Alias for {@link browserVerifyAuth}. */
  async verifyAuth(marker: string): Promise<boolean> {
    return this.browserVerifyAuth(marker)
  }

  /* ------------------------------ stop ------------------------------ */

  /* -------------------------- confirmation ------------------------- */

  /**
   * Answer one pending confirmation (the renderer's confirm card).
   * Returns whether the answer was accepted: false for an unknown, late or
   * duplicate id. Throws typed `proceeder/confirm-unavailable` when no
   * interactive round-trip is wired.
   */
  answerConfirm(id: string, approved: boolean): boolean {
    if (!this.roundTripConfirmer) {
      throw new ProceedError(
        'proceeder/confirm-unavailable',
        'No interactive confirmation round-trip is wired into the Proceeder service. Pass a confirmChannel when constructing the service.'
      )
    }
    return this.roundTripConfirmer.answer(id, approved)
  }

  /** Pending confirmation requests, oldest first (secret-free). */
  pendingConfirms(): ConfirmRoundTripRequest[] {
    return this.roundTripConfirmer?.pending ?? []
  }

  /* ------------------------------ stop ------------------------------ */

  /**
   * Idempotent: aborts the in-flight run (including one still starting up),
   * denies any pending confirmation, and aborts its provider calls. Returns
   * true when there was something to stop.
   */
  stop(): boolean {
    this.speechRegistry.interrupt()
    const cancelledConfirms = this.roundTripConfirmer?.cancelAll() ?? 0
    const controller = this.activeController
    if (!this.activeEngine && !controller) return cancelledConfirms > 0
    this.activeEngine?.stop('stopped by request')
    controller?.abort()
    return true
  }

  /* ------------------------------ run ------------------------------- */

  private getJournal(): ProceedJournal {
    if (!this.journal) {
      this.journal = new ProceedJournal(new FileJournalSink(this.paths().journalFile))
    }
    return this.journal
  }

  /**
   * Recent journal entries for the replay viewer (secret-free as stored:
   * credential TYPEs are redacted at journal time). Loads from disk only
   * when nothing is in memory yet; `load()` would replace live entries.
   */
  async readJournal(limit = 200): Promise<JournalEntry[]> {
    const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 200
    const journal = this.getJournal()
    if (journal.length === 0) await journal.load()
    return journal.entries().slice(-cap)
  }

  async run(req: ProceederRunRequest): Promise<ProceedRunResult> {
    // Reserve the one run slot synchronously: everything below awaits, and a
    // second call arriving during those awaits must be refused, not race the
    // first onto the same actuator. The controller doubles as the reservation
    // so stop() can abort a run that is still starting up.
    if (this.activeEngine || this.activeController) {
      throw new ProceedError('proceeder/busy', 'A Proceeder run is already in progress. Stop it before starting another.')
    }
    const controller = new AbortController()
    this.activeController = controller
    const onExternalAbort = (): void => controller.abort()
    if (req.signal) {
      if (req.signal.aborted) controller.abort()
      else req.signal.addEventListener('abort', onExternalAbort, { once: true })
    }
    try {
      return await this.runReserved(req, controller)
    } finally {
      this.plannerDestination = undefined
      if (req.signal) req.signal.removeEventListener('abort', onExternalAbort)
      if (this.activeController === controller) this.activeController = null
    }
  }

  private async runReserved(
    req: ProceederRunRequest,
    controller: AbortController
  ): Promise<ProceedRunResult> {
    const fallbackMode: ProceedMode = req.mode ?? this.settingsSnapshot.mode
    let settings: ProceederSettings
    try {
      settings = await this.loadSettings()
    } catch (error) {
      const message = errorMessage(error)
      this.state = 'error'
      this.lastError = message
      return { ok: false, summary: message, steps: [], framesSent: 0, framesSkipped: 0, mode: fallbackMode, error: message }
    }
    const mode: ProceedMode = req.mode ?? settings.mode
    const plannerRef = req.planner ?? settings.plannerRef
    // The capture wrapper reads this per screenshot to record the frame's
    // real destination in the ledger (cleared in run()'s finally).
    this.plannerDestination = plannerRef
    try {
      parseModelRef(plannerRef)
    } catch (error) {
      const message = errorMessage(error)
      this.state = 'error'
      this.lastError = message
      return { ok: false, summary: message, steps: [], framesSent: 0, framesSkipped: 0, mode, error: message }
    }
    const deciderRef = req.decider ?? settings.deciderRef ?? plannerRef
    // Captured frames reach the planner and (for ASK / step judges) the
    // decider: gate every ref that will actually receive them.
    const refsToGate =
      deciderRef !== plannerRef && this.deps.deciderFor ? [plannerRef, deciderRef] : [plannerRef]
    let sensitivityBlock: string | null = null
    for (const ref of refsToGate) {
      sensitivityBlock = await this.sensitivityGate(ref).catch((e: unknown) =>
        e instanceof Error ? e.message : String(e)
      )
      if (sensitivityBlock) break
    }
    if (sensitivityBlock) {
      this.state = 'error'
      this.lastError = sensitivityBlock
      return {
        ok: false,
        summary: sensitivityBlock,
        steps: [],
        framesSent: 0,
        framesSkipped: 0,
        mode,
        error: sensitivityBlock
      }
    }
    let decider: DeciderPort | undefined
    try {
      decider = this.deps.deciderFor?.(deciderRef)
    } catch (error) {
      const message = errorMessage(error)
      this.state = 'error'
      this.lastError = message
      return { ok: false, summary: message, steps: [], framesSent: 0, framesSkipped: 0, mode, error: message }
    }
    const countdown = req.confirmCountdownSeconds ?? settings.confirmCountdownSeconds

    let engineState: ProceedRunState | null = null
    const engine = new ProceederEngine({
      actuator: this.deps.actuator,
      plannerFor: this.deps.plannerFor,
      decider,
      confirmer: this.confirmer,
      blocker: this.blocker,
      journal: this.getJournal(),
      onEvent: (event) => {
        if (event.type === 'state') {
          engineState = event.state
          this.state = event.state
        }
        try {
          this.deps.onEvent?.(event)
        } catch {
          /* Service-level event consumers must never break a run. */
        }
        try {
          req.onEvent?.(event)
        } catch {
          /* Event consumers must never break a run. */
        }
      }
    })
    this.activeEngine = engine
    this.lastError = undefined
    this.state = 'thinking'
    try {
      const result = await engine.run({
        task: req.task,
        mode,
        planner: plannerRef,
        confirmCountdownSeconds: countdown,
        signal: controller.signal,
        ...(deciderRef ? { decider: deciderRef } : {}),
        ...(req.maxSteps !== undefined ? { maxSteps: req.maxSteps } : {}),
        ...(req.maxFrames !== undefined ? { maxFrames: req.maxFrames } : {})
      })
      this.framesSentTotal += result.framesSent
      this.framesSkippedTotal += result.framesSkipped
      this.stepsRunTotal += result.steps.length
      this.state =
        engineState ?? (result.ok ? 'done' : controller.signal.aborted ? 'idle' : 'error')
      if (result.ok) {
        this.lastError = undefined
      } else {
        this.lastError = result.error ?? result.summary
      }
      return result
    } catch (error) {
      const message = errorMessage(error)
      this.state = controller.signal.aborted ? 'idle' : 'error'
      this.lastError = message
      return {
        ok: false,
        summary: message,
        steps: [],
        framesSent: 0,
        framesSkipped: 0,
        mode,
        error: message
      }
    } finally {
      if (this.activeEngine === engine) this.activeEngine = null
    }
  }
}

/* ------------------------------------------------------------------ */
/* Singleton wiring                                                    */
/* ------------------------------------------------------------------ */

let singleton: ProceederService | null = null

export function createProceederService(deps: ProceederServiceDeps): ProceederService {
  return new ProceederService(deps)
}

/**
 * Standalone construction with fully-injected ports: the shell (or any
 * standalone host) passes its Windows actuator and provider factories here.
 * This module imports no provider/actuator implementation itself.
 */
export function createStandaloneProceederService(deps: ProceederServiceDeps): ProceederService {
  return new ProceederService(deps)
}

export function initProceederService(service: ProceederService): ProceederService {
  if (singleton && singleton !== service) {
    throw new ProceedError(
      'proceeder/duplicate-init',
      'Proceeder service is already initialized. Refusing a second instance (singleton law).'
    )
  }
  singleton = service
  return service
}

export function getProceederService(): ProceederService {
  if (!singleton) throw proceederNotInitializedError()
  return singleton
}

/** Test/shutdown helper — the only place the singleton is dropped. */
export function resetProceederService(): void {
  singleton?.stop()
  singleton = null
}
