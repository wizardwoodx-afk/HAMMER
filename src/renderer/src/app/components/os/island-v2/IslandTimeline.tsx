/**
 * SelfImpulse — <IslandTimeline />.
 *
 * The history surface: a reverse-chronological audit of everything
 * the island has shown — live activities, their phases, their
 * durations — read from the engine's ended records plus the current
 * stack. The enterprise answer to "what happened while I was away":
 * every run, build, delivery and call, with timings.
 *
 * Rows are pure data renders: no live timers, no updates — history
 * is immutable by the time it renders here.
 */

import { forwardRef, useMemo } from 'react'
import { ISLAND_COLORS, ISLAND_FONT_STACK } from './morph'
import { useIslandSelector } from './IslandProvider'
import { getRenderer } from './activities/registry'
import { describePhase } from './engine'
import { formatIslandDuration } from './parts'
import type { ActivityRecord } from './types'

export interface IslandTimelineProps {
  /** Rows to show (default 12). */
  limit?: number
  /** Include the still-live stack (default true). */
  includeLive?: boolean
  'data-testid'?: string
}

/** One timeline row: kind, title, phase badge, duration, updated-at. */
function TimelineRow({ record }: { record: ActivityRecord }): React.ReactElement {
  const renderer = getRenderer(record.kind)
  const accent = renderer?.accent?.(record.payload) ?? ISLAND_COLORS.ink
  const duration = Math.max(0, record.updatedAt - record.startedAt)
  const live = record.phase !== 'ended'
  return (
    <div
      data-timeline-id={record.id}
      data-timeline-phase={record.phase}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '9px 14px',
        borderRadius: 12,
        background: live ? 'rgba(255,255,255,0.05)' : 'transparent',
        borderTop: '1px solid rgba(255,255,255,0.05)'
      }}
    >
      <span
        aria-hidden="true"
        style={{ width: 6, height: 6, borderRadius: 3, background: accent, flex: '0 0 auto', opacity: live ? 1 : 0.45 }}
      />
      <span style={{ fontWeight: 650, fontSize: 12.5, color: ISLAND_COLORS.ink, minWidth: 88 }}>{renderer?.title ?? record.kind}</span>
      <span style={{ fontSize: 11, color: ISLAND_COLORS.inkTertiary, minWidth: 96 }}>{record.id}</span>
      <span
        data-timeline-badge=""
        style={{
          fontSize: 9.5,
          fontWeight: 700,
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
          color: live ? accent : ISLAND_COLORS.inkTertiary,
          border: `1px solid ${live ? accent : 'rgba(255,255,255,0.14)'}`,
          borderRadius: 999,
          padding: '2px 8px',
          flex: '0 0 auto'
        }}
      >
        {describePhase(record.phase)}
      </span>
      <span style={{ marginLeft: 'auto', fontSize: 11, color: ISLAND_COLORS.inkSecondary, fontVariantNumeric: 'tabular-nums' }}>
        {formatIslandDuration(duration / 1000)}
      </span>
    </div>
  )
}

/**
 * The island's history: ended + live records, newest first.
 */
export const IslandTimeline = forwardRef<HTMLDivElement, IslandTimelineProps>(function IslandTimeline(
  { limit = 12, includeLive = true, 'data-testid': testId = 'island-timeline' },
  ref
) {
  const activities = useIslandSelector((s): ActivityRecord[] => s.activities)
  const ended = useIslandSelector((s): ActivityRecord[] => s.ended)

  // The engine's ended list lags its retention window; the store's
  // `ended` mirror is authoritative for the recent tail.
  const rows = useMemo((): ActivityRecord[] => {
    const live = includeLive ? activities : []
    const all = [...live, ...ended]
    return all
      .sort((a, b): number => b.updatedAt - a.updatedAt)
      .slice(0, limit)
  }, [activities, ended, includeLive, limit])

  return (
    <div
      ref={ref}
      data-testid={testId}
      style={{
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 16,
        border: '1px solid rgba(255,255,255,0.07)',
        overflow: 'hidden',
        fontFamily: ISLAND_FONT_STACK,
        minWidth: 420,
        background: 'rgba(255,255,255,0.02)'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 14px' }}>
        <span style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.45)' }}>
          Island timeline
        </span>
        <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>
          {rows.length} {rows.length === 1 ? 'record' : 'records'}
        </span>
      </div>
      {rows.length === 0 ? (
        <div style={{ padding: '20px 16px', fontSize: 12, color: 'rgba(255,255,255,0.35)' }}>
          Nothing yet — the history fills as activities end.
        </div>
      ) : (
        rows.map((record): React.ReactElement => <TimelineRow key={`${record.id}-${record.updatedAt}`} record={record} />)
      )}
    </div>
  )
})
