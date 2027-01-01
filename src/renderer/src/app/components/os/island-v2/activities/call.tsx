/**
 * SelfImpulse — Dynamic Island call activity.
 *
 * The signature iOS experience: an ongoing call collapses the island
 * to a compact pill with a green monogram + running clock, and
 * long-press expands to full controls — mute, FaceTime video, end.
 * The dialing/ringing/active status machine drives both the compact
 * accent and the expanded status line; mute and video are live
 * controls that update the activity through `actions.update`, and
 * end-call ends it with a heavy haptic.
 */

import { useCallback, useState } from 'react'
import { motion } from 'framer-motion'
import { ISLAND_COLORS } from '../morph'
import {
  formatIslandDuration,
  IslandAvatar,
  IslandCompactRow,
  IslandControl,
  IslandExpandedCard,
  IslandLabel
} from '../parts'
import type { ActivityKind, CallPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { MicIcon, MicOffIcon, PhoneIcon, VideoIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'call'>

/** Monogram initials for a caller name. */
export function callerInitials(payload: CallPayload): string {
  if (payload.initials !== undefined) return payload.initials
  return payload.caller
    .split(/\s+/)
    .map((w): string => w.charAt(0))
    .join('')
    .slice(0, 2)
}

/** The status line the expanded card shows. */
export function callStatusLine(payload: CallPayload): string {
  switch (payload.status) {
    case 'dialing':
      return 'Calling…'
    case 'ringing':
      return 'Ringing…'
    case 'failed':
      return 'Call Failed'
    case 'ended':
      return 'Call Ended'
    default:
      return payload.service
  }
}

/* ------------------------------------------------------------- glyph --- */

function CallGlyph({ payload }: { payload: CallPayload }): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color: ISLAND_COLORS.green }}>
      {payload.muted ? <MicOffIcon /> : <PhoneIcon />}
    </span>
  )
}

/* ----------------------------------------------------------- minimal --- */

function CallMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color: ISLAND_COLORS.green }}>
        <PhoneIcon />
      </span>
      <IslandLabel tier="minimal" color={ISLAND_COLORS.green}>
        {formatIslandDuration(payload.elapsedSeconds)}
      </IslandLabel>
    </span>
  )
}

/* ----------------------------------------------------------- compact --- */

function CallCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={<IslandAvatar initials={callerInitials(payload)} size={22} />}
      trailing={
        <IslandLabel tier="compact" color={ISLAND_COLORS.green}>
          {formatIslandDuration(payload.elapsedSeconds)}
        </IslandLabel>
      }
    />
  )
}

/* ---------------------------------------------------------- expanded --- */

/** The DTMF keypad Apple shows on an in-call expanded card. */
const KEYPAD: ReadonlyArray<readonly string[]> = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  ['*', '0', '#']
]

function CallExpanded({ payload, actions, reduced }: TypedSlotProps<Kind>): React.ReactElement {
  const initials = callerInitials(payload)
  const [dialed, setDialed] = useState<string>('')
  const toggleMute = useCallback((): void => {
    actions.update({ ...payload, muted: !payload.muted })
    actions.pulse('light')
  }, [actions, payload])
  const toggleVideo = useCallback((): void => {
    actions.update({ ...payload, video: !payload.video })
    actions.pulse('light')
  }, [actions, payload])
  const endCall = useCallback((): void => {
    actions.update({ ...payload, status: 'ended' })
    actions.end()
    actions.pulse('heavy')
  }, [actions, payload])
  const dialDigit = useCallback(
    (digit: string): void => {
      setDialed((d): string => (d.length >= 12 ? d : d + digit))
      actions.pulse('rigid')
    },
    [actions]
  )

  return (
    <IslandExpandedCard
      header={
        <>
          <IslandAvatar initials={initials} size={28} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.caller}</IslandLabel>
            <IslandLabel tier="expanded-sub">{callStatusLine(payload)}</IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={ISLAND_COLORS.green}>
            {formatIslandDuration(payload.elapsedSeconds)}
          </IslandLabel>
        </>
      }
      controls={
        <>
          <IslandControl aria-label="Mute" variant={payload.muted ? 'green' : 'plain'} onPress={toggleMute}>
            {payload.muted ? <MicOffIcon /> : <MicIcon />}
          </IslandControl>
          <IslandControl aria-label="FaceTime video" variant={payload.video ? 'green' : 'plain'} onPress={toggleVideo}>
            <VideoIcon />
          </IslandControl>
          <IslandControl aria-label="End call" variant="red" onPress={endCall}>
            <span style={{ transform: 'rotate(135deg)', display: 'inline-flex' }}>
              <PhoneIcon />
            </span>
          </IslandControl>
        </>
      }
    >
      <IslandLabel tier="expanded-sub">
        {payload.participants !== undefined && payload.participants > 1
          ? `${payload.participants} participants on ${payload.service}`
          : `${payload.service} · ${payload.video ? 'video' : 'audio'}`}
      </IslandLabel>
      <motion.div
        aria-hidden="true"
        animate={
          reduced
            ? { opacity: 0.4 }
            : payload.status === 'active'
              ? { opacity: [0.35, 0.8, 0.35] }
              : { opacity: 0.35 }
        }
        transition={reduced ? { duration: 0 } : { duration: 2, repeat: Infinity, ease: 'easeInOut' }}
        style={{ height: 2, borderRadius: 1, background: ISLAND_COLORS.green, width: '100%' }}
      />
      {/* The DTMF keypad — dial extension digits while on the line. */}
      <div data-island-keypad="" style={{ display: 'flex', flexDirection: 'column', gap: 4, width: '100%', alignItems: 'center' }}>
        <span data-dtmf-display="" style={{ fontSize: 9.5, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: ISLAND_COLORS.inkTertiary }}>
          {dialed.length > 0 ? dialed : 'keypad'}
        </span>
        {KEYPAD.map((row, i): React.ReactElement => (
          <div key={i} style={{ display: 'flex', gap: 6 }}>
            {row.map((digit): React.ReactElement => (
              <button
                key={digit}
                type="button"
                data-dtmf-key={digit}
                aria-label={`Dial ${digit}`}
                onClick={(): void => dialDigit(digit)}
                style={{
                  width: 26,
                  height: 20,
                  borderRadius: 10,
                  border: 'none',
                  background: ISLAND_COLORS.hairline,
                  color: ISLAND_COLORS.ink,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  padding: 0
                }}
              >
                {digit}
              </button>
            ))}
          </div>
        ))}
      </div>
    </IslandExpandedCard>
  )
}

/* -------------------------------------------------------- registered --- */

export const callRenderer = defineRenderer<Kind>('call', {
  title: 'Call',
  Glyph: CallGlyph,
  Minimal: CallMinimal,
  Compact: CallCompact,
  Expanded: CallExpanded,
  accent: (): string => ISLAND_COLORS.green
})

registerActivityRenderer(callRenderer)
