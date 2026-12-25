/**
 * Deterministic report health: a single 0-100 score over an operational
 * report, with the factors that produced it. Every factor is a ratio of
 * stored counts, so the same report always yields the same score - it is
 * arithmetic, not a model call or a vibe.
 *
 * When a period had no activity at all, the score is 100 and the grade is
 * "quiet": nothing went wrong because nothing happened. The factors say so.
 */

import type { OperationalReport } from '@co-think/contracts'

export type HealthGrade = 'healthy' | 'steady' | 'watch' | 'strained' | 'quiet'

export interface HealthFactor {
  readonly id: string
  readonly label: string
  /** The ratio this factor contributes, 0..1 (null when there was no data). */
  readonly value: number | null
  /** The factor's weight in the total score, 0..100. */
  readonly weight: number
  /** Weighted points contributed (0..weight). */
  readonly points: number
  readonly note: string
}

export interface ReportHealth {
  readonly score: number
  readonly grade: HealthGrade
  readonly factors: readonly HealthFactor[]
  readonly summary: string
}

interface FactorSpec {
  readonly id: string
  readonly label: string
  readonly weight: number
  readonly value: (report: OperationalReport) => number | null
  readonly note: (report: OperationalReport, value: number | null) => string
}

function ratio(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null
  return Math.max(0, Math.min(1, numerator / denominator))
}

const FACTORS: readonly FactorSpec[] = [
  {
    id: 'run-success',
    label: 'Run success',
    weight: 30,
    value: (report) => ratio(report.runsCompleted, report.runsCompleted + report.runsFailed),
    note: (report, value) =>
      value === null
        ? 'no finished runs in this period'
        : `${report.runsCompleted} of ${report.runsCompleted + report.runsFailed} finished runs completed`,
  },
  {
    id: 'action-success',
    label: 'Action success',
    weight: 20,
    value: (report) => ratio(report.actionsExecuted, report.actionsExecuted + report.actionsDenied),
    note: (report, value) =>
      value === null
        ? 'no proposed actions in this period'
        : `${report.actionsExecuted} of ${report.actionsExecuted + report.actionsDenied} proposed actions executed`,
  },
  {
    id: 'approval-grant',
    label: 'Approval grant rate',
    weight: 20,
    value: (report) => ratio(report.approvalsGranted, report.approvalsRequested),
    note: (report, value) =>
      value === null
        ? 'no approvals were requested'
        : `${report.approvalsGranted} of ${report.approvalsRequested} approvals granted`,
  },
  {
    id: 'commitment-keep',
    label: 'Commitment keep rate',
    weight: 20,
    value: (report) => ratio(report.commitmentsKept, report.commitmentsKept + report.commitmentsMissed),
    note: (report, value) =>
      value === null
        ? 'no commitments came due'
        : `${report.commitmentsKept} of ${report.commitmentsKept + report.commitmentsMissed} commitments kept`,
  },
  {
    id: 'throughput',
    label: 'Throughput',
    weight: 10,
    value: (report) => {
      const total = report.runsCompleted + report.actionsExecuted
      return total === 0 ? null : Math.min(1, total / 20)
    },
    note: (report) => `${report.runsCompleted + report.actionsExecuted} completed runs + executed actions`,
  },
]

function gradeFor(score: number, quiet: boolean): HealthGrade {
  if (quiet) return 'quiet'
  if (score >= 85) return 'healthy'
  if (score >= 70) return 'steady'
  if (score >= 50) return 'watch'
  return 'strained'
}

export function reportHealth(report: OperationalReport): ReportHealth {
  const quiet =
    report.runsCompleted +
      report.runsFailed +
      report.actionsExecuted +
      report.actionsDenied +
      report.approvalsRequested +
      report.commitmentsKept +
      report.commitmentsMissed ===
    0

  let earned = 0
  const factors: HealthFactor[] = FACTORS.map((spec) => {
    const value = spec.value(report)
    const points = value === null ? 0 : value * spec.weight
    // A factor with no data redistributes its weight to the factors that did,
    // so "nothing happened" never scores as "everything went wrong".
    earned += points
    return {
      id: spec.id,
      label: spec.label,
      value,
      weight: spec.weight,
      points: Math.round(points * 10) / 10,
      note: spec.note(report, value),
    }
  })

  const totalWeight = FACTORS.reduce((sum, spec) => sum + spec.weight, 0)
  // Re-weight over factors that actually had data.
  const activeWeight = FACTORS.reduce((sum, spec) => sum + (spec.value(report) === null ? 0 : spec.weight), 0)
  const score = quiet
    ? 100
    : activeWeight === 0
      ? 100
      : Math.round((earned / activeWeight) * 100)

  const grade = gradeFor(score, quiet)
  const summary = quiet
    ? 'A quiet period: nothing ran, so there was nothing to fail.'
    : `Health ${score}/100 (${grade}) across ${activeWeight} points of measurable activity.`

  return {
    score,
    grade,
    factors,
    summary: activeWeight === totalWeight ? summary : `${summary} ${totalWeight - activeWeight} points had no data and were re-weighted.`,
  }
}