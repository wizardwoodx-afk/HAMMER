/**
 * SelfImpulse — Dynamic Island weather alert activity.
 *
 * Severe weather: advisory (yellow) → watch (orange) → warning (red)
 * drives the accent. Compact shows the condition glyph + the
 * minutes-until countdown; expanded adds the alert headline, location,
 * and temperature with the arrival ETA.
 */

import { ISLAND_COLORS } from '../morph'
import { IslandCompactRow, IslandExpandedCard, IslandIcon, IslandLabel } from '../parts'
import type { ActivityKind, WeatherPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { ThermometerSunIcon, TriangleAlertIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'weather'>

export function weatherAccent(payload: WeatherPayload): string {
  switch (payload.severity) {
    case 'warning':
      return ISLAND_COLORS.red
    case 'watch':
      return ISLAND_COLORS.orange
    default:
      return ISLAND_COLORS.yellow
  }
}

export function weatherSeverityLabel(payload: WeatherPayload): string {
  switch (payload.severity) {
    case 'warning':
      return 'Warning'
    case 'watch':
      return 'Watch'
    default:
      return 'Advisory'
  }
}

/* ------------------------------------------------------------- glyph --- */

function WeatherGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color: ISLAND_COLORS.yellow }}>
      <TriangleAlertIcon />
    </span>
  )
}

/* ----------------------------------------------------------- minimal --- */

function WeatherMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color: weatherAccent(payload) }}>
        <TriangleAlertIcon />
      </span>
      <IslandLabel tier="minimal" color={weatherAccent(payload)}>
        {payload.etaMinutes}′
      </IslandLabel>
    </span>
  )
}

/* ----------------------------------------------------------- compact --- */

function WeatherCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = weatherAccent(payload)
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={accent}>
            <TriangleAlertIcon />
          </IslandIcon>
          <IslandLabel tier="compact" color={accent}>
            {payload.etaMinutes} min
          </IslandLabel>
        </>
      }
      trailing={<IslandLabel tier="compact">{payload.alert}</IslandLabel>}
    />
  )
}

/* ---------------------------------------------------------- expanded --- */

function WeatherExpanded({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = weatherAccent(payload)
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={accent}>
            <ThermometerSunIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.alert}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {weatherSeverityLabel(payload)} · {payload.location}
            </IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={accent}>
            {payload.etaMinutes}′
          </IslandLabel>
        </>
      }
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
        <IslandLabel tier="expanded-sub" color={ISLAND_COLORS.ink}>
          Arriving in {payload.etaMinutes} min
        </IslandLabel>
        <IslandLabel tier="expanded-sub" color={ISLAND_COLORS.ink}>
          {payload.temperatureLabel}
        </IslandLabel>
      </div>
    </IslandExpandedCard>
  )
}

/* -------------------------------------------------------- registered --- */

export const weatherRenderer = defineRenderer<Kind>('weather', {
  title: 'Weather',
  Glyph: WeatherGlyph as unknown as React.ComponentType<{ payload: WeatherPayload }>,
  Minimal: WeatherMinimal,
  Compact: WeatherCompact,
  Expanded: WeatherExpanded,
  accent: weatherAccent
})

registerActivityRenderer(weatherRenderer)
