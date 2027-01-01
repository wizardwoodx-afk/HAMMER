/**
 * SelfImpulse — Dynamic Island timer + stopwatch activities.
 *
 * The countdown timer is the island's interactive showcase: the
 * compact pill carries a shrinking progress ring around the
 * remaining minutes, and the expanded card exposes Apple's exact
 * control trio — Pause/Resume, +1 min, Stop. The stopwatch variant
 * counts up with lap tracking instead.
 *
 * Both compute their labels from payload seconds only (no wall clock
 * dependency inside renderers) so tests are deterministic.
 */

import { useCallback } from 'react'
import { motion } from 'framer-motion'
import { ISLAND_COLORS } from '../morph'
import {
  formatIslandDuration,
  IslandCompactRow,
  IslandControl,
  IslandExpandedCard,
  IslandIcon,
  IslandLabel,
  IslandRing
} from '../parts'
import type { ActivityKind, StopwatchPayload, TimerPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { PauseIcon, PlayIcon, PlusIcon, StopIcon, StopwatchIcon, TimerIcon } from '../../icons'

type TimerKind = Extract<ActivityKind, 'timer'>
type StopwatchKind = Extract<ActivityKind, 'stopwatch'>

/** Remaining mm:ss for the compact + expanded labels. */
export function timerRemainingLabel(payload: TimerPayload): string {
  return formatIslandDuration(payload.remainingSeconds)
}

/** The ring fraction — remaining over total. */
export function timerRingProgress(payload: TimerPayload): number {
  if (payload.totalSeconds <= 0) return 0
  return Math.min(1, Math.max(0, payload.remainingSeconds / payload.totalSeconds))
}

/* ------------------------------------------------------- timer glyph --- */

function TimerGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <TimerIcon />
    </span>
  )
}

function TimerMinimal({ payload }: TypedSlotProps<TimerKind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <TimerIcon />
      </span>
      <IslandLabel tier="minimal">{timerRemainingLabel(payload)}</IslandLabel>
    </span>
  )
}

function TimerCompact({ payload }: TypedSlotProps<TimerKind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <IslandRing progress={timerRingProgress(payload)} size={22} thickness={2.5} aria-label="Timer progress">
          <span style={{ fontSize: 9, fontWeight: 700 }}>
            {Math.ceil(payload.remainingSeconds / 60)}
          </span>
        </IslandRing>
      }
      trailing={
        <IslandLabel tier="compact" color={ISLAND_COLORS.orange}>
          {timerRemainingLabel(payload)}
        </IslandLabel>
      }
    />
  )
}

function TimerExpanded({ payload, actions }: TypedSlotProps<TimerKind>): React.ReactElement {
  const togglePause = useCallback((): void => {
    actions.update({ ...payload, running: !payload.running })
    actions.pulse('light')
  }, [actions, payload])
  const addMinute = useCallback((): void => {
    const remaining = payload.remainingSeconds + 60
    actions.update({
      ...payload,
      remainingSeconds: remaining,
      totalSeconds: Math.max(payload.totalSeconds, remaining),
      endsAt: payload.endsAt !== undefined ? payload.endsAt + 60_000 : undefined
    })
    actions.pulse('medium')
  }, [actions, payload])
  const stop = useCallback((): void => {
    actions.update({ ...payload, remainingSeconds: 0, running: false })
    actions.end()
    actions.pulse('warning')
  }, [actions, payload])

  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded">
            <TimerIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.label}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.running ? 'Running' : 'Paused'}
              {payload.sound !== undefined ? ` · ${payload.sound}` : ''}
            </IslandLabel>
          </div>
          <IslandRing progress={timerRingProgress(payload)} size={38} thickness={3.5} color={ISLAND_COLORS.orange}>
            <IslandLabel tier="minimal" color={ISLAND_COLORS.ink}>
              {Math.ceil(payload.remainingSeconds / 60)}m
            </IslandLabel>
          </IslandRing>
        </>
      }
      controls={
        <>
          <IslandControl aria-label={payload.running ? 'Pause timer' : 'Resume timer'} onPress={togglePause}>
            {payload.running ? <PauseIcon /> : <PlayIcon />}
          </IslandControl>
          <IslandControl aria-label="Add one minute" onPress={addMinute}>
            <PlusIcon />
          </IslandControl>
          <IslandControl aria-label="Stop timer" variant="red" onPress={stop}>
            <StopIcon />
          </IslandControl>
        </>
      }
    >
      <IslandLabel tier="numeric" color={ISLAND_COLORS.orange}>
        {timerRemainingLabel(payload)}
      </IslandLabel>
      {payload.endsAt !== undefined ? (
        <IslandLabel tier="expanded-sub">
          Ends {new Date(payload.endsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        </IslandLabel>
      ) : null}
    </IslandExpandedCard>
  )
}

export const timerRenderer = defineRenderer<TimerKind>('timer', {
  title: 'Timer',
  Glyph: TimerGlyph as unknown as React.ComponentType<{ payload: TimerPayload }>,
  Minimal: TimerMinimal,
  Compact: TimerCompact,
  Expanded: TimerExpanded,
  accent: (): string => ISLAND_COLORS.orange
})

registerActivityRenderer(timerRenderer)

/* ---------------------------------------------------- stopwatch ------- */

function StopwatchGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <StopwatchIcon />
    </span>
  )
}

function StopwatchMinimal({ payload }: TypedSlotProps<StopwatchKind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <StopwatchIcon />
      </span>
      <IslandLabel tier="minimal">{formatIslandDuration(payload.elapsedSeconds)}</IslandLabel>
    </span>
  )
}

function StopwatchCompact({ payload }: TypedSlotProps<StopwatchKind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <span style={{ display: 'inline-flex', width: 15, height: 15, alignItems: 'center', justifyContent: 'center' }}>
          <StopwatchIcon />
        </span>
      }
      trailing={
        <IslandLabel tier="compact" color={ISLAND_COLORS.orange}>
          {formatIslandDuration(payload.elapsedSeconds)}
        </IslandLabel>
      }
    />
  )
}

function StopwatchExpanded({ payload, actions }: TypedSlotProps<StopwatchKind>): React.ReactElement {
  const toggle = useCallback((): void => {
    actions.update({ ...payload, running: !payload.running })
    actions.pulse('light')
  }, [actions, payload])
  const lap = useCallback((): void => {
    actions.update({ ...payload, laps: payload.laps + 1, lastLapSeconds: payload.elapsedSeconds })
    actions.pulse('medium')
  }, [actions, payload])
  const stop = useCallback((): void => {
    actions.update({ ...payload, running: false })
    actions.end()
    actions.pulse('warning')
  }, [actions, payload])

  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded">
            <StopwatchIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.label}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.running ? 'Running' : 'Stopped'} · {payload.laps} {payload.laps === 1 ? 'lap' : 'laps'}
            </IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={ISLAND_COLORS.orange}>
            {formatIslandDuration(payload.elapsedSeconds)}
          </IslandLabel>
        </>
      }
      controls={
        <>
          <IslandControl aria-label={payload.running ? 'Pause stopwatch' : 'Resume stopwatch'} onPress={toggle}>
            {payload.running ? <PauseIcon /> : <PlayIcon />}
          </IslandControl>
          <IslandControl aria-label="Record lap" variant="green" onPress={lap}>
            <PlusIcon />
          </IslandControl>
          <IslandControl aria-label="Stop stopwatch" variant="red" onPress={stop}>
            <StopIcon />
          </IslandControl>
        </>
      }
    >
      <motion.div
        aria-hidden="true"
        style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}
        animate={{ opacity: 1 }}
      >
        <IslandLabel tier="micro">last lap</IslandLabel>
        <IslandLabel tier="expanded-sub" color={ISLAND_COLORS.ink}>
          {payload.lastLapSeconds !== undefined ? formatIslandDuration(payload.lastLapSeconds) : '—'}
        </IslandLabel>
        <IslandLabel tier="micro">best</IslandLabel>
        <IslandLabel tier="expanded-sub" color={ISLAND_COLORS.ink}>
          {payload.bestLapSeconds !== undefined ? formatIslandDuration(payload.bestLapSeconds) : '—'}
        </IslandLabel>
      </motion.div>
    </IslandExpandedCard>
  )
}

export const stopwatchRenderer = defineRenderer<StopwatchKind>('stopwatch', {
  title: 'Stopwatch',
  Glyph: StopwatchGlyph as unknown as React.ComponentType<{ payload: StopwatchPayload }>,
  Minimal: StopwatchMinimal,
  Compact: StopwatchCompact,
  Expanded: StopwatchExpanded,
  accent: (): string => ISLAND_COLORS.orange
})

registerActivityRenderer(stopwatchRenderer)
