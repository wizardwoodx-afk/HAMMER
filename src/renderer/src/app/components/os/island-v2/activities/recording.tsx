/**
 * SelfImpulse — Dynamic Island recording + voice-memo activities.
 *
 * Two recorders sharing one module (same red DNA):
 *
 *   - `recording` — screen recording: the red pulsing indicator with
 *     the elapsed clock. iOS shows exactly this: red glyph, time,
 *     pulse. The expanded card adds the frame count stat.
 *   - `voice-memo` — voice memo: the pulsing waveform + duration;
 *     expanded shows the live waveform strip and the stop control.
 *
 * Both auto-pulse their red dot — the *only* place the island is
 * allowed to blink, because recording indicators carry legal weight.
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
  IslandWaveform
} from '../parts'
import type {
  ActivityKind,
  RecordingPayload,
  VoiceMemoPayload
} from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { MicIcon, RecordingIcon, StopIcon } from '../../icons'

type RecordingKind = Extract<ActivityKind, 'recording'>
type VoiceKind = Extract<ActivityKind, 'voice-memo'>

/* ------------------------------------------------ screen recording ----- */

export function recordingGlyphNode(): React.ReactNode {
  return <RecordingIcon />
}

function RecordingGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color: ISLAND_COLORS.red }}>
      <RecordingIcon />
    </span>
  )
}

function RecordingMinimal({ payload }: TypedSlotProps<RecordingKind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <motion.span
        animate={{ opacity: [1, 0.35, 1] }}
        transition={{ duration: 1.6, repeat: Infinity, ease: 'easeInOut' }}
        style={{ width: 6, height: 6, borderRadius: 3, background: ISLAND_COLORS.red }}
      />
      <IslandLabel tier="minimal" color={ISLAND_COLORS.red}>
        {formatIslandDuration(payload.elapsedSeconds)}
      </IslandLabel>
    </span>
  )
}

function RecordingCompact({ payload }: TypedSlotProps<RecordingKind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <motion.span
          animate={{ opacity: [1, 0.35, 1] }}
          transition={{ duration: 1.6, repeat: Infinity, ease: 'easeInOut' }}
          style={{ width: 8, height: 8, borderRadius: 4, background: ISLAND_COLORS.red, flex: '0 0 auto' }}
          aria-label="Recording"
        />
      }
      trailing={
        <IslandLabel tier="compact" color={ISLAND_COLORS.red}>
          {formatIslandDuration(payload.elapsedSeconds)}
        </IslandLabel>
      }
    />
  )
}

function RecordingExpanded({ payload, actions }: TypedSlotProps<RecordingKind>): React.ReactElement {
  const stop = useCallback((): void => {
    actions.end()
    actions.pulse('heavy')
  }, [actions])
  return (
    <IslandExpandedCard
      header={
        <>
          <motion.span
            animate={{ opacity: [1, 0.35, 1] }}
            transition={{ duration: 1.6, repeat: Infinity, ease: 'easeInOut' }}
            style={{ width: 10, height: 10, borderRadius: 5, background: ISLAND_COLORS.red, flex: '0 0 auto' }}
          />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">Screen Recording</IslandLabel>
            <IslandLabel tier="expanded-sub">Recording the screen</IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={ISLAND_COLORS.red}>
            {formatIslandDuration(payload.elapsedSeconds)}
          </IslandLabel>
        </>
      }
      controls={
        <IslandControl aria-label="Stop recording" variant="red" onPress={stop}>
          <StopIcon />
        </IslandControl>
      }
    >
      <IslandLabel tier="expanded-sub">
        {payload.frames !== undefined ? `${payload.frames.toLocaleString()} frames captured` : 'Recording in progress'}
      </IslandLabel>
    </IslandExpandedCard>
  )
}

export const recordingRenderer = defineRenderer<RecordingKind>('recording', {
  title: 'Screen Recording',
  Glyph: RecordingGlyph as unknown as React.ComponentType<{ payload: RecordingPayload }>,
  Minimal: RecordingMinimal,
  Compact: RecordingCompact,
  Expanded: RecordingExpanded,
  accent: (): string => ISLAND_COLORS.red
})

registerActivityRenderer(recordingRenderer)

/* ------------------------------------------------------ voice memo ---- */

function VoiceMemoGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color: ISLAND_COLORS.red }}>
      <MicIcon />
    </span>
  )
}

function VoiceMemoMinimal({ payload }: TypedSlotProps<VoiceKind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color: ISLAND_COLORS.red }}>
        <MicIcon />
      </span>
      <IslandLabel tier="minimal" color={ISLAND_COLORS.red}>
        {formatIslandDuration(payload.elapsedSeconds)}
      </IslandLabel>
    </span>
  )
}

function VoiceMemoCompact({ payload }: TypedSlotProps<VoiceKind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color: ISLAND_COLORS.red }}>
          <MicIcon />
        </span>
      }
      trailing={
        <>
          <IslandWaveform levels={payload.levels.slice(-5)} width={26} barThickness={2} gap={2} color={ISLAND_COLORS.red} playing />
          <IslandLabel tier="compact" color={ISLAND_COLORS.red}>
            {formatIslandDuration(payload.elapsedSeconds)}
          </IslandLabel>
        </>
      }
    />
  )
}

function VoiceMemoExpanded({ payload, actions }: TypedSlotProps<VoiceKind>): React.ReactElement {
  const stop = useCallback((): void => {
    actions.end()
    actions.pulse('heavy')
  }, [actions])
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={ISLAND_COLORS.red}>
            <MicIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">Voice Memo</IslandLabel>
            <IslandLabel tier="expanded-sub">New recording</IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={ISLAND_COLORS.red}>
            {formatIslandDuration(payload.elapsedSeconds)}
          </IslandLabel>
        </>
      }
      controls={
        <IslandControl aria-label="Stop recording" variant="red" onPress={stop}>
          <StopIcon />
        </IslandControl>
      }
    >
      <IslandWaveform
        levels={payload.levels}
        width={230}
        barThickness={2.5}
        gap={2.5}
        color={ISLAND_COLORS.red}
        playing
        aria-label="Recording waveform"
      />
    </IslandExpandedCard>
  )
}

export const voiceMemoRenderer = defineRenderer<VoiceKind>('voice-memo', {
  title: 'Voice Memo',
  Glyph: VoiceMemoGlyph as unknown as React.ComponentType<{ payload: VoiceMemoPayload }>,
  Minimal: VoiceMemoMinimal,
  Compact: VoiceMemoCompact,
  Expanded: VoiceMemoExpanded,
  accent: (): string => ISLAND_COLORS.red
})

registerActivityRenderer(voiceMemoRenderer)
