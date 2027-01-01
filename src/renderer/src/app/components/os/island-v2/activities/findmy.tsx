/**
 * SelfImpulse — Dynamic Island Find My activity.
 *
 * The locate ring: when Find My pings a device, the island shows the
 * device glyph inside a filling ring that completes when the ping
 * returns. Expanded adds the device name, distance and battery
 * readouts. The accent matches the Find My green.
 */

import { ISLAND_COLORS } from '../morph'
import { IslandCompactRow, IslandLabel, IslandRing } from '../parts'
import type { ActivityKind, FindMyPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { RadarIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'findmy'>

export function findMyAccent(payload: FindMyPayload): string {
  if (payload.locateProgress >= 1) return ISLAND_COLORS.green
  return ISLAND_COLORS.blue
}

/* ------------------------------------------------------------- glyph --- */

function FindMyGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color: ISLAND_COLORS.green }}>
      <RadarIcon />
    </span>
  )
}

/* ----------------------------------------------------------- minimal --- */

function FindMyMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '100%' }}>
      <IslandRing progress={payload.locateProgress} size={16} thickness={2} color={findMyAccent(payload)} />
    </span>
  )
}

/* ----------------------------------------------------------- compact --- */

function FindMyCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = findMyAccent(payload)
  return (
    <IslandCompactRow
      leading={
        <IslandRing progress={payload.locateProgress} size={22} thickness={2.5} color={accent} aria-label="Locating">
          <span style={{ display: 'inline-flex', width: 9, height: 9, color: accent }}>
            <RadarIcon />
          </span>
        </IslandRing>
      }
      trailing={
        <IslandLabel tier="compact" color={accent}>
          {payload.deviceName}
        </IslandLabel>
      }
    />
  )
}

/* ---------------------------------------------------------- expanded --- */

function FindMyExpanded({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = findMyAccent(payload)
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
      <IslandRing progress={payload.locateProgress} size={44} thickness={4} color={accent}>
        <span style={{ display: 'inline-flex', width: 18, height: 18, color: accent }}>
          <RadarIcon />
        </span>
      </IslandRing>
      <IslandLabel tier="expanded-title">{payload.deviceName}</IslandLabel>
      <IslandLabel tier="expanded-sub">
        {payload.locateProgress >= 1 ? 'Found' : 'Locating…'}
        {payload.distanceLabel !== undefined ? ` · ${payload.distanceLabel}` : ''}
      </IslandLabel>
      {payload.batteryLabel !== undefined ? (
        <IslandLabel tier="micro">battery {payload.batteryLabel}</IslandLabel>
      ) : null}
    </div>
  )
}

/* -------------------------------------------------------- registered --- */

export const findMyRenderer = defineRenderer<Kind>('findmy', {
  title: 'Find My',
  Glyph: FindMyGlyph as unknown as React.ComponentType<{ payload: FindMyPayload }>,
  Minimal: FindMyMinimal,
  Compact: FindMyCompact,
  Expanded: FindMyExpanded,
  accent: findMyAccent
})

registerActivityRenderer(findMyRenderer)
