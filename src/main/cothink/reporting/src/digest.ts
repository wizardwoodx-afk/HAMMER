/**
 * Compact plain-text digest of an operational report.
 *
 * The digest is the notification body, the capsule summary, and the one-screen
 * answer to "how did it go?". It is deterministic: the same report always
 * renders the same sentences. No interactive state, no Node imports.
 */

import type { OperationalReport } from '@co-think/contracts'
import { reportHealth } from './health.js'

export interface ReportDigest {
  readonly headline: string
  readonly sentences: readonly string[]
  /** The plain-text rendering. */
  readonly asText: string
}

function plural(count: number, singular: string, pluralForm?: string): string {
  return count === 1 ? singular : (pluralForm ?? `${singular}s`)
}

function dayRange(report: OperationalReport): string {
  const start = report.periodStart.slice(0, 10)
  const end = report.periodEnd.slice(0, 10)
  return start === end ? start : `${start} → ${end}`
}

/** A one-paragraph, human-readable digest of a report. */
export function reportDigest(report: OperationalReport): ReportDigest {
  const health = reportHealth(report)
  const sentences: string[] = []

  sentences.push(
    `${report.runsCompleted} ${plural(report.runsCompleted, 'run')} completed and ${report.runsFailed} failed.`
  )
  sentences.push(
    `${report.actionsExecuted} ${plural(report.actionsExecuted, 'action')} executed, ${report.actionsDenied} denied.`
  )
  if (report.approvalsRequested > 0) {
    sentences.push(
      `${report.approvalsGranted} of ${report.approvalsRequested} approvals granted.`
    )
  }
  if (report.artifactsCreated > 0) {
    sentences.push(`${report.artifactsCreated} ${plural(report.artifactsCreated, 'artifact')} recorded.`)
  }
  if (report.commitmentsKept + report.commitmentsMissed > 0) {
    sentences.push(
      `${report.commitmentsKept} ${plural(report.commitmentsKept, 'commitment')} kept, ${report.commitmentsMissed} missed.`
    )
  }
  sentences.push(
    `${report.attentionSurfaced} ${plural(report.attentionSurfaced, 'suggestion')} surfaced, ${report.attentionDismissed} dismissed.`
  )
  sentences.push(health.summary)

  const headline =
    health.grade === 'quiet'
      ? `A quiet ${dayRange(report)}`
      : `${dayRange(report)}: health ${health.score}/100 (${health.grade})`

  const asText = [headline, '', ...sentences].join('\n')
  return { headline, sentences, asText }
}

/** Just the plain-text digest. */
export function formatReportDigest(report: OperationalReport): string {
  return reportDigest(report).asText
}