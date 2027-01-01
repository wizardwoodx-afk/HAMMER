/**
 * SelfImpulse — Dynamic Island payload validators.
 *
 * The boundary guard: every payload an app passes into the island is
 * validated before it reaches a renderer. The engine is deliberately
 * payload-agnostic (scheduling reads only first-class descriptor
 * fields), which means renderers trust their payloads — and renderers
 * must never crash on a hand-rolled payload from app code.
 *
 * Every validator is a pure predicate + a human-readable message
 * list, no schema library dependency, tree-shakeable per kind. The
 * `validateIslandPayload` entry point dispatches by kind; unknown
 * kinds fail closed.
 */

import type { ActivityKind, ActivityPayloadMap } from './types'

/** The result of validating one payload. */
export interface ValidationResult {
  valid: boolean
  /** Field-level problems, human readable. */
  errors: readonly string[]
}

/** A passing result (shared constant — results are read-only). */
export const OK: ValidationResult = { valid: true, errors: [] }

/** Build a failing result. */
export function fail(...errors: string[]): ValidationResult {
  return { valid: false, errors }
}

/* --------------------------------------------------------- helpers ---- */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Check a finite number field exists. */
function requireNumber(payload: Record<string, unknown>, field: string, min = -Infinity, max = Infinity): string[] {
  const v = num(payload[field])
  if (v === undefined) return [`${field} must be a finite number`]
  if (v < min) return [`${field} must be ≥ ${min}`]
  if (v > max) return [`${field} must be ≤ ${max}`]
  return []
}

/** Check a non-empty string field. */
function requireString(payload: Record<string, unknown>, field: string): string[] {
  const v = payload[field]
  if (typeof v !== 'string' || v.trim().length === 0) return [`${field} must be a non-empty string`]
  return []
}

/** Check an enum field against allowed values. */
function requireEnum<T extends string>(payload: Record<string, unknown>, field: string, allowed: readonly T[]): string[] {
  const v = payload[field]
  if (typeof v !== 'string' || !allowed.includes(v as T)) {
    return [`${field} must be one of: ${allowed.join(', ')}`]
  }
  return []
}

/** Check a 0..1 fraction. */
function requireFraction(payload: Record<string, unknown>, field: string): string[] {
  return requireNumber(payload, field, 0, 1)
}

/** Check a boolean field. */
function requireBoolean(payload: Record<string, unknown>, field: string): string[] {
  if (typeof payload[field] !== 'boolean') return [`${field} must be a boolean`]
  return []
}

/** Check an optional field with a predicate. */
function optional(payload: Record<string, unknown>, field: string, check: (value: unknown) => boolean, message: string): string[] {
  if (payload[field] === undefined) return []
  return check(payload[field]) ? [] : [message]
}

/* ------------------------------------------------------ validators ---- */

function validateCall(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'caller'),
    ...requireString(payload, 'service'),
    ...requireEnum(payload, 'status', ['dialing', 'ringing', 'active', 'ended', 'failed']),
    ...requireNumber(payload, 'elapsedSeconds', 0),
    ...requireBoolean(payload, 'muted'),
    ...requireBoolean(payload, 'video'),
    ...optional(payload, 'participants', (v): boolean => num(v) !== undefined && (num(v) as number) >= 1, 'participants must be a number ≥ 1')
  ]
}

function validateAudio(payload: Record<string, unknown>): string[] {
  const errors = [
    ...requireString(payload, 'track'),
    ...requireString(payload, 'artist'),
    ...requireString(payload, 'source'),
    ...requireBoolean(payload, 'playing'),
    ...requireNumber(payload, 'positionSeconds', 0),
    ...requireNumber(payload, 'durationSeconds', 0),
    ...requireFraction(payload, 'volume')
  ]
  const position = num(payload.positionSeconds)
  const duration = num(payload.durationSeconds)
  if (position !== undefined && duration !== undefined && position > duration) {
    errors.push('positionSeconds cannot exceed durationSeconds')
  }
  return errors
}

function validateTimer(payload: Record<string, unknown>): string[] {
  const errors = [
    ...requireString(payload, 'label'),
    ...requireNumber(payload, 'remainingSeconds', 0),
    ...requireNumber(payload, 'totalSeconds', 0),
    ...requireBoolean(payload, 'running')
  ]
  const remaining = num(payload.remainingSeconds)
  const total = num(payload.totalSeconds)
  if (remaining !== undefined && total !== undefined && remaining > total) {
    errors.push('remainingSeconds cannot exceed totalSeconds')
  }
  return errors
}

function validateStopwatch(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'label'),
    ...requireNumber(payload, 'elapsedSeconds', 0),
    ...requireBoolean(payload, 'running'),
    ...requireNumber(payload, 'laps', 0)
  ]
}

function validateMaps(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'instruction'),
    ...requireNumber(payload, 'distanceMetres', 0),
    ...requireString(payload, 'distanceLabel'),
    ...requireEnum(payload, 'maneuver', [
      'left', 'right', 'slight-left', 'slight-right', 'sharp-left',
      'sharp-right', 'uturn', 'straight', 'merge', 'roundabout',
      'exit-right', 'exit-left', 'arrive'
    ]),
    ...requireString(payload, 'etaLabel'),
    ...requireNumber(payload, 'minutesRemaining', 0),
    ...requireFraction(payload, 'progress'),
    ...requireNumber(payload, 'stepIndex', 0),
    ...requireNumber(payload, 'stepCount', 1)
  ]
}

function validateSports(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'league'),
    ...requireString(payload, 'homeTeam'),
    ...requireString(payload, 'awayTeam'),
    ...requireNumber(payload, 'homeScore', 0),
    ...requireNumber(payload, 'awayScore', 0),
    ...requireString(payload, 'gameClock'),
    ...requireBoolean(payload, 'final'),
    ...requireEnum(payload, 'possession', ['home', 'away', 'none'])
  ]
}

function validateFlight(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'flightNumber'),
    ...requireString(payload, 'origin'),
    ...requireString(payload, 'destination'),
    ...requireEnum(payload, 'status', [
      'scheduled', 'boarding', 'departed', 'enroute', 'landed', 'delayed', 'cancelled'
    ]),
    ...requireFraction(payload, 'progress'),
    ...requireString(payload, 'departureLabel'),
    ...requireString(payload, 'arrivalLabel')
  ]
}

function validateDelivery(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'service'),
    ...requireEnum(payload, 'stage', ['order', 'prep', 'pickup', 'transit', 'arriving', 'delivered']),
    ...requireFraction(payload, 'progress'),
    ...optional(payload, 'etaMinutes', (v): boolean => num(v) !== undefined && (num(v) as number) >= 0, 'etaMinutes must be a number ≥ 0')
  ]
}

function validateRide(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'service'),
    ...requireString(payload, 'driverName'),
    ...requireString(payload, 'carModel'),
    ...requireString(payload, 'plate'),
    ...requireNumber(payload, 'rating', 0, 5),
    ...requireEnum(payload, 'stage', ['matching', 'accepted', 'arriving', 'in-transit', 'completed']),
    ...requireNumber(payload, 'etaMinutes', 0),
    ...requireString(payload, 'fareLabel')
  ]
}

function validateCharging(payload: Record<string, unknown>): string[] {
  return [
    ...requireNumber(payload, 'batteryLevel', 0, 100),
    ...requireEnum(payload, 'state', ['charging', 'full', 'connected-not-charging', 'trickle'])
  ]
}

function validateFaceId(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'purpose'),
    ...requireEnum(payload, 'status', ['scanning', 'authenticated', 'failed', 'locked-out']),
    ...requireFraction(payload, 'scanProgress')
  ]
}

function validateAirDrop(payload: Record<string, unknown>): string[] {
  const errors = [
    ...requireString(payload, 'peer'),
    ...requireNumber(payload, 'fileCount', 1),
    ...requireNumber(payload, 'totalBytes', 0),
    ...requireNumber(payload, 'transferredBytes', 0),
    ...requireEnum(payload, 'state', ['waiting', 'transferring', 'done', 'failed'])
  ]
  const transferred = num(payload.transferredBytes)
  const total = num(payload.totalBytes)
  if (transferred !== undefined && total !== undefined && transferred > total) {
    errors.push('transferredBytes cannot exceed totalBytes')
  }
  return errors
}

function validateApplePay(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'merchant'),
    ...requireString(payload, 'amountLabel'),
    ...requireEnum(payload, 'state', ['holding', 'reading', 'approved', 'declined'])
  ]
}

function validatePrivacy(payload: Record<string, unknown>): string[] {
  const errors = [
    ...requireBoolean(payload, 'camera'),
    ...requireBoolean(payload, 'microphone'),
    ...requireString(payload, 'appName')
  ]
  if (payload.camera === false && payload.microphone === false) {
    errors.push('a privacy indicator needs camera or microphone on')
  }
  return errors
}

function validateRecording(payload: Record<string, unknown>): string[] {
  return [...requireNumber(payload, 'elapsedSeconds', 0)]
}

function validateVoiceMemo(payload: Record<string, unknown>): string[] {
  const errors = [...requireNumber(payload, 'elapsedSeconds', 0)]
  const levels = payload.levels
  if (!Array.isArray(levels)) {
    errors.push('levels must be an array of 0..1 bars')
  } else {
    if (levels.length > 30) errors.push('levels cannot exceed 30 bars')
    for (const level of levels) {
      const n = num(level)
      if (n === undefined || n < 0 || n > 1) {
        errors.push('every level must be a number within 0..1')
        break
      }
    }
  }
  return errors
}

function validateHotspot(payload: Record<string, unknown>): string[] {
  return [
    ...requireNumber(payload, 'clients', 0),
    ...requireString(payload, 'bytesLabel'),
    ...requireEnum(payload, 'via', ['usb', 'wifi', 'bluetooth'])
  ]
}

function validateAirPods(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'model'),
    ...requireNumber(payload, 'leftBattery', 0, 100),
    ...requireNumber(payload, 'rightBattery', 0, 100),
    ...requireNumber(payload, 'caseBattery', 0, 100),
    ...requireBoolean(payload, 'caseCharging'),
    ...requireEnum(payload, 'state', ['connected', 'connecting', 'listening', 'in-case'])
  ]
}

function validateFocus(payload: Record<string, unknown>): string[] {
  return [
    ...requireEnum(payload, 'mode', [
      'do-not-disturb', 'personal', 'work', 'sleep', 'driving',
      'fitness', 'gaming', 'reading', 'mindfulness'
    ]),
    ...requireBoolean(payload, 'enabled')
  ]
}

function validateSilent(payload: Record<string, unknown>): string[] {
  return [
    ...requireBoolean(payload, 'silent'),
    ...requireBoolean(payload, 'vibrate')
  ]
}

function validateFlashlight(payload: Record<string, unknown>): string[] {
  return [
    ...requireBoolean(payload, 'on'),
    ...requireFraction(payload, 'level')
  ]
}

function validateFindMy(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'deviceName'),
    ...requireEnum(payload, 'deviceKind', [
      'iphone', 'ipad', 'mac', 'watch', 'airpods', 'airtag', 'keys', 'wallet'
    ]),
    ...requireFraction(payload, 'locateProgress')
  ]
}

function validateSharePlay(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'appName'),
    ...requireString(payload, 'contentTitle'),
    ...requireNumber(payload, 'participants', 1),
    ...requireNumber(payload, 'elapsedSeconds', 0),
    ...requireEnum(payload, 'syncState', ['in-sync', 'buffering', 'host-rewound'])
  ]
}

function validateWeather(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'alert'),
    ...requireEnum(payload, 'severity', ['advisory', 'watch', 'warning']),
    ...requireString(payload, 'location'),
    ...requireNumber(payload, 'etaMinutes', 0),
    ...requireString(payload, 'temperatureLabel')
  ]
}

function validateTranslate(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'sourcePhrase'),
    ...requireString(payload, 'translatedPhrase'),
    ...requireString(payload, 'sourceLanguage'),
    ...requireString(payload, 'targetLanguage'),
    ...requireEnum(payload, 'state', ['listening', 'translated', 'speaking'])
  ]
}

function validateWalletKey(payload: Record<string, unknown>): string[] {
  return [
    ...requireEnum(payload, 'kind', ['car', 'hotel', 'home', 'office', 'transit']),
    ...requireString(payload, 'device'),
    ...requireEnum(payload, 'state', ['express', 'hold-near', 'unlocked', 'locked'])
  ]
}

function validateOrder(payload: Record<string, unknown>): string[] {
  const errors = [
    ...requireString(payload, 'orderId'),
    ...requireString(payload, 'customer'),
    ...requireString(payload, 'valueLabel'),
    ...requireNumber(payload, 'itemsCount', 0)
  ]
  const stages = payload.stages
  if (!Array.isArray(stages) || stages.length < 2) {
    errors.push('stages must be an array of at least two stage names')
  } else {
    const index = num(payload.stageIndex)
    if (index === undefined || index < 0 || index >= stages.length) {
      errors.push('stageIndex must index into stages')
    }
  }
  return errors
}

function validateAgentRun(payload: Record<string, unknown>): string[] {
  const errors = [
    ...requireString(payload, 'runName'),
    ...requireString(payload, 'agentName'),
    ...requireNumber(payload, 'steps', 1),
    ...requireNumber(payload, 'stepsDone', 0),
    ...requireEnum(payload, 'state', ['queued', 'running', 'awaiting-input', 'succeeded', 'failed'])
  ]
  const steps = num(payload.steps)
  const done = num(payload.stepsDone)
  if (steps !== undefined && done !== undefined && done > steps) {
    errors.push('stepsDone cannot exceed steps')
  }
  return errors
}

function validateBuild(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'pipeline'),
    ...requireString(payload, 'buildNumber'),
    ...requireString(payload, 'branch'),
    ...requireEnum(payload, 'state', ['queued', 'running', 'passed', 'failed', 'cancelled']),
    ...requireFraction(payload, 'progress'),
    ...requireNumber(payload, 'durationSeconds', 0)
  ]
}

function validateSync(payload: Record<string, unknown>): string[] {
  const errors = [
    ...requireString(payload, 'jobName'),
    ...requireNumber(payload, 'totalFiles', 1),
    ...requireNumber(payload, 'doneFiles', 0),
    ...requireEnum(payload, 'state', ['uploading', 'downloading', 'verifying', 'complete', 'error'])
  ]
  const total = num(payload.totalFiles)
  const done = num(payload.doneFiles)
  if (total !== undefined && done !== undefined && done > total) {
    errors.push('doneFiles cannot exceed totalFiles')
  }
  return errors
}

function validatePrint(payload: Record<string, unknown>): string[] {
  const errors = [
    ...requireString(payload, 'document'),
    ...requireNumber(payload, 'pages', 1),
    ...requireNumber(payload, 'pagesDone', 0),
    ...requireString(payload, 'printer'),
    ...requireEnum(payload, 'state', ['spooling', 'printing', 'done', 'jam', 'error'])
  ]
  const total = num(payload.pages)
  const done = num(payload.pagesDone)
  if (total !== undefined && done !== undefined && done > total) {
    errors.push('pagesDone cannot exceed pages')
  }
  return errors
}

function validateBurn(payload: Record<string, unknown>): string[] {
  return [
    ...requireString(payload, 'jobName'),
    ...requireFraction(payload, 'progress'),
    ...requireString(payload, 'etaLabel'),
    ...requireString(payload, 'throughputLabel'),
    ...requireEnum(payload, 'state', ['running', 'paused', 'complete', 'failed'])
  ]
}

/* ------------------------------------------------------ dispatch ------ */

/** The validator table — one predicate per shipped kind. */
export const PAYLOAD_VALIDATORS: Readonly<
  Record<ActivityKind, (payload: Record<string, unknown>) => readonly string[]>
> = {
  call: validateCall,
  audio: validateAudio,
  timer: validateTimer,
  stopwatch: validateStopwatch,
  maps: validateMaps,
  sports: validateSports,
  flight: validateFlight,
  delivery: validateDelivery,
  ride: validateRide,
  charging: validateCharging,
  faceid: validateFaceId,
  airdrop: validateAirDrop,
  applepay: validateApplePay,
  privacy: validatePrivacy,
  recording: validateRecording,
  'voice-memo': validateVoiceMemo,
  hotspot: validateHotspot,
  airpods: validateAirPods,
  focus: validateFocus,
  silent: validateSilent,
  flashlight: validateFlashlight,
  findmy: validateFindMy,
  shareplay: validateSharePlay,
  weather: validateWeather,
  translate: validateTranslate,
  'wallet-key': validateWalletKey,
  order: validateOrder,
  'agent-run': validateAgentRun,
  build: validateBuild,
  sync: validateSync,
  print: validatePrint,
  burn: validateBurn
}

/**
 * Validate a payload against its kind's contract. Unknown payloads
 * and non-object inputs fail closed with a message.
 */
export function validateIslandPayload(kind: ActivityKind, payload: unknown): ValidationResult {
  const validator = PAYLOAD_VALIDATORS[kind]
  if (validator === undefined) {
    return fail(`no validator registered for kind ${kind}`)
  }
  if (!isRecord(payload)) {
    return fail('payload must be an object')
  }
  const errors = validator(payload)
  return errors.length === 0 ? OK : fail(...errors)
}

/**
 * Validate with a type guard — the integration path for apps that
 * want the compiler to narrow after a guard.
 */
export function isValidIslandPayload<P extends ActivityKind>(
  kind: P,
  payload: unknown
): payload is ActivityPayloadMap[P] {
  return validateIslandPayload(kind, payload).valid
}

/**
 * The strict "explain" path: returns every problem with a payload
 * (never throws) — the forms and the playground show these inline.
 */
export function explainIslandPayload(kind: ActivityKind, payload: unknown): readonly string[] {
  return validateIslandPayload(kind, payload).errors
}
