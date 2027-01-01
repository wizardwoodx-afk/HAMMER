/**
 * SelfImpulse — Dynamic Island Face ID activity.
 *
 * The authentication moment: the island blooms to reveal the Face ID
 * mark while the scan ring fills; success morphs to the green
 * checkmark and the purpose line; failure shakes red then collapses.
 * The compact presentation is the scan ring alone with the purpose
 * glyph — Apple never shows a label for Face ID.
 *
 * The scan ring animates from `scanProgress` (0..1) — the engine
 * drives it, the renderer only draws. `authenticated` ends the
 * activity automatically after the checkmark settles (the effect
 * below), so the island returns to rest exactly like iOS.
 */

import { useEffect } from 'react'
import { motion } from 'framer-motion'
import { ISLAND_COLORS } from '../morph'
import { IslandCompactRow, IslandIcon, IslandLabel, IslandRing } from '../parts'
import type { ActivityKind, FaceIdPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { CheckIcon, FingerprintIcon, ScanIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'faceid'>

/** Status → accent. */
export function faceIdAccent(payload: FaceIdPayload): string {
  switch (payload.status) {
    case 'authenticated':
      return ISLAND_COLORS.green
    case 'failed':
      return ISLAND_COLORS.red
    case 'locked-out':
      return ISLAND_COLORS.red
    default:
      return ISLAND_COLORS.blue
  }
}

/* ------------------------------------------------------------- glyph --- */

function FaceIdGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <FingerprintIcon />
    </span>
  )
}

/* ----------------------------------------------------------- minimal --- */

function FaceIdMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '100%' }}>
      <IslandRing progress={payload.scanProgress} size={16} thickness={2} color={faceIdAccent(payload)} />
    </span>
  )
}

/* ----------------------------------------------------------- compact --- */

function FaceIdCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = faceIdAccent(payload)
  return (
    <IslandCompactRow
      leading={
        <IslandRing progress={payload.scanProgress} size={22} thickness={2.5} color={accent} aria-label="Face ID scan">
          <span style={{ display: 'inline-flex', width: 9, height: 9, color: accent }}>
            <ScanIcon />
          </span>
        </IslandRing>
      }
      trailing={
        <IslandLabel tier="compact" color={accent}>
          {payload.status === 'authenticated' ? 'Done' : payload.purpose}
        </IslandLabel>
      }
    />
  )
}

/* ---------------------------------------------------------- expanded --- */

function FaceIdExpanded({ payload, actions, reduced }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = faceIdAccent(payload)
  // Auto-dismiss the activity once the checkmark has been seen.
  useEffect((): (() => void) => {
    if (payload.status !== 'authenticated') return (): void => undefined
    const t = setTimeout((): void => {
      actions.end()
    }, 700)
    return (): void => {
      clearTimeout(t)
    }
  }, [payload.status, actions])

  return (
    <div
      data-island-expanded=""
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        width: '100%',
        height: '100%',
        padding: '12px 18px'
      }}
    >
      <motion.div
        animate={
          reduced
            ? { x: 0 }
            : payload.status === 'failed'
              ? { x: [0, -6, 6, -3, 0] }
              : { x: 0 }
        }
        transition={{ duration: 0.4 }}
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      >
        {payload.status === 'authenticated' ? (
          <IslandIcon size="expanded" color={ISLAND_COLORS.green}>
            <CheckIcon />
          </IslandIcon>
        ) : (
          <IslandRing progress={payload.scanProgress} size={44} thickness={4} color={accent}>
            <span style={{ display: 'inline-flex', width: 18, height: 18, color: accent }}>
              <ScanIcon />
            </span>
          </IslandRing>
        )}
      </motion.div>
      <IslandLabel tier="expanded-sub" color={ISLAND_COLORS.ink}>
        {payload.status === 'authenticated'
          ? `Face ID · ${payload.purpose}`
          : payload.status === 'failed'
            ? 'Face ID not recognized'
            : payload.status === 'locked-out'
              ? 'Face ID locked'
              : `Scanning for ${payload.purpose}…`}
      </IslandLabel>
    </div>
  )
}

/* -------------------------------------------------------- registered --- */

export const faceIdRenderer = defineRenderer<Kind>('faceid', {
  title: 'Face ID',
  Glyph: FaceIdGlyph as unknown as React.ComponentType<{ payload: FaceIdPayload }>,
  Minimal: FaceIdMinimal,
  Compact: FaceIdCompact,
  Expanded: FaceIdExpanded,
  accent: faceIdAccent
})

registerActivityRenderer(faceIdRenderer)
