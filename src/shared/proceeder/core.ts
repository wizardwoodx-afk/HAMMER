/**
 * Proceeder shared contracts.
 *
 * One type surface for three consumers, mirroring how SelfImpulse keeps
 * `src/shared/*` free of Electron/Node imports: the standalone shell, the
 * desktop app (`src/shared/proceeder/core.ts` in SelfImpulse), and tests.
 * Nothing here imports `electron`, `node:*`, or React.
 */

export type ProceedMode = 'dry-run' | 'background' | 'drive' | 'guide'

export const PROCEED_MODES: readonly ProceedMode[] = [
  'dry-run',
  'background',
  'drive',
  'guide'
]

export interface ProceedModelRef {
  /** `<provider>:<model>` — e.g. `acme:chat-1`, `local:small-model`, `demo:scripted`. */
  provider: string
  model: string
}

export function parseModelRef(ref: string): ProceedModelRef {
  const idx = ref.indexOf(':')
  if (idx <= 0 || idx === ref.length - 1) {
    throw new Error(`Invalid model reference "${ref}" — expected "<provider>:<model>".`)
  }
  return { provider: ref.slice(0, idx).toLowerCase(), model: ref.slice(idx + 1) }
}

/* ------------------------------------------------------------------ */
/* Screen                            */
/* ------------------------------------------------------------------ */

export interface ScreenFrame {
  id: string
  width: number
  height: number
  /** PNG bytes of the full virtual desktop at capture time. */
  png: Uint8Array
  /** Deterministic content hash (hex sha256 of sampled blocks + dimensions). */
  hash: string
  takenAt: number
}

export interface DesktopWindow {
  title: string
  pid: number
  x: number
  y: number
  w: number
  h: number
}

/** Axis-aligned rectangle in virtual-screen (physical pixel) coordinates. */
export interface MaskRect {
  x: number
  y: number
  w: number
  h: number
}

export interface DesktopElementBounds {
  x: number
  y: number
  w: number
  h: number
}

/**
 * One UIA-grounded desktop element, addressed by the short-lived `ref`
 * (`e0`, `e1`, … by order from the last `elements()` call). `title` is the
 * element Name, `controlType` its UIA control type (e.g. `Button`), `role`
 * the same value in browser-snapshot vocabulary, and `automationId` the UIA
 * ClassNameOrAutomationId (ClassName, falling back to AutomationId).
 */
export interface DesktopElement {
  ref: string
  title: string
  role: string
  automationId: string
  controlType: string
  bounds: DesktopElementBounds
  enabled: boolean
  offscreen: boolean
}

export interface ScreenshotOptions {
  /** Rectangles to paint black over the capture, in virtual-screen coords. */
  maskRects?: MaskRect[]
}

/* ------------------------------------------------------------------ */
/* Commands (planner line protocol, parsed exactly once)              */
/* ------------------------------------------------------------------ */

export type ProceedCommand =
  | { kind: 'click'; x: number; y: number; button: 'left' | 'right'; count: number }
  | { kind: 'clickRef'; ref: string }
  | { kind: 'fillRef'; ref: string; text: string }
  | { kind: 'type'; text: string }
  | { kind: 'hotkey'; keys: string[] }
  | { kind: 'scroll'; direction: 'up' | 'down' | 'left' | 'right'; amount: number }
  | { kind: 'drag'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'move'; x: number; y: number }
  | { kind: 'focus'; title: string }
  | { kind: 'screenshot' }
  | { kind: 'ask'; question: string }
  | { kind: 'done'; summary: string }

/* ------------------------------------------------------------------ */
/* Ports (injected; SelfImpulse wiring supplies its singletons here)  */
/* ------------------------------------------------------------------ */

export interface ActuatorPort {
  screenshot(opts?: ScreenshotOptions): Promise<ScreenFrame>
  windows(): Promise<DesktopWindow[]>
  focusWindow(title: string): Promise<void>
  click(x: number, y: number, opts?: { button?: 'left' | 'right'; count?: number }): Promise<void>
  type(text: string): Promise<void>
  hotkey(keys: string[]): Promise<void>
  scroll(direction: 'up' | 'down' | 'left' | 'right', amount: number): Promise<void>
  drag(x1: number, y1: number, x2: number, y2: number): Promise<void>
  movePointer(x: number, y: number): Promise<void>
  /** Current pointer position, when the platform can report it (background restore). */
  pointerPosition?(): Promise<{ x: number; y: number } | null>
  /**
   * Background (non-pointer) activation by visible element name via Windows
   * UI Automation. Returns false when no invokable element matched — the
   * engine then falls back to pointer actuation and labels the step honestly.
   */
  invokeByName?(name: string): Promise<boolean>
  /**
   * Enumerate UIA elements (optionally scoped to a window title), assigning
   * `ref`s (`e0`…) in order. Optional: actuators without UIA grounding omit
   * it and the engine fails `clickRef`/`fillRef` honestly instead of faking.
   */
  elements?(windowTitle?: string): Promise<DesktopElement[]>
  /**
   * Activate the element last enumerated under `ref` (re-found fresh by
   * name+control type at act time) without moving the pointer. Returns
   * false when the ref is unknown or the element exposes no invoke/default
   * action — the engine then stops with `actuator-failed`, never a pixel
   * fallback.
   */
  invokeByRef?(ref: string): Promise<boolean>
  /**
   * Set the value of the element last enumerated under `ref` in the
   * background (UIA ValuePattern, no focus steal). Returns false when the
   * ref is unknown or the element has no settable value pattern.
   */
  fillByRef?(ref: string, text: string): Promise<boolean>
}

export interface PlannerRequest {
  task: string
  mode: ProceedMode
  frame?: ScreenFrame
  signal: AbortSignal
  /** Prior step summaries for streaming follow-up turns. */
  history?: string[]
  /**
   * Desktop accessibility elements enumerated for this turn (refs e0..),
   * when the actuator supports it. CLICK_REF/FILL_REF address these;
   * absent means pixel-coordinate grounding only.
   */
  elements?: DesktopElement[]
}

export interface PlannerProvider {
  readonly id: string
  /** Raw streamed planner text; the engine parses completed lines as they land. */
  plan(req: PlannerRequest): AsyncIterable<string>
}

export interface DeciderPort {
  /** Fail-closed contract: implementations throw on provider failure. */
  judge(question: string, frame?: ScreenFrame, signal?: AbortSignal): Promise<boolean>
}

export interface SpeechToTextPort {
  readonly id: string
  transcribe(audio: Uint8Array, opts: { mimeType: string; signal?: AbortSignal }): Promise<{ text: string; language?: string }>
}

export interface TextToSpeechPort {
  readonly id: string
  speak(text: string, opts?: { signal?: AbortSignal }): Promise<void>
}

/** Key resolution without ever exposing values to renderer/journal/status. */
export interface SecretResolver {
  resolve(name: string): Promise<string | null>
}

export type ConfirmKind = 'send' | 'delete' | 'pay' | 'password' | 'credential' | 'irreversible'

export interface ConfirmRequest {
  kind: ConfirmKind
  /** Human-readable, secret-free description of the exact action. */
  summary: string
  /** Seconds the user has before the default (deny) applies. */
  countdownSeconds: number
}

export interface ConfirmerPort {
  confirm(req: ConfirmRequest): Promise<boolean>
}

/** Human-takeover / kill-switch gate checked before every effectful command. */
export interface BlockerPort {
  blockReason(): string | null
}

/* ------------------------------------------------------------------ */
/* Engine events + run record                                          */
/* ------------------------------------------------------------------ */

export type ProceedRunState = 'idle' | 'listening' | 'thinking' | 'working' | 'paused' | 'done' | 'error'

export type ProceedEvent =
  | { type: 'state'; state: ProceedRunState }
  | { type: 'transcript'; text: string; final: boolean }
  | { type: 'frame'; frameId: string; sent: boolean }
  | { type: 'command'; command: ProceedCommand; raw: string }
  | { type: 'step'; index: number; label: string; status: 'started' | 'done' | 'skipped' | 'blocked' | 'error'; detail?: string }
  | { type: 'confirm'; kind: ConfirmKind; summary: string; approved: boolean }
  | { type: 'highlight'; x: number; y: number; label: string }
  | { type: 'speak'; text: string }
  | { type: 'done'; summary: string }
  | { type: 'error'; message: string }

export interface ProceedRunRequest {
  task: string
  mode?: ProceedMode
  /** Provider refs, `<provider>:<model>`. */
  planner: string
  decider?: string
  maxSteps?: number
  maxFrames?: number
  /** Confirm countdown for gated actions; 0 = wait indefinitely for an answer. */
  confirmCountdownSeconds?: number
  signal?: AbortSignal
}

export interface ProceedStepRecord {
  index: number
  command: ProceedCommand | null
  raw: string
  label: string
  outcome: 'done' | 'skipped' | 'blocked' | 'error'
  detail?: string
  at: number
}

export interface ProceedRunResult {
  ok: boolean
  summary: string
  steps: ProceedStepRecord[]
  framesSent: number
  framesSkipped: number
  mode: ProceedMode
  error?: string
}

/* ------------------------------------------------------------------ */
/* Typed errors                                                        */
/* ------------------------------------------------------------------ */

export class ProceedError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ProceedError'
    this.code = code
  }
}

export function proceedError(code: string, message: string): ProceedError {
  return new ProceedError(code, message)
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || /aborted/i.test(error.message))
}
