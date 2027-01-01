/**
 * SelfImpulse — screenshot redaction planner.
 *
 * The pure planning half of "no secret pixel leaves the machine": given the
 * sensitive detections observed on a page (password fields, card fields,
 * secret-named inputs, text detections) and the frame size, decide exactly
 * which rectangles a pixel stage must mask. Planning is separate from
 * applying so the policy is testable without decoding a single pixel.
 *
 * Fails closed, loudly:
 *
 * - a detection with UNKNOWN or degenerate bounds (missing rect, non-finite
 *   numbers, zero/negative size, a rect entirely outside the frame) turns the
 *   whole plan into one whole-frame mask with reason `unbounded-secret` -
 *   the planner never masks zero regions and calls the frame safe;
 * - an unreadable detection, too many detections, or more planned regions
 *   than the cap takes the same whole-frame path: overflow is unprovable, so
 *   it is masked, not dropped;
 * - the frame itself is validated first (positive integer dimensions under a
 *   hard cap) because a whole-frame mask with no frame is meaningless.
 *
 * Determinism: regions follow detection order, duplicates (same rect and
 * reason) collapse to the first occurrence, and clamping is exact
 * arithmetic - the same detections and frame always produce byte-identical
 * plans. Nothing here reads a clock or performs I/O.
 */

import { SelfImpulseError } from '@shared/contracts'

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

/** Hard cap on a frame dimension (a screenshot is never this large). */
export const MAX_FRAME_DIMENSION = 16_384

/** Hard cap on detections per plan; beyond it the plan is whole-frame. */
export const MAX_REDACTION_DETECTIONS = 1024

/** Hard cap on mask regions per plan; beyond it the plan is whole-frame. */
export const MAX_PLAN_REGIONS = 256

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/** A rectangle in frame coordinates. */
export interface MaskRect {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

/**
 * Why a region is masked. `unbounded-secret` is plan-level only: it means
 * bounds were unknown and the whole frame is the region.
 */
export type RedactionReason = 'password' | 'card-number' | 'card-security' | 'secret-named' | 'unbounded-secret'

/** The reason a single detection can carry (never the whole-frame marker). */
export type DetectionReason = Exclude<RedactionReason, 'unbounded-secret'>

/**
 * One sensitive thing observed on the page. `rect` is where it was seen, in
 * frame coordinates; when it is absent the planner cannot prove the thing is
 * masked and falls back to the whole frame. `kind` is the caller's explicit
 * classification; `label` is the accessible name/text used when it is absent.
 */
export interface SensitiveDetection {
  readonly label?: string
  readonly kind?: DetectionReason
  readonly rect?: MaskRect | null
}

/** The captured frame's size (only the geometry matters for planning). */
export interface FrameBounds {
  readonly width: number
  readonly height: number
}

/** One mask rectangle plus why it exists. */
export interface RedactionRegion extends MaskRect {
  readonly reason: RedactionReason
}

/** The full plan a pixel stage applies. */
export interface RedactionPlan {
  readonly regions: readonly RedactionRegion[]
  /** True when bounds were unknown: the ENTIRE frame is one region. */
  readonly wholeFrame: boolean
  readonly reason?: 'unbounded-secret'
}

// ---------------------------------------------------------------------------
// Classification heuristics (labels only - every detection is sensitive)
// ---------------------------------------------------------------------------

/** Password-ish labels (`pass`, `pwd`). */
export const PASS_FIELD_RE = /pass|pwd/i

/** Card-number-ish labels. */
export const CARD_NUMBER_RE = /((card|cc|credit|debit|payment)[-_a-z0-9 ]*(num|no|number|pan)\b)|^card$|^cc$/i

/** Card security-code labels. */
export const CARD_SECURITY_RE = /\b(cvc|cvv|csc|cid|security.?code|card.?code|card.?verification)\b/i

/** Card expiry labels. */
export const CARD_EXPIRY_RE = /\b(exp|expir(ation|y|ies)|valid.?until|exp[-_ ]?(month|year|date))\b/i

/** Cardholder-name labels. */
export const CARD_HOLDER_RE = /(card.?holder|name.?on.?card)/i

/** The name-based secret catch-all (over-redaction is safe). */
export const SECRET_LABEL_RE =
  /card|cvv|cvc|password|pin|secret|token|otp|2fa|mfa|ssn|social.?security|iban|routing|account.?number/i

/**
 * Classify one detection. Priority: explicit kind, then password > card
 * number > card security > the name catch-all. Every entry of a detection
 * list is sensitive by premise, so an unrecognizable label still lands in
 * `secret-named` - the planner never returns "safe" for something it was
 * told to mask.
 */
export function classifyDetection(detection: SensitiveDetection): DetectionReason {
  const kind = detection.kind
  if (kind === 'password' || kind === 'card-number' || kind === 'card-security' || kind === 'secret-named') {
    return kind
  }
  const label = typeof detection.label === 'string' ? detection.label : ''
  if (PASS_FIELD_RE.test(label)) return 'password'
  if (CARD_NUMBER_RE.test(label)) return 'card-number'
  if (CARD_SECURITY_RE.test(label) || CARD_EXPIRY_RE.test(label) || CARD_HOLDER_RE.test(label)) return 'card-security'
  if (SECRET_LABEL_RE.test(label)) return 'secret-named'
  return 'secret-named'
}

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

/** Validate the frame; a mask without a frame is a caller bug, not a verdict. */
function requireFrame(frame: FrameBounds): FrameBounds {
  if (frame === null || typeof frame !== 'object' || Array.isArray(frame)) {
    throw new SelfImpulseError('INVALID_INPUT', 'redaction plan: frame must be an object with width/height')
  }
  const { width, height } = frame
  const valid = (n: unknown): n is number =>
    typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= MAX_FRAME_DIMENSION
  if (!valid(width) || !valid(height)) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `redaction plan: frame dimensions must be integers in 1..${MAX_FRAME_DIMENSION}`
    )
  }
  return frame
}

/** The fail-closed plan: the whole frame is the region. */
export function wholeFramePlan(frame: FrameBounds): RedactionPlan {
  const bounds = requireFrame(frame)
  const region: RedactionRegion = Object.freeze({
    x: 0,
    y: 0,
    w: bounds.width,
    h: bounds.height,
    reason: 'unbounded-secret' as const
  })
  return Object.freeze({
    regions: Object.freeze([region]),
    wholeFrame: true,
    reason: 'unbounded-secret' as const
  })
}

/** Usable bounds: finite coordinates and a strictly positive area. */
function hasUsableRect(rect: MaskRect | null | undefined): rect is MaskRect {
  if (rect === null || rect === undefined || typeof rect !== 'object') return false
  const { x, y, w, h } = rect
  return (
    Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0
  )
}

/**
 * Compute the redaction plan for a list of detections over one frame.
 *
 * Deterministic: same detections + frame -> identical plan (input order,
 * duplicates collapsed). Fail-closed: any detection whose bounds cannot be
 * proven usable yields the whole-frame plan, and so does exceeding either
 * cap.
 */
export function planRedactions(detections: readonly SensitiveDetection[], frame: FrameBounds): RedactionPlan {
  const bounds = requireFrame(frame)
  if (!Array.isArray(detections)) {
    throw new SelfImpulseError('INVALID_INPUT', 'redaction plan: detections must be an array')
  }
  // Overflow is unprovable: mask everything rather than silently drop some.
  if (detections.length > MAX_REDACTION_DETECTIONS) {
    return wholeFramePlan(bounds)
  }

  const regions: RedactionRegion[] = []
  const seen = new Set<string>()
  for (const detection of detections) {
    if (detection === null || typeof detection !== 'object' || Array.isArray(detection)) {
      return wholeFramePlan(bounds)
    }
    const reason = classifyDetection(detection)
    const rect = detection.rect
    if (!hasUsableRect(rect)) {
      return wholeFramePlan(bounds)
    }
    // Clamp to the frame; a rect that survives with no area was entirely
    // outside it, which proves nothing about what it covered.
    const x1 = Math.max(0, rect.x)
    const y1 = Math.max(0, rect.y)
    const x2 = Math.min(bounds.width, rect.x + rect.w)
    const y2 = Math.min(bounds.height, rect.y + rect.h)
    if (x2 <= x1 || y2 <= y1) {
      return wholeFramePlan(bounds)
    }
    const region: RedactionRegion = Object.freeze({ x: x1, y: y1, w: x2 - x1, h: y2 - y1, reason })
    const key = `${region.x},${region.y},${region.w},${region.h},${region.reason}`
    if (seen.has(key)) continue
    seen.add(key)
    regions.push(region)
    if (regions.length > MAX_PLAN_REGIONS) {
      return wholeFramePlan(bounds)
    }
  }

  return Object.freeze({ regions: Object.freeze(regions), wholeFrame: false as const })
}
