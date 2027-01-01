/**
 * SelfImpulse — Dynamic Island ride activity.
 *
 * Ride-hailing (Uber/Lyft): the stage machine (matching → accepted
 * → arriving → in-transit → completed) drives the whole card.
 * Compact shows the car glyph + ETA; expanded is the driver card —
 * monogram, car + plate, star rating, and the fare. In-transit
 * tints teal; arriving pulses green.
 */

import { ISLAND_COLORS } from '../morph'
import { IslandAvatar, IslandStages } from '../parts'
import { IslandCompactRow, IslandExpandedCard, IslandIcon, IslandLabel } from '../parts'
import type { ActivityKind, RidePayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { RocketIcon, StarIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'ride'>

export const RIDE_STAGES = ['matching', 'accepted', 'arriving', 'in-transit', 'completed'] as const

export function rideStageIndex(stage: RidePayload['stage']): number {
  return RIDE_STAGES.indexOf(stage)
}

export function rideStageLabel(stage: RidePayload['stage']): string {
  switch (stage) {
    case 'matching':
      return 'Finding your ride'
    case 'accepted':
      return 'Driver assigned'
    case 'arriving':
      return 'Driver arriving'
    case 'in-transit':
      return 'On your trip'
    case 'completed':
      return 'Trip complete'
  }
}

export function rideAccent(payload: RidePayload): string {
  if (payload.stage === 'completed') return ISLAND_COLORS.green
  if (payload.stage === 'arriving') return ISLAND_COLORS.green
  if (payload.stage === 'in-transit') return ISLAND_COLORS.teal
  return ISLAND_COLORS.ink
}

/* ------------------------------------------------------------- glyph --- */

function RideGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <RocketIcon />
    </span>
  )
}

/* ----------------------------------------------------------- minimal --- */

function RideMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <RocketIcon />
      </span>
      <IslandLabel tier="minimal">{payload.etaMinutes}′</IslandLabel>
    </span>
  )
}

/* ----------------------------------------------------------- compact --- */

function RideCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={rideAccent(payload)}>
            <RocketIcon />
          </IslandIcon>
          <IslandLabel tier="compact" color={rideAccent(payload)}>
            {payload.etaMinutes} min
          </IslandLabel>
        </>
      }
      trailing={<IslandLabel tier="compact">{payload.service}</IslandLabel>}
    />
  )
}

/* ---------------------------------------------------------- expanded --- */

function RideExpanded({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = rideAccent(payload)
  const initials = payload.driverName
    .split(/\s+/)
    .map((w): string => w.charAt(0))
    .join('')
    .slice(0, 2)
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandAvatar initials={initials} size={28} color={accent} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.driverName}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.carModel} · {payload.plate}
            </IslandLabel>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            <span style={{ display: 'inline-flex', width: 11, height: 11, color: ISLAND_COLORS.yellow }}>
              <StarIcon />
            </span>
            <IslandLabel tier="expanded-sub" color={ISLAND_COLORS.ink}>
              {payload.rating.toFixed(1)}
            </IslandLabel>
          </div>
        </>
      }
    >
      <IslandStages stages={RIDE_STAGES} current={rideStageIndex(payload.stage)} color={accent} />
      <div style={{ display: 'flex', alignItems: 'center', width: '100%', justifyContent: 'space-between' }}>
        <IslandLabel tier="expanded-sub" color={accent}>
          {rideStageLabel(payload.stage)}
        </IslandLabel>
        {payload.stage !== 'completed' ? (
          <IslandLabel tier="numeric" color={accent}>
            {payload.etaMinutes}′
          </IslandLabel>
        ) : null}
      </div>
      <IslandLabel tier="micro">{payload.fareLabel} · {payload.service}</IslandLabel>
    </IslandExpandedCard>
  )
}

/* -------------------------------------------------------- registered --- */

export const rideRenderer = defineRenderer<Kind>('ride', {
  title: 'Ride',
  Glyph: RideGlyph as unknown as React.ComponentType<{ payload: RidePayload }>,
  Minimal: RideMinimal,
  Compact: RideCompact,
  Expanded: RideExpanded,
  accent: rideAccent
})

registerActivityRenderer(rideRenderer)
