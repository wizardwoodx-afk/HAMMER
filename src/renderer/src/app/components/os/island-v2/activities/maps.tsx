/**
 * SelfImpulse — Dynamic Island maps activity.
 *
 * Turn-by-turn navigation: the compact pill renders the maneuver
 * glyph with the distance countdown on the leading half and the
 * remaining time on the trailing half — Apple's exact split. The
 * expanded card is the navigation strip: instruction line, the route
 * progress arc with ETA, and lane guidance arrows for the upcoming
 * maneuver.
 */

import { useCallback } from 'react'
import { motion } from 'framer-motion'
import { ISLAND_COLORS } from '../morph'
import { IslandRoute } from '../parts'
import {
  IslandCompactRow,
  IslandExpandedCard,
  IslandIcon,
  IslandLabel
} from '../parts'
import type { ActivityKind, MapsPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CornerDownLeftIcon,
  CornerDownRightIcon,
  RepeatIcon,
  RouteIcon,
  TurnLeftIcon,
  TurnRightIcon
} from '../../icons'

type Kind = Extract<ActivityKind, 'maps'>

/** The maneuver glyph node for a payload. */
export function maneuverIcon(payload: MapsPayload): React.ReactNode {
  switch (payload.maneuver) {
    case 'left':
      return <TurnLeftIcon />
    case 'right':
      return <TurnRightIcon />
    case 'slight-left':
      return <ArrowLeftIcon />
    case 'slight-right':
      return <ArrowRightIcon />
    case 'sharp-left':
      return <CornerDownLeftIcon />
    case 'sharp-right':
      return <CornerDownRightIcon />
    case 'uturn':
      return <RepeatIcon />
    case 'arrive':
      return <RouteIcon />
    default:
      return <ArrowUpIcon />
  }
}

/** ETA minutes formatted. */
export function mapsEtaLabel(payload: MapsPayload): string {
  return payload.etaLabel
}

/** Route progress percent. */
export function mapsRoutePercent(payload: MapsPayload): number {
  return Math.round(Math.min(1, Math.max(0, payload.progress)) * 100)
}

/* ------------------------------------------------------------- glyph --- */

function MapsGlyph({ payload }: { payload: MapsPayload }): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color: ISLAND_COLORS.teal }}>
      {maneuverIcon(payload)}
    </span>
  )
}

/* ----------------------------------------------------------- minimal --- */

function MapsMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color: ISLAND_COLORS.teal }}>
        {maneuverIcon(payload)}
      </span>
      <IslandLabel tier="minimal" color={ISLAND_COLORS.teal}>
        {payload.distanceLabel}
      </IslandLabel>
    </span>
  )
}

/* ----------------------------------------------------------- compact --- */

function MapsCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={ISLAND_COLORS.teal}>
            {maneuverIcon(payload)}
          </IslandIcon>
          <IslandLabel tier="compact" color={ISLAND_COLORS.teal}>
            {payload.distanceLabel}
          </IslandLabel>
        </>
      }
      trailing={
        <IslandLabel tier="compact">
          {payload.minutesRemaining} min
        </IslandLabel>
      }
    />
  )
}

/* ---------------------------------------------------------- expanded --- */

function MapsExpanded({ payload, actions, reduced }: TypedSlotProps<Kind>): React.ReactElement {
  const advanceStep = useCallback((): void => {
    const nextStep = Math.min(payload.stepIndex + 1, payload.stepCount - 1)
    actions.update({ ...payload, stepIndex: nextStep })
    actions.pulse('light')
  }, [actions, payload])
  const onRoute = payload.stepIndex / Math.max(1, payload.stepCount - 1)

  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={ISLAND_COLORS.teal}>
            {maneuverIcon(payload)}
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.instruction}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.distanceLabel} · step {payload.stepIndex + 1} of {payload.stepCount}
            </IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={ISLAND_COLORS.teal}>
            {payload.minutesRemaining}′
          </IslandLabel>
        </>
      }
    >
      <IslandRoute
        progress={onRoute}
        totalLabel={mapsRoutePercent(payload) + '%'}
        remainingLabel={mapsEtaLabel(payload)}
      />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <IslandLabel tier="micro">lanes</IslandLabel>
        {payload.lanes.map((lane, i): React.ReactElement => (
          <span
            key={i}
            style={{
              display: 'inline-flex',
              width: 16,
              height: 16,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 4,
              background: lane === 'straight' ? ISLAND_COLORS.track : ISLAND_COLORS.teal,
              color: lane === 'straight' ? ISLAND_COLORS.inkSecondary : '#000'
            }}
          >
            {lane === 'left' ? <ArrowLeftIcon /> : lane === 'right' ? <ArrowRightIcon /> : <ArrowUpIcon />}
          </span>
        ))}
        <span style={{ flex: '1 1 auto' }} />
        <button
          type="button"
          onClick={advanceStep}
          data-island-control=""
          aria-label="Advance to next maneuver"
          style={{
            borderRadius: 999,
            border: 'none',
            background: ISLAND_COLORS.hairline,
            color: ISLAND_COLORS.ink,
            padding: '3px 10px',
            cursor: 'pointer',
            fontSize: 10,
            fontWeight: 600
          }}
        >
          Next step
        </button>
      </div>
      <motion.div
        aria-hidden="true"
        animate={reduced ? { opacity: 0.5 } : { opacity: [0.4, 0.9, 0.4] }}
        transition={{ duration: 1.8, repeat: Infinity, ease: 'easeInOut' }}
        style={{ height: 2, borderRadius: 1, background: ISLAND_COLORS.teal, width: '100%' }}
      />
    </IslandExpandedCard>
  )
}

/* -------------------------------------------------------- registered --- */

export const mapsRenderer = defineRenderer<Kind>('maps', {
  title: 'Maps',
  Glyph: MapsGlyph,
  Minimal: MapsMinimal,
  Compact: MapsCompact,
  Expanded: MapsExpanded,
  accent: (): string => ISLAND_COLORS.teal
})

registerActivityRenderer(mapsRenderer)
