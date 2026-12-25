/**
 * SelfImpulse - prompt-injection firewall (main process).
 *
 * A standalone, deterministic library inside the security module:
 *
 *   detectors   eight families as pure functions over capped input -
 *               instruction override, role hijack, prompt extraction,
 *               hidden unicode, encoded payloads, tool-call manipulation,
 *               exfiltration, delimiter spoofing;
 *   verdict     allow / flag / block with an additive 0-100 score, distinct
 *               reasons and the OWASP agentic-2026 tags they map to;
 *   sanitizer   normalize, strip invisibles, neutralize flagged spans, re-scan
 *               with a hard loop bound, then frame the result in provenance
 *               delimiters that content cannot close early;
 *   owasp       the AA01-AA10 2026 table and the reason -> risk mapping.
 *
 * Everything is bounded by an input cap and per-family finding caps, and
 * nothing here performs I/O, reads a clock, or calls a model. Evidence in
 * findings is masked; a detection never becomes the channel it detects.
 */

export {
  DETECTION_REASONS,
  MAX_SHIELD_FINDINGS,
  DEFAULT_BLOCK_AT,
  DEFAULT_FLAG_AT,
  SHIELD_CHANNELS,
  SHIELD_MAX_CODEPOINTS,
  SHIELD_REASONS,
  isShieldChannel,
  severityRank
} from './types'
export type {
  ShieldAction,
  ShieldChannel,
  ShieldFinding,
  ShieldOptions,
  ShieldProvenance,
  ShieldReason,
  ShieldSeverity,
  ShieldSpan,
  ShieldVerdict
} from './types'

export {
  DETECTOR_SCAN_CAP,
  FINDINGS_PER_DETECTOR,
  capCodepoints,
  dedupeFindings,
  detectorTable,
  listDetectorReasons,
  runDetector,
  runDetectors
} from './detectors'
export type { ShieldDetector } from './detectors'

export { aggregateVerdict, assessInjection, isInjectionBlocked, residualFinding, truncationFinding } from './verdict'
export type { ScoreBands } from './verdict'

export { OWASP_AGENTIC_2026, REASON_OWASP_MAP, owaspTagsFor, owaspTagsForReasons } from './owasp'
export type { AgenticRiskId } from './owasp'

export {
  PROVENANCE_TAG,
  isWrapped,
  neutralize,
  normalizeContent,
  provenanceNotice,
  sanitizeUntrusted,
  stripInvisible,
  unwrapUntrusted,
  wrapUntrusted
} from './sanitizer'
export type {
  NeutralizeOptions,
  NeutralizeResult,
  SanitizeOptions,
  SanitizeResult,
  UnwrappedContent
} from './sanitizer'
