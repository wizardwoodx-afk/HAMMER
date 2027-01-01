/**
 * Handoff inbox queries: filter, search, sort and summarize capsules without
 * touching the originating database. Everything here is pure over capsule
 * records, so the SelfImpulse shell can present an inbox from any source of
 * capsules (database rows, scanned files, or a test fixture).
 */

import type { HandoffCapsule, SurfaceId } from '@co-think/contracts'

export interface InboxQuery {
  /** Restrict to one surface, or null for all. */
  readonly surface?: SurfaceId | null
  /** Restrict to one SelfImpulse mode, or null for all. */
  readonly selfimpulseMode?: 'chat' | 'cowork' | null
  /** Case-insensitive substring over title, summary and open questions. */
  readonly search?: string | null
  readonly limit?: number
  readonly offset?: number
}

export interface InboxCounts {
  readonly total: number
  readonly bySurface: Readonly<Record<SurfaceId, number>>
  readonly byMode: Readonly<{ chat: number; cowork: number }>
  readonly withQuestions: number
}

export interface InboxResult {
  readonly entries: readonly HandoffCapsule[]
  readonly total: number
  readonly counts: InboxCounts
}

const SURFACES: readonly SurfaceId[] = ['home', 'conversation', 'plan', 'activity', 'controls']

function matchesSearch(capsule: HandoffCapsule, needle: string): boolean {
  if (needle.length === 0) return true
  const haystack = [capsule.title, capsule.summary, ...capsule.openQuestions]
    .join('\n')
    .toLowerCase()
  return haystack.includes(needle)
}

/** Count capsules by surface, mode and open-question presence. */
export function inboxCounts(capsules: readonly HandoffCapsule[]): InboxCounts {
  const bySurface = new Map<SurfaceId, number>(SURFACES.map((surface) => [surface, 0]))
  let chat = 0
  let cowork = 0
  let withQuestions = 0
  for (const capsule of capsules) {
    bySurface.set(capsule.surface, (bySurface.get(capsule.surface) ?? 0) + 1)
    if (capsule.selfimpulseMode === 'chat') chat += 1
    else cowork += 1
    if (capsule.openQuestions.length > 0) withQuestions += 1
  }
  return {
    total: capsules.length,
    bySurface: {
      home: bySurface.get('home') ?? 0,
      conversation: bySurface.get('conversation') ?? 0,
      plan: bySurface.get('plan') ?? 0,
      activity: bySurface.get('activity') ?? 0,
      controls: bySurface.get('controls') ?? 0
    },
    byMode: { chat, cowork },
    withQuestions
  }
}

/**
 * Filter, search and sort capsules, then page them. Newest first is the
 * default order; counts are computed over the full filtered set (before
 * paging) so the shell can show "12 of 40" honestly.
 */
export function queryInbox(
  capsules: readonly HandoffCapsule[],
  query: InboxQuery = {}
): InboxResult {
  const needle = (query.search ?? '').trim().toLowerCase()
  const filtered = capsules.filter((capsule) => {
    if (query.surface !== undefined && query.surface !== null && capsule.surface !== query.surface) {
      return false
    }
    if (
      query.selfimpulseMode !== undefined &&
      query.selfimpulseMode !== null &&
      capsule.selfimpulseMode !== query.selfimpulseMode
    ) {
      return false
    }
    return matchesSearch(capsule, needle)
  })
  const sorted = [...filtered].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const offset = Math.max(0, query.offset ?? 0)
  const limit = query.limit !== undefined && query.limit !== null ? Math.max(1, query.limit) : sorted.length
  return {
    entries: sorted.slice(offset, offset + limit),
    total: sorted.length,
    counts: inboxCounts(sorted)
  }
}

/** Group capsules by surface for a tabbed inbox; surfaces keep a fixed order. */
export function groupBySurface(
  capsules: readonly HandoffCapsule[]
): Readonly<Record<SurfaceId, readonly HandoffCapsule[]>> {
  const groups = new Map<SurfaceId, HandoffCapsule[]>(SURFACES.map((surface) => [surface, []]))
  for (const capsule of capsules) {
    groups.get(capsule.surface)?.push(capsule)
  }
  return {
    home: groups.get('home') ?? [],
    conversation: groups.get('conversation') ?? [],
    plan: groups.get('plan') ?? [],
    activity: groups.get('activity') ?? [],
    controls: groups.get('controls') ?? []
  }
}

/** The single most urgent capsule: most open questions, then newest. */
export function mostUrgent(capsules: readonly HandoffCapsule[]): HandoffCapsule | null {
  let best: HandoffCapsule | null = null
  for (const capsule of capsules) {
    if (best === null) {
      best = capsule
      continue
    }
    const questionDelta = capsule.openQuestions.length - best.openQuestions.length
    if (questionDelta > 0 || (questionDelta === 0 && capsule.createdAt > best.createdAt)) {
      best = capsule
    }
  }
  return best
}