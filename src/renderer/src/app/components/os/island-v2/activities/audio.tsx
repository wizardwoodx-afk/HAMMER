/**
 * SelfImpulse — Dynamic Island audio activity.
 *
 * Music / podcast playback — the island's most iconic resident. The
 * compact pill is Apple's exact two-cell layout: album glyph with an
 * animated waveform pair on the leading edge, track title trailing.
 * Long-press expands to the full transport: waveform scrubber, play
 * / pause, skip, and the volume readout.
 *
 * The waveform uses deterministic bars derived from the position
 * seed so tests can assert stable markup; `playing` gates the
 * animation, and every transport control updates the activity live
 * (pause keeps position, skips clamp within [0, duration]).
 */

import { useCallback } from 'react'
import { motion } from 'framer-motion'
import { ISLAND_COLORS, waveformHeights } from '../morph'
import {
  IslandCompactRow,
  IslandControl,
  IslandExpandedCard,
  IslandIcon,
  IslandLabel,
  IslandWaveform
} from '../parts'
import type { ActivityKind, AudioPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { MusicIcon, PauseIcon, PlayIcon, SkipForwardIcon, VolumeHighIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'audio'>

/** The visible waveform bars for the current position (deterministic). */
export function audioWaveform(payload: AudioPayload): number[] {
  const seed = Math.floor(payload.positionSeconds)
  return waveformHeights(seed, 18)
}

/** Position formatted m:ss. */
export function audioPositionLabel(payload: AudioPayload): string {
  const s = Math.max(0, Math.round(payload.positionSeconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/* ------------------------------------------------------------- glyph --- */

function AudioGlyph(_props: { payload: AudioPayload }): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <MusicIcon />
    </span>
  )
}

/* ----------------------------------------------------------- minimal --- */

function AudioMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <MusicIcon />
      </span>
      {payload.playing ? <IslandWaveform levels={[0.4, 0.9, 0.6, 0.8]} width={18} barThickness={1.5} gap={1.5} playing /> : null}
    </span>
  )
}

/* ----------------------------------------------------------- compact --- */

function AudioCompact({ payload, reduced }: TypedSlotProps<Kind>): React.ReactElement {
  const levels = audioWaveform(payload)
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact">
            <MusicIcon />
          </IslandIcon>
          <IslandWaveform
            levels={levels.slice(0, 6)}
            width={30}
            barThickness={2}
            gap={2}
            playing={payload.playing}
            aria-label="Now playing waveform"
          />
        </>
      }
      trailing={
        <motion.span
          animate={reduced ? { opacity: 1 } : undefined}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}
        >
          <IslandLabel tier="compact">{payload.track}</IslandLabel>
          {!payload.playing ? (
            <IslandLabel tier="micro" color={ISLAND_COLORS.inkTertiary}>
              paused
            </IslandLabel>
          ) : null}
        </motion.span>
      }
    />
  )
}

/* ---------------------------------------------------------- expanded --- */

function AudioExpanded({ payload, actions }: TypedSlotProps<Kind>): React.ReactElement {
  const togglePlay = useCallback((): void => {
    actions.update({ ...payload, playing: !payload.playing })
    actions.pulse('light')
  }, [actions, payload])
  const skip = useCallback(
    (delta: number): void => {
      const next = Math.min(
        Math.max(payload.positionSeconds + delta, 0),
        Math.max(payload.durationSeconds - 1, 0)
      )
      actions.update({ ...payload, positionSeconds: next, playing: true })
      actions.pulse('light')
    },
    [actions, payload]
  )
  const skipBack = useCallback((): void => skip(-15), [skip])
  const skipForward = useCallback((): void => skip(15), [skip])
  const progress =
    payload.durationSeconds > 0
      ? Math.min(1, Math.max(0, payload.positionSeconds / payload.durationSeconds))
      : 0

  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded">
            <MusicIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.track}</IslandLabel>
            <IslandLabel tier="expanded-sub">{payload.artist}</IslandLabel>
          </div>
        </>
      }
      controls={
        <>
          <IslandControl aria-label="Back 15 seconds" onPress={skipBack}>
            <span style={{ transform: 'scaleX(-1)', display: 'inline-flex' }}>
              <SkipForwardIcon />
            </span>
          </IslandControl>
          <IslandControl aria-label={payload.playing ? 'Pause' : 'Play'} variant={payload.playing ? 'plain' : 'green'} onPress={togglePlay}>
            {payload.playing ? <PauseIcon /> : <PlayIcon />}
          </IslandControl>
          <IslandControl aria-label="Forward 15 seconds" onPress={skipForward}>
            <SkipForwardIcon />
          </IslandControl>
        </>
      }
    >
      <IslandWaveform
        levels={audioWaveform(payload)}
        width={230}
        barThickness={2.5}
        gap={2.5}
        playing={payload.playing}
        aria-label="Track waveform"
      />
      {/* The scrubber — click a position to seek. */}
      <div
        data-island-scrubber=""
        role="slider"
        aria-label="Track position"
        aria-valuemin={0}
        aria-valuemax={Math.round(payload.durationSeconds)}
        aria-valuenow={Math.round(payload.positionSeconds)}
        tabIndex={0}
        onClick={(event): void => {
          const bounds = event.currentTarget.getBoundingClientRect()
          const fraction = bounds.width > 0 ? (event.clientX - bounds.left) / bounds.width : 0
          const clamped = Math.min(1, Math.max(0, fraction))
          actions.update({
            ...payload,
            positionSeconds: clamped * payload.durationSeconds
          })
          actions.pulse('light')
        }}
        onKeyDown={(event): void => {
          const seek = (delta: number): void => {
            event.preventDefault()
            const next = Math.min(
              Math.max(payload.positionSeconds + delta, 0),
              payload.durationSeconds
            )
            actions.update({ ...payload, positionSeconds: next })
          }
          if (event.key === 'ArrowRight') seek(10)
          if (event.key === 'ArrowLeft') seek(-10)
          if (event.key === 'Home') {
            event.preventDefault()
            actions.update({ ...payload, positionSeconds: 0 })
          }
          if (event.key === 'End') {
            event.preventDefault()
            actions.update({ ...payload, positionSeconds: payload.durationSeconds })
          }
        }}
        style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', cursor: 'pointer' }}
      >
        <IslandLabel tier="micro">{audioPositionLabel(payload)}</IslandLabel>
        <div style={{ flex: '1 1 auto', margin: '0 4px', height: 3, borderRadius: 1.5, background: ISLAND_COLORS.track, position: 'relative', overflow: 'hidden' }}>
          <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${progress * 100}%`, background: ISLAND_COLORS.ink, borderRadius: 1.5 }} />
        </div>
        <IslandLabel tier="micro">{audioPositionLabel({ ...payload, positionSeconds: payload.durationSeconds })}</IslandLabel>
      </div>
      {/* The volume slider — click to set, keyboard steppable. */}
      <div
        data-island-volume=""
        role="slider"
        aria-label="Volume"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(payload.volume * 100)}
        tabIndex={0}
        onClick={(event): void => {
          const bounds = event.currentTarget.getBoundingClientRect()
          const fraction = bounds.width > 0 ? (event.clientX - bounds.left) / bounds.width : 0
          actions.update({ ...payload, volume: Math.min(1, Math.max(0, fraction)) })
        }}
        onKeyDown={(event): void => {
          const step = (delta: number): void => {
            event.preventDefault()
            actions.update({ ...payload, volume: Math.min(1, Math.max(0, payload.volume + delta)) })
          }
          if (event.key === 'ArrowRight') step(0.1)
          if (event.key === 'ArrowLeft') step(-0.1)
        }}
        style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', cursor: 'pointer' }}
      >
        <span style={{ display: 'inline-flex', width: 12, height: 12, color: ISLAND_COLORS.inkSecondary }}>
          <VolumeHighIcon />
        </span>
        <div style={{ flex: '1 1 auto', height: 3, borderRadius: 1.5, background: ISLAND_COLORS.track, position: 'relative', overflow: 'hidden' }}>
          <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${payload.volume * 100}%`, background: ISLAND_COLORS.inkSecondary, borderRadius: 1.5 }} />
        </div>
        <IslandLabel tier="micro">{Math.round(payload.volume * 100)}%</IslandLabel>
      </div>
      <IslandLabel tier="micro">from {payload.source}</IslandLabel>
    </IslandExpandedCard>
  )
}

/* -------------------------------------------------------- registered --- */

export const audioRenderer = defineRenderer<Kind>('audio', {
  title: 'Audio',
  Glyph: AudioGlyph,
  Minimal: AudioMinimal,
  Compact: AudioCompact,
  Expanded: AudioExpanded
})

registerActivityRenderer(audioRenderer)
