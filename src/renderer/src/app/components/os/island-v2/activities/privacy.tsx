/**
 * SelfImpulse — Dynamic Island privacy activity.
 *
 * The camera / microphone in-use indicator: when an app holds a
 * sensor, iOS shows the orange (mic) or green (camera) dot beside the
 * island. This renderer draws both states: the compact pill with the
 * sensor glyph + app name, and the expanded card naming the app and
 * which sensors it holds. It is deliberately quiet — a privacy
 * indicator must inform, never entertain.
 */

import { ISLAND_COLORS } from '../morph'
import { IslandCompactRow, IslandDot, IslandExpandedCard, IslandIcon, IslandLabel } from '../parts'
import type { ActivityKind, PrivacyPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { CameraIcon, MicIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'privacy'>

/** Sensor accent: camera green, microphone orange. */
export function privacyAccent(payload: PrivacyPayload): string {
  if (payload.camera) return ISLAND_COLORS.green
  if (payload.microphone) return ISLAND_COLORS.orange
  return ISLAND_COLORS.ink
}

/** Which glyph the sensors show. */
export function privacyGlyph(payload: PrivacyPayload): React.ReactNode {
  if (payload.camera) return <CameraIcon />
  return <MicIcon />
}

/* ------------------------------------------------------------- glyph --- */

function PrivacyGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <MicIcon />
    </span>
  )
}

/* ----------------------------------------------------------- minimal --- */

function PrivacyMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <IslandDot color={privacyAccent(payload)} pulse size={5} />
    </span>
  )
}

/* ----------------------------------------------------------- compact --- */

function PrivacyCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = privacyAccent(payload)
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={accent}>
            {privacyGlyph(payload)}
          </IslandIcon>
          <IslandDot color={accent} size={4} />
        </>
      }
      trailing={<IslandLabel tier="compact">{payload.appName}</IslandLabel>}
    />
  )
}

/* ---------------------------------------------------------- expanded --- */

function PrivacyExpanded({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = privacyAccent(payload)
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={accent}>
            {privacyGlyph(payload)}
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.appName}</IslandLabel>
            <IslandLabel tier="expanded-sub">is using your</IslandLabel>
          </div>
        </>
      }
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <IslandIcon size="compact" color={payload.camera ? ISLAND_COLORS.green : ISLAND_COLORS.inkTertiary}>
            <CameraIcon />
          </IslandIcon>
          <IslandLabel tier="expanded-sub" color={payload.camera ? ISLAND_COLORS.ink : ISLAND_COLORS.inkTertiary}>
            Camera
          </IslandLabel>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <IslandIcon size="compact" color={payload.microphone ? ISLAND_COLORS.orange : ISLAND_COLORS.inkTertiary}>
            <MicIcon />
          </IslandIcon>
          <IslandLabel tier="expanded-sub" color={payload.microphone ? ISLAND_COLORS.ink : ISLAND_COLORS.inkTertiary}>
            Microphone
          </IslandLabel>
        </div>
      </div>
    </IslandExpandedCard>
  )
}

/* -------------------------------------------------------- registered --- */

export const privacyRenderer = defineRenderer<Kind>('privacy', {
  title: 'Privacy',
  Glyph: PrivacyGlyph as unknown as React.ComponentType<{ payload: PrivacyPayload }>,
  Minimal: PrivacyMinimal,
  Compact: PrivacyCompact,
  Expanded: PrivacyExpanded,
  accent: privacyAccent
})

registerActivityRenderer(privacyRenderer)
