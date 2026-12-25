/**
 * Renderer-side Proceeder bridge contract.
 *
 * In SelfImpulse this object is exposed by preload as
 * `window.selfimpulse.proceeder`; the standalone shell preload exposes the
 * same shape. Components receive it as a prop so they can render and be
 * tested without Electron. This module must not import React.
 */
import type {
  ConfirmRequest,
  DesktopWindow,
  ProceedEvent,
  ProceedMode,
  ProceedRunRequest,
  ProceedRunResult,
  ProceedRunState
} from '@shared/proceeder/core'
import { PROCEED_MODES } from '@shared/proceeder/core'
import type {
  BrowserActRequest,
  BrowserSearchRequest,
  BrowserSearchResultPage,
  BrowserSnapshot
} from '@shared/proceeder/browser'

export type {
  ConfirmRequest,
  DesktopWindow,
  ProceedEvent,
  ProceedRunRequest,
  ProceedRunResult,
  ProceedRunState
} from '@shared/proceeder/core'

/** Status snapshot returned by the main process. Metadata only, never secrets. */
export interface ProceedStatusLike {
  state: ProceedRunState
  mode: ProceedMode
  plannerRef: string
  framesSent: number
  framesSkipped: number
  stepsRun: number
  journalEntries: number
  /** Secret-free completed-operation counts for the browser tiers. */
  browser: { searches: number; opens: number; acts: number }
  lastError?: string
}

/** One captured frame's identity plus the visible windows (no image bytes). */
export interface ProceedObserveLike {
  frame: { id: string; width: number; height: number; hash: string; takenAt: number }
  windows: DesktopWindow[]
  framePath?: string
}

/**
 * Settings persisted by the main process. `keyRefName` is only the *name* of
 * an environment variable / secret reference to resolve in main — never a
 * secret value. The main-side record stores `confirmCountdownSeconds` and a
 * `keyRefNames` list, so both shapes are accepted and normalised below.
 */
export interface ProceedSettingsLike {
  plannerRef: string
  deciderRef?: string
  mode: ProceedMode
  countdownSeconds: number
  /** Alias of countdownSeconds kept for callers that use the short name. */
  countdown: number
  keyRefName?: string
  /** Full main-side list form of keyRefName (normalised to the first entry). */
  keyRefNames?: string[]
  /** Main-side name for countdownSeconds. */
  confirmCountdownSeconds?: number
  /** Speech-to-text provider ref, e.g. `demo:scripted` or `openai:whisper-1`. */
  sttRef?: string
}

/** Main-side settings names accepted by the service's updateSettings. */
export interface ProceedSettingsPatch {
  mode?: ProceedMode
  plannerRef?: string
  deciderRef?: string
  confirmCountdownSeconds?: number
  keyRefNames?: string[]
  sttRef?: string
}

/** Fallback matches the main-side DEFAULT_PROCEEDER_SETTINGS countdown. */
export const DEFAULT_PROCEED_COUNTDOWN_SECONDS = 15

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function finiteCountdown(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/**
 * Normalise a settings record from any bridge build (the copied UI shape or
 * the main-side persisted shape) into the one shape the Settings form uses.
 * Unknown or malformed fields fall back to safe defaults; it never throws.
 */
export function normalizeProceederSettings(raw: unknown): ProceedSettingsLike {
  const record: Record<string, unknown> =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const modeRaw = typeof record.mode === 'string' ? record.mode : ''
  const mode = (PROCEED_MODES as readonly string[]).includes(modeRaw)
    ? (modeRaw as ProceedMode)
    : 'dry-run'
  const plannerRef = nonEmptyString(record.plannerRef) ?? 'demo:scripted'
  const deciderRef = nonEmptyString(record.deciderRef)
  const countdownSeconds =
    finiteCountdown(record.confirmCountdownSeconds) ??
    finiteCountdown(record.countdownSeconds) ??
    finiteCountdown(record.countdown) ??
    DEFAULT_PROCEED_COUNTDOWN_SECONDS
  const keyRefNames = Array.isArray(record.keyRefNames)
    ? record.keyRefNames.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    : []
  const keyRefName = nonEmptyString(record.keyRefName) ?? keyRefNames[0]
  const sttRef = nonEmptyString(record.sttRef)
  return {
    plannerRef,
    ...(deciderRef ? { deciderRef } : {}),
    mode,
    countdownSeconds,
    countdown: countdownSeconds,
    ...(keyRefName ? { keyRefName } : {}),
    ...(keyRefNames.length > 0 ? { keyRefNames } : {}),
    ...(sttRef ? { sttRef } : {})
  }
}

/**
 * Map the Settings form's values onto the main-side names. Only fields that
 * are actually present in the patch are sent, so a partial save never
 * resets unrelated settings.
 */
export function toProceederSettingsPatch(
  patch: Partial<ProceedSettingsLike>
): ProceedSettingsPatch {
  const out: ProceedSettingsPatch = {}
  if (typeof patch.mode === 'string' && (PROCEED_MODES as readonly string[]).includes(patch.mode)) {
    out.mode = patch.mode
  }
  const plannerRef = nonEmptyString(patch.plannerRef)
  if (plannerRef) out.plannerRef = plannerRef
  // An explicit empty decider ref clears the stored one.
  if (patch.deciderRef !== undefined) out.deciderRef = String(patch.deciderRef).trim()
  const countdown = finiteCountdown(patch.countdownSeconds) ?? finiteCountdown(patch.countdown)
  if (countdown !== undefined) out.confirmCountdownSeconds = Math.floor(countdown)
  if (Array.isArray(patch.keyRefNames)) {
    out.keyRefNames = patch.keyRefNames.filter(
      (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0
    )
  } else {
    const keyRefName = nonEmptyString(patch.keyRefName)
    if (keyRefName) out.keyRefNames = [keyRefName]
  }
  if (patch.sttRef !== undefined) out.sttRef = String(patch.sttRef).trim()
  return out
}

/** One element row in a browser snapshot. All fields are best-effort. */
export interface BrowserElementLike {
  ref?: string
  id?: string
  role?: string
  name?: string
  text?: string
  label?: string
}

/** Snapshot returned by the optional browser bridge methods. */
export interface BrowserSnapshotLike {
  url?: string
  title?: string
  text?: string
  tier?: 'headless' | 'headed' | string
  elements?: BrowserElementLike[]
}

/**
 * One journal (flight-recorder) entry as returned by the optional
 * `getJournal` method. Deliberately loose/tolerant: only `seq`, `at`, and
 * `kind` are guaranteed; every other field is best-effort and may be absent
 * depending on the entry kind. `command` stays `unknown` because main stores
 * a structured command (or null); the renderer stringifies it for display.
 * Entries are secret-redacted in main before journaling and carry no images.
 */
export interface JournalEntryLike {
  seq: number
  at: number
  kind: string
  label?: string
  outcome?: string
  raw?: string
  command?: unknown
  hash?: string
  prev?: string
  detail?: string
  task?: string
}

/**
 * The preload bridge this app exposes. `onEvent`/`onConfirm`/`answerConfirm`
 * and the settings pair are optional: they exist only when the host wires a
 * matching channel. Every consumer runtime-checks an optional member before
 * calling it.
 */
export interface ProceederBridge {
  run(req: ProceedRunRequest): Promise<ProceedRunResult>
  stop(): Promise<{ stopped: boolean }>
  status(): Promise<ProceedStatusLike>
  observe(input?: { saveDir?: string }): Promise<ProceedObserveLike>
  transcribe(audioBase64: string, mimeType: string): Promise<string>
  speak(text: string): Promise<{ ok: true }>
  setMode(mode: ProceedMode): Promise<ProceedStatusLike | unknown>
  onEvent?(cb: (e: ProceedEvent) => void): () => void
  onConfirm?(cb: (req: ConfirmRequest & { id: string }) => void): () => void
  answerConfirm?(id: string, approved: boolean): Promise<void>
  getSettings?(): Promise<ProceedSettingsLike>
  setSettings?(patch: Partial<ProceedSettingsLike>): Promise<ProceedSettingsLike>
  /**
   * Optional journal replay surface, present only when main/preload wire the
   * `proceeder:get-journal` IPC channel. Renderer code must runtime-check
   * this method before calling it. Resolves oldest-first, capped at the
   * latest `limit` entries when a limit is supplied.
   */
  getJournal?(limit?: number): Promise<JournalEntryLike[]>
  /**
   * Optional browser surface, present only when the browser tier is wired in
   * preload. Renderer code must runtime-check these.
   */
  browserSearch?(req: BrowserSearchRequest): Promise<BrowserSearchResultPage>
  browserOpen?(url: string, interactive?: boolean): Promise<BrowserSnapshot>
  browserAct?(req: BrowserActRequest): Promise<BrowserSnapshot>
  /** Optional headed-tier auth probe (false when unwired/unknown). */
  browserVerifyAuth?(marker: string): Promise<boolean>
  /**
   * Optional chunk-streamed voice session (partials while speaking).
   * Runtime-check before calling; falls back to one-shot `transcribe`.
   */
  voiceStart?(): Promise<void>
  voicePushChunk?(audioBase64: string): Promise<void>
  voiceStopAndTranscribe?(): Promise<string>
  voiceCancel?(): Promise<void>
}

/**
 * Reads the preload bridge from `window.selfimpulse.proceeder`.
 * Returns `null` when the app is running outside Electron (plain browser
 * preview), so callers can show an honest "bridge unavailable" state.
 */
export function getProceederBridge(): ProceederBridge | null {
  const scope = globalThis as {
    window?: { selfimpulse?: { proceeder?: unknown } }
  }
  const candidate = scope.window?.selfimpulse?.proceeder as
    | ProceederBridge
    | undefined
  if (!candidate || typeof candidate.run !== 'function') return null
  return candidate
}
