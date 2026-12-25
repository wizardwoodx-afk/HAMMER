/**
 * Detailed security posture report.
 *
 * `assessPosture` in threat-model.ts returns pass/fail checks. This module
 * layers on what a release gate and an operator actually need: a severity per
 * check, a concrete remediation when one fails, a 0-100 posture score, and a
 * plain-text summary. It is pure over the same `PostureInputs` - it opens
 * nothing and reads no environment - so it is deterministic and testable.
 */

import { assessPosture, type PostureCheck, type PostureInputs } from './threat-model.js'

export type PostureSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info'

export interface PostureCheckDetail {
  readonly check: PostureCheck
  readonly severity: PostureSeverity
  /** What to do when this check is not passing. Null when it passes. */
  readonly remediation: string | null
}

export interface DetailedPosture {
  readonly at: string
  readonly checks: readonly PostureCheckDetail[]
  readonly score: number
  readonly grade: 'strong' | 'adequate' | 'weak' | 'failing'
  readonly allPassing: boolean
  readonly blocking: readonly PostureCheckDetail[]
  readonly summary: string
}

interface SeveritySpec {
  readonly severity: PostureSeverity
  readonly weight: number
  readonly remediation: string
}

/** Per-check severity, weight, and remediation guidance. */
const SPECS: Readonly<Record<string, SeveritySpec>> = {
  'destructive-operations-denied': {
    severity: 'critical',
    weight: 20,
    remediation: 'Deny the destructive risk class by default; require a step-up approval to ever allow it.'
  },
  'network-deny-by-default': {
    severity: 'high',
    weight: 15,
    remediation: 'Disable network fetch unless the host is explicitly allowlisted and rate-limited.'
  },
  'approval-ttl': {
    severity: 'high',
    weight: 15,
    remediation: 'Set an approval TTL that is positive and at most one hour.'
  },
  'context-isolation': {
    severity: 'high',
    weight: 15,
    remediation: 'Enable renderer context isolation so preload and page contexts stay separate.'
  },
  'no-node-integration': {
    severity: 'critical',
    weight: 20,
    remediation: 'Disable Node integration in the renderer; expose only the typed preload bridge.'
  },
  'renderer-sandbox': {
    severity: 'high',
    weight: 10,
    remediation: 'Turn on the renderer sandbox.'
  },
  'secrets-in-vault': {
    severity: 'critical',
    weight: 20,
    remediation: 'Store credentials in the OS vault, never in the database or logs.'
  }
}

const DEFAULT_SPEC: SeveritySpec = {
  severity: 'medium',
  weight: 5,
  remediation: 'Review this check against the release gate.'
}

const GRADE_BANDS: readonly { readonly min: number; readonly grade: DetailedPosture['grade'] }[] = [
  { min: 90, grade: 'strong' },
  { min: 70, grade: 'adequate' },
  { min: 45, grade: 'weak' }
]

/**
 * Build a detailed posture from the same inputs `assessPosture` uses, adding
 * severity, remediation, a weighted 0-100 score, and a plain-text summary.
 */
export function assessPostureDetailed(inputs: PostureInputs): DetailedPosture {
  const base = assessPosture(inputs)
  const details: PostureCheckDetail[] = base.checks.map((check) => {
    const spec = SPECS[check.name] ?? DEFAULT_SPEC
    return {
      check,
      severity: spec.severity,
      remediation: check.passing ? null : spec.remediation
    }
  })

  const totalWeight = details.reduce((sum, detail) => sum + (SPECS[detail.check.name]?.weight ?? DEFAULT_SPEC.weight), 0)
  const earned = details.reduce((sum, detail) => {
    if (detail.check.passing) {
      return sum + (SPECS[detail.check.name]?.weight ?? DEFAULT_SPEC.weight)
    }
    return sum
  }, 0)
  const score = totalWeight === 0 ? 100 : Math.round((earned / totalWeight) * 100)

  const grade = GRADE_BANDS.find((band) => score >= band.min)?.grade ?? 'failing'
  const blocking = details.filter(
    (detail) => !detail.check.passing && (detail.severity === 'critical' || detail.severity === 'high')
  )

  const failed = details.filter((detail) => !detail.check.passing)
  const summary =
    failed.length === 0
      ? `Posture ${score}/100 (${grade}): every check passing.`
      : `Posture ${score}/100 (${grade}): ${failed.length} check${failed.length === 1 ? '' : 's'} failing, ${blocking.length} blocking.`

  return {
    at: base.at,
    checks: details,
    score,
    grade,
    allPassing: base.allPassing,
    blocking,
    summary
  }
}

/** Plain-text rendering of a detailed posture, suitable for a release note. */
export function formatPosture(posture: DetailedPosture): string {
  const lines: string[] = [posture.summary, '']
  for (const detail of posture.checks) {
    const marker = detail.check.passing ? 'PASS' : 'FAIL'
    lines.push(`[${marker}] ${detail.check.name} (${detail.severity}) — ${detail.check.detail}`)
    if (!detail.check.passing && detail.remediation !== null) {
      lines.push(`        fix: ${detail.remediation}`)
    }
  }
  return lines.join('\n')
}

/** The single most severe failing check, or null when everything passes. */
export function topRisk(posture: DetailedPosture): PostureCheckDetail | null {
  const order: Readonly<Record<PostureSeverity, number>> = {
    critical: 0,
    high: 1,
    medium: 2,
    low: 3,
    info: 4
  }
  let worst: PostureCheckDetail | null = null
  for (const detail of posture.checks) {
    if (detail.check.passing) continue
    if (worst === null || order[detail.severity] < order[worst.severity]) {
      worst = detail
    }
  }
  return worst
}

/** Whether a posture is safe to ship: nothing failing at critical or high severity. */
export function isShippable(posture: DetailedPosture): boolean {
  return posture.blocking.length === 0
}