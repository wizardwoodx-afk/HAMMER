/**
 * Commitment overview: a deterministic, human-readable summary of a set of
 * commitments - counts by status, urgency buckets, and a one-line headline.
 *
 * Pure over `Commitment` records: it opens nothing and stores nothing. The
 * same commitments and the same `now` always produce the same overview.
 */

import type { Commitment } from '@co-think/contracts'

export type UrgencyBucket = 'overdue' | 'due-soon' | 'upcoming' | 'someday'

export interface CommitmentBucket {
  readonly id: UrgencyBucket
  readonly label: string
  readonly commitments: readonly Commitment[]
  readonly count: number
}

export interface CommitmentOverview {
  readonly total: number
  readonly open: number
  readonly done: number
  readonly missed: number
  readonly cancelled: number
  readonly unconfirmed: number
  readonly overdue: readonly Commitment[]
  readonly dueSoon: readonly Commitment[]
  readonly upcoming: readonly Commitment[]
  readonly someday: readonly Commitment[]
  readonly buckets: readonly CommitmentBucket[]
  /** A short imperative line: what to do next. */
  readonly headline: string
  /** One or two sentences of plain prose. */
  readonly summary: string
}

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

const BUCKET_LABELS: Readonly<Record<UrgencyBucket, string>> = {
  overdue: 'Overdue',
  'due-soon': 'Due soon',
  upcoming: 'Upcoming',
  someday: 'Someday'
}

const OPEN_STATUSES: readonly Commitment['status'][] = ['open', 'missed']

/** The resolved (non-actionable) statuses. */
function isResolved(commitment: Commitment): boolean {
  return commitment.status === 'done' || commitment.status === 'cancelled'
}

/** Sort open commitments by due time, then by creation time for stability. */
function byDue(a: Commitment, b: Commitment): number {
  const dueDelta = Date.parse(a.dueAt) - Date.parse(b.dueAt)
  if (Number.isFinite(dueDelta) && dueDelta !== 0) return dueDelta
  return a.createdAt.localeCompare(b.createdAt)
}

export interface OverviewOptions {
  /** How far ahead counts as "due soon". Defaults to 48 hours. */
  readonly dueSoonHours?: number
}

/**
 * Build an overview of a set of commitments. Resolved commitments (done /
 * cancelled) are counted but never bucketed by urgency - they need no action.
 */
export function commitmentOverview(
  commitments: readonly Commitment[],
  now: string,
  options: OverviewOptions = {}
): CommitmentOverview {
  const nowMs = Date.parse(now)
  const horizonMs = Number.isFinite(nowMs) ? nowMs + (options.dueSoonHours ?? 48) * HOUR_MS : nowMs

  let open = 0
  let done = 0
  let missed = 0
  let cancelled = 0
  let unconfirmed = 0
  const overdue: Commitment[] = []
  const dueSoon: Commitment[] = []
  const upcoming: Commitment[] = []
  const someday: Commitment[] = []

  for (const commitment of commitments) {
    if (!commitment.confirmed) unconfirmed += 1
    switch (commitment.status) {
      case 'done':
        done += 1
        continue
      case 'cancelled':
        cancelled += 1
        continue
      case 'missed':
        missed += 1
        break
      case 'open':
        open += 1
        break
    }

    const dueMs = Date.parse(commitment.dueAt)
    if (!Number.isFinite(dueMs) || !Number.isFinite(nowMs)) {
      someday.push(commitment)
    } else if (dueMs < nowMs) {
      overdue.push(commitment)
    } else if (dueMs <= horizonMs) {
      dueSoon.push(commitment)
    } else {
      upcoming.push(commitment)
    }
  }

  overdue.sort(byDue)
  dueSoon.sort(byDue)
  upcoming.sort(byDue)
  someday.sort(byDue)

  const buckets: CommitmentBucket[] = [
    { id: 'overdue', label: BUCKET_LABELS.overdue, commitments: overdue, count: overdue.length },
    { id: 'due-soon', label: BUCKET_LABELS['due-soon'], commitments: dueSoon, count: dueSoon.length },
    { id: 'upcoming', label: BUCKET_LABELS.upcoming, commitments: upcoming, count: upcoming.length },
    { id: 'someday', label: BUCKET_LABELS.someday, commitments: someday, count: someday.length }
  ]

  const attention = overdue.length + unconfirmed
  const headline =
    attention === 0 && missed === 0
      ? 'No commitment needs attention.'
      : `${overdue.length} overdue · ${unconfirmed} awaiting confirmation · ${missed} missed`

  const parts: string[] = []
  if (overdue.length > 0) parts.push(`${overdue.length} overdue`)
  if (dueSoon.length > 0) parts.push(`${dueSoon.length} due soon`)
  if (unconfirmed > 0) parts.push(`${unconfirmed} need their wording confirmed`)
  if (missed > 0) parts.push(`${missed} were missed`)
  if (parts.length === 0) {
    parts.push(`${open} open commitment${open === 1 ? '' : 's'} on track`)
  }
  if (done > 0) parts.push(`${done} done`)
  if (cancelled > 0) parts.push(`${cancelled} cancelled`)

  return {
    total: commitments.length,
    open,
    done,
    missed,
    cancelled,
    unconfirmed,
    overdue,
    dueSoon,
    upcoming,
    someday,
    buckets,
    headline,
    summary: parts.join('; ') + '.'
  }
}

/** The single most urgent open commitment: overdue first, then soonest due. */
export function mostUrgentCommitment(
  commitments: readonly Commitment[],
  now: string
): Commitment | null {
  const overview = commitmentOverview(commitments, now)
  if (overview.overdue.length > 0) return overview.overdue[0] ?? null
  if (overview.dueSoon.length > 0) return overview.dueSoon[0] ?? null
  if (overview.upcoming.length > 0) return overview.upcoming[0] ?? null
  return null
}

/** Count commitments that are open and not yet confirmed (need a wording check). */
export function needsConfirmation(commitments: readonly Commitment[]): number {
  return commitments.filter((commitment) => OPEN_STATUSES.includes(commitment.status) && !commitment.confirmed)
    .length
}

/** Whether any commitment is past its due time. */
export function hasOverdue(commitments: readonly Commitment[], now: string): boolean {
  const nowMs = Date.parse(now)
  if (!Number.isFinite(nowMs)) return false
  return commitments.some((commitment) => {
    if (isResolved(commitment)) return false
    const due = Date.parse(commitment.dueAt)
    return Number.isFinite(due) && due < nowMs
  })
}

/** Days a commitment is past due (0 when not yet due or unparseable). */
export function daysOverdue(commitment: Commitment, now: string): number {
  const due = Date.parse(commitment.dueAt)
  const at = Date.parse(now)
  if (!Number.isFinite(due) || !Number.isFinite(at) || due >= at) return 0
  return Math.floor((at - due) / DAY_MS)
}