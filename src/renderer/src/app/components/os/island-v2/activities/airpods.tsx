/**
 * SelfImpulse — Dynamic Island AirPods activity.
 *
 * The connection card: the earbud glyph + the tri-battery readout
 * (left, right, case) Apple shows for two seconds after connecting.
 * Compact carries the glyph + the lowest bud battery; expanded shows
 * the three-cell battery meter with the case charging bolt.
 */

import { ISLAND_COLORS } from '../morph'
import { IslandCompactRow, IslandExpandedCard, IslandIcon, IslandLabel } from '../parts'
import type { ActivityKind, AirPodsPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { BatteryChargingIcon, HeadphonesIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'airpods'>

/** Lowest of the two buds — what compact shows. */
export function lowestBudBattery(payload: AirPodsPayload): number {
  return Math.min(payload.leftBattery, payload.rightBattery)
}

export function airPodsAccent(payload: AirPodsPayload): string {
  if (payload.state === 'connected' || payload.state === 'listening') return ISLAND_COLORS.green
  if (lowestBudBattery(payload) <= 15) return ISLAND_COLORS.red
  return ISLAND_COLORS.ink
}

export function airPodsStateLabel(payload: AirPodsPayload): string {
  switch (payload.state) {
    case 'connected':
      return 'Connected'
    case 'connecting':
      return 'Connecting…'
    case 'listening':
      return 'Listening'
    case 'in-case':
      return 'In case'
  }
}

/** One battery cell for the expanded tri-meter. */
function BatteryCell({
  label,
  level,
  charging
}: {
  label: string
  level: number
  charging: boolean
}): React.ReactElement {
  const color = level <= 15 ? ISLAND_COLORS.red : level <= 30 ? ISLAND_COLORS.orange : ISLAND_COLORS.green
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, flex: '1 1 auto', minWidth: 0 }}>
      <div
        style={{
          width: '70%',
          height: 9,
          borderRadius: 3,
          border: `1px solid ${ISLAND_COLORS.hairline}`,
          padding: 1,
          display: 'flex',
          alignItems: 'center'
        }}
        role="img"
        aria-label={`${label} ${level}%`}
      >
        <div style={{ width: `${Math.min(100, Math.max(0, level))}%`, height: '100%', background: color, borderRadius: 2 }} />
      </div>
      <IslandLabel tier="micro">
        {label} {level}%{charging ? ' ⚡' : ''}
      </IslandLabel>
    </div>
  )
}

/* ------------------------------------------------------------- glyph --- */

function AirPodsGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <HeadphonesIcon />
    </span>
  )
}

function AirPodsMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <HeadphonesIcon />
      </span>
      <IslandLabel tier="minimal">{lowestBudBattery(payload)}%</IslandLabel>
    </span>
  )
}

function AirPodsCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={airPodsAccent(payload)}>
            <HeadphonesIcon />
          </IslandIcon>
          <IslandLabel tier="compact">{payload.model}</IslandLabel>
        </>
      }
      trailing={
        <IslandLabel tier="compact" color={airPodsAccent(payload)}>
          {lowestBudBattery(payload)}%
        </IslandLabel>
      }
    />
  )
}

function AirPodsExpanded({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={airPodsAccent(payload)}>
            <HeadphonesIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.model}</IslandLabel>
            <IslandLabel tier="expanded-sub">{airPodsStateLabel(payload)}</IslandLabel>
          </div>
          {payload.caseCharging ? (
            <IslandIcon size="compact" color={ISLAND_COLORS.green}>
              <BatteryChargingIcon />
            </IslandIcon>
          ) : null}
        </>
      }
    >
      <div style={{ display: 'flex', gap: 10, width: '100%' }}>
        <BatteryCell label="L" level={payload.leftBattery} charging={false} />
        <BatteryCell label="R" level={payload.rightBattery} charging={false} />
        <BatteryCell label="case" level={payload.caseBattery} charging={payload.caseCharging} />
      </div>
    </IslandExpandedCard>
  )
}

/* -------------------------------------------------------- registered --- */

export const airPodsRenderer = defineRenderer<Kind>('airpods', {
  title: 'AirPods',
  Glyph: AirPodsGlyph as unknown as React.ComponentType<{ payload: AirPodsPayload }>,
  Minimal: AirPodsMinimal,
  Compact: AirPodsCompact,
  Expanded: AirPodsExpanded,
  accent: airPodsAccent
})

registerActivityRenderer(airPodsRenderer)
