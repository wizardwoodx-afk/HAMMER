/**
 * SelfImpulse — Dynamic Island charging activity.
 *
 * Battery + charging state: compact carries the bolt glyph + percent
 * pair, expanded shows the battery fill (the capsule with the colored
 * charge level), the minutes-to-full estimate, and the charger
 * source. Charging tints system yellow; full tints green. The fill
 * animates smoothly so every percent step reads as motion, not a
 * jump.
 */

import { ISLAND_COLORS } from '../morph'
import { IslandCompactRow, IslandExpandedCard, IslandIcon, IslandLabel } from '../parts'
import type { ActivityKind, ChargingPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { BatteryChargingIcon, ZapIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'charging'>

/** State → accent. */
export function chargingAccent(payload: ChargingPayload): string {
  switch (payload.state) {
    case 'charging':
      return ISLAND_COLORS.green
    case 'full':
      return ISLAND_COLORS.green
    case 'trickle':
      return ISLAND_COLORS.yellow
    default:
      return ISLAND_COLORS.ink
  }
}

/** Human state label. */
export function chargingStateLabel(payload: ChargingPayload): string {
  switch (payload.state) {
    case 'charging':
      return payload.minutesToFull !== undefined
        ? `${payload.minutesToFull} min to full`
        : 'Charging'
    case 'full':
      return 'Fully charged'
    case 'trickle':
      return 'Trickle charging'
    default:
      return 'Connected'
  }
}

/* ------------------------------------------------------------- glyph --- */

function ChargingGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color: ISLAND_COLORS.green }}>
      <ZapIcon />
    </span>
  )
}

/* ----------------------------------------------------------- minimal --- */

function ChargingMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color: chargingAccent(payload) }}>
        <ZapIcon />
      </span>
      <IslandLabel tier="minimal" color={chargingAccent(payload)}>
        {payload.batteryLevel}%
      </IslandLabel>
    </span>
  )
}

/* ----------------------------------------------------------- compact --- */

function ChargingCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = chargingAccent(payload)
  return (
    <IslandCompactRow
      leading={
        <IslandIcon size="compact" color={accent}>
          <ZapIcon />
        </IslandIcon>
      }
      trailing={
        <IslandLabel tier="compact" color={accent}>
          {payload.batteryLevel}%
        </IslandLabel>
      }
    />
  )
}

/* ---------------------------------------------------------- expanded --- */

function ChargingExpanded({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = chargingAccent(payload)
  const level = Math.min(100, Math.max(0, payload.batteryLevel))
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={accent}>
            <BatteryChargingIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{chargingStateLabel(payload)}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.source !== undefined ? payload.source : 'Charger'} · {payload.state}
            </IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={accent}>
            {level}%
          </IslandLabel>
        </>
      }
    >
      {/* The battery capsule fill. */}
      <div
        role="img"
        aria-label={`Battery at ${level} percent`}
        style={{ display: 'flex', alignItems: 'center', gap: 3, width: '100%' }}
      >
        <div
          style={{
            flex: '1 1 auto',
            height: 14,
            borderRadius: 4,
            border: `1px solid ${ISLAND_COLORS.hairline}`,
            padding: 1.5,
            display: 'flex',
            alignItems: 'center'
          }}
        >
          <div
            style={{
              width: `${level}%`,
              height: '100%',
              borderRadius: 2.5,
              background: accent,
              transition: 'width 300ms ease'
            }}
          />
        </div>
        <span
          aria-hidden="true"
          style={{ width: 2, height: 5, borderRadius: 1, background: ISLAND_COLORS.hairline }}
        />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
        <IslandLabel tier="micro">
          {payload.watts !== undefined ? `${payload.watts} W` : '—'}
        </IslandLabel>
        <IslandLabel tier="micro">{chargingStateLabel(payload)}</IslandLabel>
      </div>
    </IslandExpandedCard>
  )
}

/* -------------------------------------------------------- registered --- */

export const chargingRenderer = defineRenderer<Kind>('charging', {
  title: 'Charging',
  Glyph: ChargingGlyph as unknown as React.ComponentType<{ payload: ChargingPayload }>,
  Minimal: ChargingMinimal,
  Compact: ChargingCompact,
  Expanded: ChargingExpanded,
  accent: chargingAccent
})

registerActivityRenderer(chargingRenderer)
