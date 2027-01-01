/**
 * SelfImpulse — coworker identity validation and normalization.
 *
 * The coworker hub renders every coworker as a person: a name, a glyph, an
 * accent hue, a title. This module owns the rules those fields must satisfy
 * before they can enter a `CoworkerRecord`:
 *
 * - **Names** are unique per company, case-insensitively — "Ada" and "ada"
 *   are the same employee name. Names are trimmed and runs of internal
 *   whitespace collapse to single spaces, so a name has exactly one
 *   canonical spelling the moment it is stored.
 * - **Titles** are free-form but bounded; empty titles are allowed (not
 *   every hire has settled on a title yet — that is a real empty state).
 * - **Glyphs** are 1..4 UTF-16 units, visible (not whitespace-only), no
 *   control characters. The shared contract caps them at 4 units so the
 *   renderer can size an avatar without measuring text.
 * - **Accent hues** wrap onto the hue wheel: any finite number normalizes
 *   to an integer in 0..359 (so 360 becomes 0, 720 becomes 0, -90 becomes
 *   270). Non-finite input is rejected, never guessed.
 *
 * Every function here throws `SelfImpulseError('INVALID_INPUT', …)` on
 * failure and returns the normalized value on success, so call sites read as
 * `record.name = validateName(input.name)` with no silent coercion.
 */

import { SelfImpulseError } from '@shared/contracts'

/** Longest allowed coworker name, per the shared `zCoworkerSummary` contract. */
const MAX_NAME_LENGTH = 64
/** Longest allowed title, per the shared contract. */
const MAX_TITLE_LENGTH = 96
/** Longest allowed glyph, in UTF-16 code units, per the shared contract. */
const MAX_GLYPH_UNITS = 4
/** Longest allowed instruction document, matching the IPC create request. */
export const MAX_INSTRUCTIONS_CHARS = 200_000
/** Longest allowed model identifier (real catalog ids are far shorter). */
const MAX_MODEL_LENGTH = 128

const PROVIDERS = ['anthropic', 'openai', 'google', 'mistral'] as const
const REASONING_EFFORTS = ['minimal', 'low', 'medium', 'high'] as const

/** Matches any run of one or more whitespace characters. */
const WHITESPACE_RUN = /\s+/g

/** True when the string contains at least one control character (C0/C1). */
function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/**
 * Canonical employee-name comparison key: trimmed, internal whitespace
 * collapsed, lowercased. Two names with the same key are the same name.
 */
export function nameKey(name: string): string {
  return name.trim().replace(WHITESPACE_RUN, ' ').toLowerCase()
}

/**
 * Validate and normalize a coworker name: trim, collapse internal whitespace
 * runs to single spaces, enforce 1..64 characters and reject control
 * characters. Returns the canonical name.
 */
export function normalizeName(input: string): string {
  if (typeof input !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'coworker name must be a string')
  }
  const normalized = input.trim().replace(WHITESPACE_RUN, ' ')
  if (normalized.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'coworker name must not be empty')
  }
  if (normalized.length > MAX_NAME_LENGTH) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `coworker name exceeds ${MAX_NAME_LENGTH} characters (is ${normalized.length})`,
      { details: { length: normalized.length } }
    )
  }
  if (hasControlChars(normalized)) {
    throw new SelfImpulseError('INVALID_INPUT', 'coworker name must not contain control characters')
  }
  return normalized
}

/**
 * Enforce name uniqueness. `existing` is an iterable of already-taken names
 * (any casing); `candidate` is a normalized name. Throws `CONFLICT` when the
 * candidate collides case-insensitively with an existing one.
 */
export function assertNameAvailable(existing: Iterable<string>, candidate: string): void {
  const key = nameKey(candidate)
  for (const taken of existing) {
    if (nameKey(taken) === key) {
      throw new SelfImpulseError('CONFLICT', `a coworker named "${candidate}" already exists`, {
        details: { name: candidate, existing: taken }
      })
    }
  }
}

/**
 * Validate and normalize a title. Titles are free-form and may be empty; only
 * the length bound and control characters are enforced.
 */
export function normalizeTitle(input: string): string {
  if (typeof input !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'title must be a string')
  }
  if (input.length > MAX_TITLE_LENGTH) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `title exceeds ${MAX_TITLE_LENGTH} characters (is ${input.length})`,
      { details: { length: input.length } }
    )
  }
  if (hasControlChars(input)) {
    throw new SelfImpulseError('INVALID_INPUT', 'title must not contain control characters')
  }
  return input
}

/**
 * Validate a glyph (the avatar mark). 1..4 UTF-16 code units, at least one
 * non-whitespace character, no control characters. Returned unchanged.
 */
export function validateGlyph(input: string): string {
  if (typeof input !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'glyph must be a string')
  }
  if (input.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'glyph must not be empty')
  }
  if (input.length > MAX_GLYPH_UNITS) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `glyph exceeds ${MAX_GLYPH_UNITS} UTF-16 units (is ${input.length})`,
      { details: { glyph: input, units: input.length } }
    )
  }
  if (input.trim().length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'glyph must contain at least one visible character')
  }
  if (hasControlChars(input)) {
    throw new SelfImpulseError('INVALID_INPUT', 'glyph must not contain control characters')
  }
  return input
}

/**
 * Normalize an accent hue onto the 0..359 hue wheel. Any finite number is
 * accepted: it is rounded to the nearest integer and wrapped with Euclidean
 * modulo, so 360 → 0, -90 → 270, 725 → 5. Non-finite input throws.
 */
export function normalizeAccentHue(input: number): number {
  if (typeof input !== 'number' || !Number.isFinite(input)) {
    throw new SelfImpulseError('INVALID_INPUT', 'accentHue must be a finite number')
  }
  const rounded = Math.round(input)
  return ((rounded % 360) + 360) % 360
}

/**
 * Validate an instructions document. Empty instructions are a real empty
 * state (allowed); the bound matches the shared IPC create request.
 */
export function validateInstructions(input: string): string {
  if (typeof input !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'instructions must be a string')
  }
  if (input.length > MAX_INSTRUCTIONS_CHARS) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `instructions exceed ${MAX_INSTRUCTIONS_CHARS} characters (is ${input.length})`,
      { details: { length: input.length } }
    )
  }
  return input
}

/** Validate a provider id against the first-class provider set. */
export function validateProvider(input: string): 'anthropic' | 'openai' | 'google' | 'mistral' {
  if (!PROVIDERS.includes(input as (typeof PROVIDERS)[number])) {
    throw new SelfImpulseError('INVALID_INPUT', `unknown provider "${String(input)}"`, {
      details: { provider: String(input), allowed: [...PROVIDERS] }
    })
  }
  return input as (typeof PROVIDERS)[number]
}

/** Validate a model identifier (1..128 characters). */
export function validateModel(input: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'model must be a non-empty string')
  }
  if (input.length > MAX_MODEL_LENGTH) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `model exceeds ${MAX_MODEL_LENGTH} characters (is ${input.length})`
    )
  }
  if (hasControlChars(input)) {
    throw new SelfImpulseError('INVALID_INPUT', 'model must not contain control characters')
  }
  return input
}

/** Validate a reasoning-effort setting. */
export function validateReasoningEffort(
  input: string
): 'minimal' | 'low' | 'medium' | 'high' {
  if (!REASONING_EFFORTS.includes(input as (typeof REASONING_EFFORTS)[number])) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `reasoningEffort must be one of minimal|low|medium|high (got "${String(input)}")`,
      { details: { reasoningEffort: String(input), allowed: [...REASONING_EFFORTS] } }
    )
  }
  return input as (typeof REASONING_EFFORTS)[number]
}

/**
 * Validate a workspace-relative instruction-file path: non-empty, forward
 * slashes only, no leading slash, no `..` or `.` segments, no backslashes, no
 * null bytes, at most 256 characters.
 */
export function validateInstructionPath(input: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'instruction file path must be a non-empty string')
  }
  if (input.length > 256) {
    throw new SelfImpulseError('INVALID_INPUT', 'instruction file path exceeds 256 characters')
  }
  if (input.includes('\\') || input.includes('\0')) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      'instruction file path must use forward slashes and contain no null bytes'
    )
  }
  if (input.startsWith('/')) {
    throw new SelfImpulseError('INVALID_INPUT', 'instruction file path must be workspace-relative')
  }
  for (const segment of input.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        'instruction file path must not contain empty, "." or ".." segments',
        { details: { path: input } }
      )
    }
  }
  return input
}
