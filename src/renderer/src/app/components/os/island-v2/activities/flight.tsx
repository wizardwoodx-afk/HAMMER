/**
 * SelfImpulse — Dynamic Island flight activity.
 *
 * Flight tracker in the Flighty mould: compact carries the plane
 * glyph + flight number, expanded is the boarding-pass strip —
 * origin/airport codes, the route arc with a plane riding the
 * progress, altitude + speed data grains, and gate/terminal when
 * known. Delayed flights tint the accent orange; cancelled red.
 */

import { ISLAND_COLORS } from '../morph'
import { IslandKeyValue, IslandRoute } from '../parts'
import { IslandCompactRow, IslandExpandedCard, IslandIcon, IslandLabel } from '../parts'
import type { ActivityKind, FlightPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { CompassIcon, RocketIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'flight'>

/** Status → accent. */
export function flightAccent(payload: FlightPayload): string {
  if (payload.status === 'cancelled') return ISLAND_COLORS.red
  if (payload.status === 'delayed') return ISLAND_COLORS.orange
  if (payload.status === 'landed') return ISLAND_COLORS.green
  return ISLAND_COLORS.blue
}

/** Human status line. */
export function flightStatusLabel(payload: FlightPayload): string {
  switch (payload.status) {
    case 'scheduled':
      return 'Scheduled'
    case 'boarding':
      return 'Boarding'
    case 'departed':
      return `Departed ${payload.departureLabel}`
    case 'enroute':
      return 'En route'
    case 'landed':
      return `Arrived ${payload.arrivalLabel}`
    case 'delayed':
      return `Delayed ${payload.delayMinutes ?? 0}m`
    case 'cancelled':
      return 'Cancelled'
  }
}

/* ------------------------------------------------------------- glyph --- */

function FlightGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <RocketIcon />
    </span>
  )
}

/* ----------------------------------------------------------- minimal --- */

function FlightMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <RocketIcon />
      </span>
      <IslandLabel tier="minimal">{payload.flightNumber.replace(/\s/g, '')}</IslandLabel>
    </span>
  )
}

/* ----------------------------------------------------------- compact --- */

function FlightCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={flightAccent(payload)}>
            <RocketIcon />
          </IslandIcon>
          <IslandLabel tier="compact" color={flightAccent(payload)}>
            {payload.flightNumber}
          </IslandLabel>
        </>
      }
      trailing={
        <IslandLabel tier="compact">
          {payload.origin} → {payload.destination}
        </IslandLabel>
      }
    />
  )
}

/* ---------------------------------------------------------- expanded --- */

function FlightExpanded({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = flightAccent(payload)
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={accent}>
            <RocketIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">
              {payload.origin} → {payload.destination}
            </IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.flightNumber} · {flightStatusLabel(payload)}
            </IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={accent}>
            {Math.round(payload.progress * 100)}%
          </IslandLabel>
        </>
      }
    >
      <IslandRoute
        progress={payload.progress}
        totalLabel={payload.departureLabel}
        remainingLabel={payload.arrivalLabel}
        color={accent}
      />
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        {payload.altitudeLabel !== undefined ? (
          <IslandKeyValue label="alt" value={payload.altitudeLabel} />
        ) : null}
        {payload.speedLabel !== undefined ? (
          <IslandKeyValue label="spd" value={payload.speedLabel} />
        ) : null}
        {payload.gate !== undefined ? (
          <IslandKeyValue label="gate" value={`${payload.terminal !== undefined ? `${payload.terminal}·` : ''}${payload.gate}`} />
        ) : null}
        <span style={{ flex: '1 1 auto' }} />
        <CompassIcon />
      </div>
      {payload.originCity !== undefined && payload.destinationCity !== undefined ? (
        <IslandLabel tier="micro">
          {payload.originCity} — {payload.destinationCity}
        </IslandLabel>
      ) : null}
    </IslandExpandedCard>
  )
}

/* -------------------------------------------------------- registered --- */

export const flightRenderer = defineRenderer<Kind>('flight', {
  title: 'Flight',
  Glyph: FlightGlyph as unknown as React.ComponentType<{ payload: FlightPayload }>,
  Minimal: FlightMinimal,
  Compact: FlightCompact,
  Expanded: FlightExpanded,
  accent: flightAccent
})

registerActivityRenderer(flightRenderer)
