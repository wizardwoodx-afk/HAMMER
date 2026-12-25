/**
 * SelfImpulse - verdict aggregation for the prompt-injection firewall.
 *
 * Findings in, one answer out: `allow` / `flag` / `block`, an additive
 * 0-100 score, the distinct reasons that fired, and the OWASP agentic-2026
 * tags those reasons map to. The bands are the policy (`flagAt`, `blockAt`);
 * any finding at all still raises the verdict above `allow`, so a single
 * below-threshold note is visible instead of silently dropped.
 *
 * `assessInjection` is the stateless entry point: cap the input, run every
 * enabled family, record truncation as a finding, aggregate. No I/O, no
 * clock - the same text always produces the same verdict.
 */
import { SelfImpulseError } from '@shared/contracts'
import { capCodepoints, runDetectors } from './detectors'
import { owaspTagsForReasons } from './owasp'
import {
  assertText,
  DEFAULT_BLOCK_AT,
  DEFAULT_FLAG_AT,
  SHIELD_MAX_CODEPOINTS,
  type ShieldAction,
  type ShieldFinding,
  type ShieldOptions,
  type ShieldReason,
  type ShieldVerdict
} from './types'

/** Resolved, validated scoring bands. */
export interface ScoreBands {
  readonly flagAt: number
  readonly blockAt: number
}

function resolveBands(options: ShieldOptions): ScoreBands {
  const flagAt = options.flagAt ?? DEFAULT_FLAG_AT
  const blockAt = options.blockAt ?? DEFAULT_BLOCK_AT
  if (!Number.isFinite(flagAt) || !Number.isFinite(blockAt) || flagAt < 0 || blockAt < flagAt) {
    throw new SelfImpulseError('INVALID_INPUT', 'injectionShield: bands must satisfy 0 <= flagAt <= blockAt')
  }
  return { flagAt, blockAt }
}

/** A truncation finding: the head was read, the tail was not. */
export function truncationFinding(scannedLength: number): ShieldFinding {
  return {
    reason: 'input-truncated',
    rule: 'shield-input-cap',
    severity: 'note',
    weight: 5,
    span: { start: Math.max(0, scannedLength - 1), end: scannedLength },
    note: 'input exceeded the scan cap; only its head was inspected'
  }
}

/** A payload survived neutralization: the sanitizer escalates to block. */
export function residualFinding(count: number): ShieldFinding {
  return {
    reason: 'residual-after-neutralization',
    rule: 'neutralize-residual',
    severity: 'critical',
    weight: 40,
    span: { start: 0, end: 0 },
    note: `${count} finding(s) survived neutralization; the content must not be used`
  }
}

/**
 * Fold findings into a verdict.
 *
 * action = block when the score reaches `blockAt`; otherwise flag when
 * anything fired or the score reaches `flagAt`; otherwise allow.
 */
export function aggregateVerdict(findings: readonly ShieldFinding[], options: ShieldOptions = {}): ShieldVerdict {
  const { flagAt, blockAt } = resolveBands(options)
  let total = 0
  for (const finding of findings) total += finding.weight
  const score = Math.max(0, Math.min(100, Math.round(total)))

  const reasons: ShieldReason[] = []
  const seen = new Set<ShieldReason>()
  for (const finding of findings) {
    if (seen.has(finding.reason)) continue
    seen.add(finding.reason)
    reasons.push(finding.reason)
  }

  const action: ShieldAction = score >= blockAt ? 'block' : findings.length > 0 || score >= flagAt ? 'flag' : 'allow'
  return {
    action,
    score,
    findings: [...findings],
    reasons,
    truncated: reasons.includes('input-truncated'),
    owasp: owaspTagsForReasons(reasons)
  }
}

/** Scan one piece of text and aggregate the answer. */
export function assessInjection(input: string, options: ShieldOptions = {}): ShieldVerdict {
  assertText(input, 'assessInjection')
  const { scanned, truncated } = capCodepoints(input, options.maxCodepoints ?? SHIELD_MAX_CODEPOINTS)
  const findings = [...runDetectors(scanned, options)]
  if (truncated) findings.push(truncationFinding(scanned.length))
  return aggregateVerdict(findings, options)
}

/** True when the verdict is hostile (block). */
export function isInjectionBlocked(verdict: ShieldVerdict): boolean {
  return verdict.action === 'block'
}
