/**
 * Commitment timeline: a single chronological audit trail for one commitment,
 * merging its revisions, evidence and drift signals into one ordered list.
 *
 * This is the "show me everything that happened to this promise" view. It is
 * pure over the read models the storage layer already returns, so it works in
 * the main process, in a test, or (with plain records) in the renderer.
 */

import type {
  Commitment,
  CommitmentEvidence,
  CommitmentRevision,
  DriftSignal
} from '@co-think/contracts'

export type TimelineKind =
  | 'created'
  | 'revised'
  | 'evidence'
  | 'signal'
  | 'completed'
  | 'cancelled'

export interface TimelineEvent {
  readonly id: string
  /** ISO timestamp the event refers to. */
  readonly at: string
  readonly kind: TimelineKind
  readonly title: string
  readonly detail: string
  readonly by: 'user' | 'accepted-proposal' | 'system'
  /** Only meaningful for signal events: whether the signal was acknowledged. */
  readonly acknowledged: boolean
}

export interface TimelineInput {
  readonly commitment: Commitment
  readonly revisions?: readonly CommitmentRevision[]
  readonly evidence?: readonly CommitmentEvidence[]
  readonly signals?: readonly DriftSignal[]
}

const REVISION_TITLES: Readonly<Record<CommitmentRevision['field'], string>> = {
  title: 'Title changed',
  detail: 'Detail changed',
  dueAt: 'Due time changed'
}

const EVIDENCE_TITLES: Readonly<Record<CommitmentEvidence['kind'], string>> = {
  'user-statement': 'User statement recorded',
  'approved-extraction': 'Extraction approved',
  artifact: 'Artifact linked',
  observation: 'Observation recorded',
  'scope-check': 'Scope checked'
}

const SIGNAL_TITLES: Readonly<Record<DriftSignal['kind'], string>> = {
  'deadline-moved': 'Deadline moved repeatedly',
  'prerequisite-open': 'Prerequisite still open',
  'artifact-missing': 'Promised artifact missing',
  overdue: 'Commitment overdue',
  unconfirmed: 'Wording needs confirmation'
}

function revisionEvent(revision: CommitmentRevision): TimelineEvent {
  return {
    id: revision.id,
    at: revision.at,
    kind: 'revised',
    title: REVISION_TITLES[revision.field],
    detail: `${revision.from} → ${revision.to}${revision.reason.length > 0 ? ` · ${revision.reason}` : ''}`,
    by: revision.by,
    acknowledged: true
  }
}

function evidenceEvent(evidence: CommitmentEvidence): TimelineEvent {
  return {
    id: evidence.id,
    at: evidence.observedAt,
    kind: 'evidence',
    title: EVIDENCE_TITLES[evidence.kind],
    detail: evidence.scope !== null ? `${evidence.label} (${evidence.scope})` : evidence.label,
    by: 'system',
    acknowledged: true
  }
}

function signalEvent(signal: DriftSignal): TimelineEvent {
  return {
    id: signal.id,
    at: signal.detectedAt,
    kind: 'signal',
    title: `${SIGNAL_TITLES[signal.kind]} · ${signal.severity}`,
    detail: signal.detail,
    by: 'system',
    acknowledged: signal.acknowledgedAt !== null
  }
}

/**
 * Merge revisions, evidence and signals into one chronological list, then
 * anchor it with the commitment's creation (oldest) and, if resolved, its
 * completion/cancellation (newest). Ties break by a fixed kind order so the
 * output is deterministic.
 */
export function commitmentTimeline(input: TimelineInput): readonly TimelineEvent[] {
  const { commitment } = input
  const events: TimelineEvent[] = []

  events.push({
    id: `${commitment.id}:created`,
    at: commitment.createdAt,
    kind: 'created',
    title: 'Commitment created',
    detail: commitment.statement.length > 0 ? commitment.statement : commitment.title,
    by: 'system',
    acknowledged: true
  })

  for (const revision of input.revisions ?? []) events.push(revisionEvent(revision))
  for (const evidence of input.evidence ?? []) events.push(evidenceEvent(evidence))
  for (const signal of input.signals ?? []) events.push(signalEvent(signal))

  if (commitment.status === 'done' && commitment.completedAt !== null) {
    events.push({
      id: `${commitment.id}:completed`,
      at: commitment.completedAt,
      kind: 'completed',
      title: 'Commitment completed',
      detail: commitment.outcomeNote ?? '',
      by: 'user',
      acknowledged: true
    })
  } else if (commitment.status === 'cancelled') {
    events.push({
      id: `${commitment.id}:cancelled`,
      at: commitment.updatedAt,
      kind: 'cancelled',
      title: 'Commitment cancelled',
      detail: commitment.outcomeNote ?? '',
      by: 'user',
      acknowledged: true
    })
  }

  const kindOrder: Readonly<Record<TimelineKind, number>> = {
    created: 0,
    revised: 1,
    evidence: 2,
    signal: 3,
    completed: 4,
    cancelled: 4
  }

  return events.sort((a, b) => {
    const atDelta = a.at.localeCompare(b.at)
    if (atDelta !== 0 && Number.isFinite(Date.parse(a.at)) && Number.isFinite(Date.parse(b.at))) {
      return Date.parse(a.at) - Date.parse(b.at)
    }
    if (atDelta !== 0) return atDelta
    return kindOrder[a.kind] - kindOrder[b.kind]
  })
}

/** Count the timeline events of each kind (handy for badges). */
export function timelineCounts(events: readonly TimelineEvent[]): Readonly<Record<TimelineKind, number>> {
  const counts: Record<TimelineKind, number> = {
    created: 0,
    revised: 0,
    evidence: 0,
    signal: 0,
    completed: 0,
    cancelled: 0
  }
  for (const event of events) counts[event.kind] += 1
  return counts
}

/** Only the drift signals in a timeline (the things that need attention). */
export function timelineSignals(events: readonly TimelineEvent[]): readonly TimelineEvent[] {
  return events.filter((event) => event.kind === 'signal' && !event.acknowledged)
}