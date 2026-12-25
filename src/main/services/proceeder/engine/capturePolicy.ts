/**
 * CapturePolicy — the Part B frame privacy contract.
 *
 * Decides, before any screenshot leaves the actuator, whether the foreground
 * surface may be captured at all, and which rectangles must be masked:
 *
 * - Sensitivity port (injected, async allowed) classifies by
 *   `{title, providerRef}`: `'block'` => `block-sensitive`, `'local-only'` =>
 *   capture that must stay on this machine, `'allow'` => fall through to the
 *   pattern checks (an `allow` never overrides an excluded title/process).
 * - Excluded title/process patterns are case-insensitive regexes; plain words
 *   therefore act as substring patterns (escape literals, e.g. `bank\\s+\\(main\\)`).
 *   Invalid regexes (or empty patterns) fail fast at construction with a typed
 *   `ProceedError('privacy/bad-config')`.
 * - Anything excluded/blocked is fail-closed: the actuator decorator throws
 *   `ProceedError('privacy/excluded')` and the engine stops — no frame is
 *   captured from a sensitive surface.
 *
 * `MaskRect` is the canonical type from `src/shared/proceeder/core.ts`
 * (Part A; shape `{x, y, w, h}`, same as `DesktopWindow`) and is re-exported
 * here so engine-layer consumers import it from one place. It was originally
 * drafted as a local compatible type while Part A was in flight; the shapes
 * matched exactly, so no reconciliation mapping is needed.
 *
 * Ledger integration: {@link wrapActuatorWithPolicy} accepts a
 * {@link FrameLedger}; blocked attempts append a decision-only entry
 * (`frameHash: ''`) and successful captures append one entry per frame via
 * `ledger.recordFrame`. Ledger write failures on the capture path propagate
 * (fail-closed: an unaudited frame never reaches the planner); on the blocked
 * path the `privacy/excluded` throw always wins.
 */
import {
  ProceedError,
  type ActuatorPort,
  type DesktopWindow,
  type MaskRect,
  type ScreenFrame
} from '@shared/proceeder/core'
import { LOCAL_ONLY_DESTINATION, type FrameLedger } from './frameLedger'

export type { MaskRect } from '@shared/proceeder/core'

/* ------------------------------------------------------------------ */
/* Policy config + decision                                            */
/* ------------------------------------------------------------------ */

export type SensitivityVerdict = 'allow' | 'local-only' | 'block'

export type SensitivityPort = (
  meta: { title?: string; providerRef?: string }
) => SensitivityVerdict | Promise<SensitivityVerdict>

export interface CapturePolicyConfig {
  /**
   * Case-insensitive regex patterns matched against the foreground window
   * title. Plain words act as substrings. Replaces (does not extend)
   * {@link DEFAULT_EXCLUDED_TITLES} when provided — pass `[]` to exclude no
   * titles by pattern.
   */
  excludeTitlePatterns?: string[]
  /** Case-insensitive regex patterns matched against the foreground process name. Default: none. */
  excludeProcessNames?: string[]
  /** Optional injected sensitivity classifier; see module note for precedence. */
  sensitivity?: SensitivityPort
}

export interface CapturePolicyDeps {
  /**
   * Fallback foreground source for `decide()` calls that carry no explicit
   * `foregroundTitle`: the first returned window is treated as foreground.
   */
  windowsOf?: () => Promise<DesktopWindow[]>
}

export interface CapturePolicyInput {
  foregroundTitle?: string
  processName?: string
  providerRef?: string
}

/**
 * `capture.destination` is `'local-only'` when the sensitivity port said
 * `local-only`, else the `providerRef` the frame may be sent to, else
 * undefined (caller resolves its own default; the ledger defaults to
 * `'local-only'`).
 */
export type CaptureDecision =
  | { action: 'capture'; maskRects: MaskRect[]; destination?: string }
  | { action: 'exclude'; reason: string }
  | { action: 'block-sensitive'; reason: string }

/**
 * Default excluded foreground-title patterns (substring patterns, matched
 * case-insensitively). Used unless `excludeTitlePatterns` is provided.
 */
export const DEFAULT_EXCLUDED_TITLES: readonly string[] = [
  'password manager',
  'keepass',
  '1password',
  'bitwarden',
  'lastpass',
  'bank'
]

interface CompiledPattern {
  raw: string
  regex: RegExp
}

function compilePatterns(patterns: readonly string[], field: string): CompiledPattern[] {
  if (!Array.isArray(patterns)) {
    throw new ProceedError('privacy/bad-config', `CapturePolicy ${field} must be an array of pattern strings.`)
  }
  return patterns.map((pattern) => {
    if (typeof pattern !== 'string' || pattern.trim() === '') {
      throw new ProceedError(
        'privacy/bad-config',
        `CapturePolicy ${field} pattern must be a non-empty string, got ${JSON.stringify(pattern)}.`
      )
    }
    try {
      // No 'g' flag: RegExp.test stays stateless across decide() calls.
      return { raw: pattern, regex: new RegExp(pattern, 'i') }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new ProceedError('privacy/bad-config', `Invalid CapturePolicy ${field} pattern "${pattern}": ${message}`)
    }
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class CapturePolicy {
  private readonly titlePatterns: CompiledPattern[]
  private readonly processPatterns: CompiledPattern[]
  private readonly sensitivity?: SensitivityPort
  private readonly windowsOf?: () => Promise<DesktopWindow[]>

  constructor(config: CapturePolicyConfig = {}, deps?: CapturePolicyDeps) {
    const titleRaw = config.excludeTitlePatterns ?? [...DEFAULT_EXCLUDED_TITLES]
    const processRaw = config.excludeProcessNames ?? []
    // Validate eagerly: a bad pattern must fail at construction, never mid-run.
    this.titlePatterns = compilePatterns(titleRaw, 'excludeTitlePatterns')
    this.processPatterns = compilePatterns(processRaw, 'excludeProcessNames')
    this.sensitivity = config.sensitivity
    this.windowsOf = deps?.windowsOf
  }

  /** Raw title patterns in effect (config values, never secrets). */
  get excludedTitlePatterns(): string[] {
    return this.titlePatterns.map((p) => p.raw)
  }

  /** Raw process patterns in effect (config values, never secrets). */
  get excludedProcessNames(): string[] {
    return this.processPatterns.map((p) => p.raw)
  }

  async decide(input: CapturePolicyInput = {}): Promise<CaptureDecision> {
    let { foregroundTitle } = input
    const { processName, providerRef } = input

    // Foreground fallback: first window reported by windowsOf() is foreground.
    if (foregroundTitle === undefined && this.windowsOf) {
      try {
        const windows = await this.windowsOf()
        foregroundTitle = windows[0]?.title
      } catch (error) {
        return {
          action: 'block-sensitive',
          reason: `could not determine foreground window (fail-closed): ${errorMessage(error)}`
        }
      }
    }

    if (this.sensitivity) {
      let verdict: SensitivityVerdict
      try {
        verdict = await this.sensitivity({ title: foregroundTitle, providerRef })
      } catch (error) {
        return {
          action: 'block-sensitive',
          reason: `sensitivity port failed (fail-closed): ${errorMessage(error)}`
        }
      }
      if (verdict === 'block') {
        return { action: 'block-sensitive', reason: 'sensitivity port classified this surface as block' }
      }
      if (verdict === 'local-only') {
        return { action: 'capture', maskRects: [], destination: LOCAL_ONLY_DESTINATION }
      }
      if (verdict !== 'allow') {
        return {
          action: 'block-sensitive',
          reason: `sensitivity port returned an unknown verdict (fail-closed): ${JSON.stringify(verdict)}`
        }
      }
      // 'allow' falls through: pattern exclusions below still apply.
    }

    if (foregroundTitle) {
      for (const pattern of this.titlePatterns) {
        if (pattern.regex.test(foregroundTitle)) {
          return { action: 'exclude', reason: `foreground title matched excluded pattern "${pattern.raw}"` }
        }
      }
    }

    if (processName) {
      for (const pattern of this.processPatterns) {
        if (pattern.regex.test(processName)) {
          return { action: 'exclude', reason: `process name matched excluded pattern "${pattern.raw}"` }
        }
      }
    }

    return {
      action: 'capture',
      maskRects: [],
      ...(providerRef ? { destination: providerRef } : {})
    }
  }
}

/* ------------------------------------------------------------------ */
/* Masking helpers                                                     */
/* ------------------------------------------------------------------ */

/** Minimal bounds shape accepted from UIA-style elements (either naming). */
export interface ElementBounds {
  x: number
  y: number
  w?: number
  h?: number
  width?: number
  height?: number
}

/**
 * DesktopElement-like input for {@link maskRectsForTextInputs}. Core
 * `DesktopElement` (Part A) satisfies this structurally via `title` (its
 * Name field); plain `{controlType, name, bounds}` literals work too.
 */
export interface DesktopElementLike {
  controlType?: string
  name?: string
  /** Core DesktopElement's Name field, accepted as an alias for `name`. */
  title?: string
  automationId?: string
  bounds?: ElementBounds | null
}

// `pin` is matched as a word / pin-code compound only, so "shipping" and
// "spin" never mask. The other keywords are substring-matched (over-masking
// a "cardinal" field is fail-safe; under-masking a password field is not).
const SENSITIVE_SUBSTRING = /(password|passwd|passcode|secret|otp|card)/
const SENSITIVE_PIN = /(^|[^a-z])pin([^a-z]|$)|pin(code|number|input|entry)/

/** True when an element's name/control type indicates secret entry. Pure. */
export function isSensitiveTextInput(element: DesktopElementLike): boolean {
  const haystack =
    `${element.controlType ?? ''} ${element.name ?? ''} ${element.title ?? ''} ${element.automationId ?? ''}`.toLowerCase()
  return SENSITIVE_SUBSTRING.test(haystack) || SENSITIVE_PIN.test(haystack)
}

/**
 * Rects to mask for password/secret text inputs among `elements`. Pure:
 * elements without a usable (positive-size, finite) bounds are skipped, and
 * returned rects are fresh `{x, y, w, h}` objects (bounds `width`/`height`
 * are normalized to `w`/`h`).
 */
export function maskRectsForTextInputs(elements: readonly DesktopElementLike[]): MaskRect[] {
  const rects: MaskRect[] = []
  for (const element of elements) {
    if (!isSensitiveTextInput(element)) continue
    const bounds = element.bounds
    if (!bounds) continue
    const w = bounds.w ?? bounds.width ?? 0
    const h = bounds.h ?? bounds.height ?? 0
    if (!Number.isFinite(bounds.x) || !Number.isFinite(bounds.y) || !Number.isFinite(w) || !Number.isFinite(h)) {
      continue
    }
    if (w <= 0 || h <= 0) continue
    rects.push({ x: bounds.x, y: bounds.y, w, h })
  }
  return rects
}

/* ------------------------------------------------------------------ */
/* Ledger helper                                                       */
/* ------------------------------------------------------------------ */

export interface RecordAndDecideInput extends CapturePolicyInput {
  /** Frame already captured (its hash is recomputed by the ledger); omit for a pre-capture decision entry. */
  frame?: ScreenFrame
  /** Extra rects to merge into a capture decision's `maskRects` result. */
  maskRects?: MaskRect[]
  /** Explicit ledger destination; overrides `providerRef`/decision destination. */
  destination?: string
  titlePresent?: boolean
}

/**
 * Decide via `policy` and (when a ledger is given) append exactly one ledger
 * entry for the attempt: with `frame` the entry carries its hash/dimensions,
 * without one it is a decision-only entry (`frameHash: ''`). Never throws for
 * an exclude/block decision — returns it so callers can choose to throw.
 * Errors from the sensitivity port are already folded into a
 * `block-sensitive` decision by {@link CapturePolicy.decide}; ledger write
 * failures propagate.
 */
export async function recordAndDecide(
  policy: CapturePolicy,
  ledger: FrameLedger | undefined,
  input: RecordAndDecideInput = {}
): Promise<CaptureDecision> {
  const decision = await policy.decide(input)
  const maskRects =
    decision.action === 'capture' ? [...decision.maskRects, ...(input.maskRects ?? [])] : []
  const result: CaptureDecision =
    decision.action === 'capture' ? { ...decision, maskRects } : decision

  if (ledger) {
    const destination =
      input.destination ??
      (decision.action === 'capture' ? decision.destination : undefined) ??
      input.providerRef ??
      LOCAL_ONLY_DESTINATION
    const titlePresent = input.titlePresent ?? Boolean(input.foregroundTitle)
    if (input.frame) {
      await ledger.recordFrame(input.frame, {
        destination,
        decision: decision.action,
        titlePresent,
        maskCount: result.action === 'capture' ? result.maskRects.length : 0
      })
    } else {
      await ledger.append({
        frameHash: '',
        width: 0,
        height: 0,
        bytes: 0,
        destination,
        decision: decision.action,
        titlePresent,
        ...(result.action === 'capture' && result.maskRects.length > 0 ? { maskCount: result.maskRects.length } : {})
      })
    }
  }
  return result
}

/* ------------------------------------------------------------------ */
/* Actuator decorator                                                  */
/* ------------------------------------------------------------------ */

export type MaybeAsync<T> = T | Promise<T>

export interface WrapActuatorWithPolicyOptions {
  /**
   * Foreground-title source. When omitted, the decorator falls back to
   * `actuator.windows()[0]?.title` (first window = foreground).
   */
  foregroundTitle?: string | (() => MaybeAsync<string | undefined>)
  processName?: string | (() => MaybeAsync<string | undefined>)
  providerRef?: string | (() => MaybeAsync<string | undefined>)
  /** Rects passed to the underlying screenshot on capture (merged with the decision's rects). */
  maskRects?: MaskRect[] | (() => MaybeAsync<MaskRect[]>)
  /** Convenience: rects are derived with {@link maskRectsForTextInputs} when `maskRects` is not given. */
  elements?: readonly DesktopElementLike[] | (() => MaybeAsync<readonly DesktopElementLike[]>)
  /** Explicit ledger destination; overrides decision destination / `providerRef`. */
  destination?: string
  ledger?: FrameLedger
}

async function resolveMaybe<T>(
  value: T | (() => MaybeAsync<T>) | undefined
): Promise<T | undefined> {
  if (value === undefined) return undefined
  return typeof value === 'function' ? await (value as () => MaybeAsync<T>)() : value
}

function isFrameLedger(value: unknown): value is FrameLedger {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { append?: unknown }).append === 'function' &&
    typeof (value as { recordFrame?: unknown }).recordFrame === 'function'
  )
}

/**
 * Decorator: every `screenshot()` first runs the capture policy against the
 * foreground (see options). Exclude/block-sensitive throws
 * `ProceedError('privacy/excluded', reason)` fail-closed (engine stops);
 * capture forwards `{maskRects}` to the underlying actuator (actuators that
 * ignore the option are unaffected). All other methods pass through, and the
 * optional `pointerPosition`/`invokeByName` surface exists only when the
 * underlying actuator provides it.
 */
export function wrapActuatorWithPolicy(
  actuator: ActuatorPort,
  policy: CapturePolicy,
  ledger?: FrameLedger,
  opts?: WrapActuatorWithPolicyOptions
): ActuatorPort
export function wrapActuatorWithPolicy(
  actuator: ActuatorPort,
  policy: CapturePolicy,
  opts?: WrapActuatorWithPolicyOptions
): ActuatorPort
export function wrapActuatorWithPolicy(
  actuator: ActuatorPort,
  policy: CapturePolicy,
  ledgerOrOpts?: FrameLedger | WrapActuatorWithPolicyOptions,
  maybeOpts?: WrapActuatorWithPolicyOptions
): ActuatorPort {
  const opts: WrapActuatorWithPolicyOptions = isFrameLedger(ledgerOrOpts)
    ? { ...(maybeOpts ?? {}), ledger: ledgerOrOpts }
    : { ...(ledgerOrOpts ?? {}), ...(maybeOpts ?? {}) }
  const ledger = opts.ledger

  async function appendDecisionOnly(decision: CaptureDecision, destination: string, titlePresent: boolean): Promise<void> {
    if (!ledger) return
    try {
      await ledger.append({
        frameHash: '',
        width: 0,
        height: 0,
        bytes: 0,
        destination,
        decision: decision.action,
        titlePresent
      })
    } catch {
      // The privacy/excluded throw below is the contract; it must not be
      // masked by an audit-write failure on the blocked path.
    }
  }

  const decorated: ActuatorPort = {
    async screenshot(): Promise<ScreenFrame> {
      // 1. Resolve foreground (fail-closed if it cannot be determined).
      let foregroundTitle: string | undefined
      try {
        foregroundTitle =
          (await resolveMaybe(opts.foregroundTitle)) ??
          (opts.foregroundTitle === undefined ? (await actuator.windows())[0]?.title : undefined)
      } catch (error) {
        throw new ProceedError(
          'privacy/unavailable',
          `could not determine foreground window (fail-closed): ${errorMessage(error)}`
        )
      }

      let processName: string | undefined
      let providerRef: string | undefined
      try {
        processName = await resolveMaybe(opts.processName)
        providerRef = await resolveMaybe(opts.providerRef)
      } catch (error) {
        throw new ProceedError(
          'privacy/unavailable',
          `could not resolve capture metadata (fail-closed): ${errorMessage(error)}`
        )
      }

      // 2. Decide before capturing anything.
      const decision = await policy.decide({ foregroundTitle, processName, providerRef })
      const titlePresent = Boolean(foregroundTitle)
      const destination =
        opts.destination ??
        (decision.action === 'capture' ? decision.destination : undefined) ??
        providerRef ??
        LOCAL_ONLY_DESTINATION

      if (decision.action !== 'capture') {
        await appendDecisionOnly(decision, destination, titlePresent)
        throw new ProceedError('privacy/excluded', decision.reason)
      }

      // 3. Resolve mask rects only for surfaces we are allowed to capture.
      let extraRects: MaskRect[] = []
      if (opts.maskRects !== undefined) {
        extraRects = (await resolveMaybe(opts.maskRects)) ?? []
      } else if (opts.elements !== undefined) {
        const elements = (await resolveMaybe(opts.elements)) ?? []
        extraRects = maskRectsForTextInputs(elements)
      }
      const maskRects: MaskRect[] = [...decision.maskRects, ...extraRects]

      // 4. Capture. `ScreenshotOptions.maskRects` is part of ActuatorPort
      // (core.ts); actuators/fakes that ignore the option are unaffected.
      const frame = await actuator.screenshot({ maskRects })

      // 5. Audit. A ledger failure aborts the capture (fail-closed) so an
      // unaudited frame never reaches the planner.
      if (ledger) {
        await ledger.recordFrame(frame, {
          destination,
          decision: decision.action,
          titlePresent,
          maskCount: maskRects.length
        })
      }
      return frame
    },

    windows: () => actuator.windows(),
    focusWindow: (title) => actuator.focusWindow(title),
    click: (x, y, clickOpts) => actuator.click(x, y, clickOpts),
    type: (text) => actuator.type(text),
    hotkey: (keys) => actuator.hotkey(keys),
    scroll: (direction, amount) => actuator.scroll(direction, amount),
    drag: (x1, y1, x2, y2) => actuator.drag(x1, y1, x2, y2),
    movePointer: (x, y) => actuator.movePointer(x, y)
  }

  // Optional surface mirrors the underlying actuator exactly.
  if (typeof actuator.pointerPosition === 'function') {
    decorated.pointerPosition = () => actuator.pointerPosition?.() ?? Promise.resolve(null)
  }
  if (typeof actuator.invokeByName === 'function') {
    decorated.invokeByName = (name) => actuator.invokeByName?.(name) ?? Promise.resolve(false)
  }
  if (typeof actuator.elements === 'function') {
    decorated.elements = (windowTitle) => actuator.elements?.(windowTitle) ?? Promise.resolve([])
  }
  if (typeof actuator.invokeByRef === 'function') {
    decorated.invokeByRef = (ref) => actuator.invokeByRef?.(ref) ?? Promise.resolve(false)
  }
  if (typeof actuator.fillByRef === 'function') {
    decorated.fillByRef = (ref, text) => actuator.fillByRef?.(ref, text) ?? Promise.resolve(false)
  }

  return decorated
}

/* ------------------------------------------------------------------ */
/* Service wiring helper                                               */
/* ------------------------------------------------------------------ */

export interface ApplyPrivacyOptions extends WrapActuatorWithPolicyOptions {
  /** Build a policy from config when `policy` is not given. */
  config?: CapturePolicyConfig
  /** Pre-built policy; takes precedence over `config`. */
  policy?: CapturePolicy
  /** Deps for a config-built policy (e.g. `windowsOf`). */
  policyDeps?: CapturePolicyDeps
}

/**
 * Wrap `holder.actuator` in place with the capture policy and return the
 * wrapped actuator + policy. `holder` is any mutable object carrying an
 * `actuator` field — in `proceeder.ts` that is the service deps object, so
 * the service's `observe()` and engine runs both pick up the decorator (they
 * read `deps.actuator` at call time). Call before constructing the service,
 * or any time before the first run/observe.
 *
 * This helper deliberately depends only on structural `ActuatorPort` types:
 * the import stays in the engine layer and never pulls the service in.
 */
export function applyPrivacyToService<T extends { actuator: ActuatorPort }>(
  holder: T,
  opts: ApplyPrivacyOptions = {}
): { actuator: ActuatorPort; policy: CapturePolicy } {
  const policy = opts.policy ?? new CapturePolicy(opts.config ?? {}, opts.policyDeps)
  const { config: _config, policy: _policy, policyDeps: _policyDeps, ...wrapOpts } = opts
  const actuator = wrapActuatorWithPolicy(holder.actuator, policy, wrapOpts)
  holder.actuator = actuator
  return { actuator, policy }
}
