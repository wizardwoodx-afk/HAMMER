/**
 * SelfImpulse — Dynamic Island sports activity.
 *
 * Live game score: compact shows the league glyph + the two-team
 * score pair; expanded is the scoreboard — team rows with possession
 * dots, the game clock, and the last play line. The score digits are
 * tabular so updates never jitter the layout.
 */

import { ISLAND_COLORS } from '../morph'
import { IslandCompactRow, IslandExpandedCard, IslandIcon, IslandLabel } from '../parts'
import type { ActivityKind, SportsPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { TrophyIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'sports'>

/** Compact score line "H 24 – 21 A". */
export function sportsScoreLine(payload: SportsPayload): string {
  return `${payload.homeScore}–${payload.awayScore}`
}

/** Team row for the expanded scoreboard. */
function TeamRow({
  team,
  score,
  hasPossession,
  final
}: {
  team: string
  score: number
  hasPossession: boolean
  final: boolean
}): React.ReactElement {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
      <span
        aria-hidden="true"
        style={{
          width: 5,
          height: 5,
          borderRadius: 2.5,
          background: hasPossession && !final ? ISLAND_COLORS.ink : 'transparent',
          flex: '0 0 auto'
        }}
      />
      <IslandLabel tier="expanded-sub" color={ISLAND_COLORS.ink} style={{ flex: '1 1 auto' }}>
        {team}
      </IslandLabel>
      <IslandLabel tier="numeric">{score}</IslandLabel>
    </div>
  )
}

/* ------------------------------------------------------------- glyph --- */

function SportsGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <TrophyIcon />
    </span>
  )
}

/* ----------------------------------------------------------- minimal --- */

function SportsMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <TrophyIcon />
      </span>
      <IslandLabel tier="minimal">{sportsScoreLine(payload)}</IslandLabel>
    </span>
  )
}

/* ----------------------------------------------------------- compact --- */

function SportsCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <IslandIcon size="compact">
          <TrophyIcon />
        </IslandIcon>
      }
      trailing={
        <IslandLabel tier="compact">
          {payload.homeScore}–{payload.awayScore}
        </IslandLabel>
      }
    />
  )
}

/* ---------------------------------------------------------- expanded --- */

function SportsExpanded({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded">
            <TrophyIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">
              {payload.awayTeam} @ {payload.homeTeam}
            </IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.league} · {payload.gameClock}
            </IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={payload.final ? ISLAND_COLORS.inkSecondary : ISLAND_COLORS.green}>
            {payload.final ? 'FINAL' : payload.gameClock}
          </IslandLabel>
        </>
      }
    >
      <TeamRow
        team={payload.homeTeam}
        score={payload.homeScore}
        hasPossession={payload.possession === 'home'}
        final={payload.final}
      />
      <TeamRow
        team={payload.awayTeam}
        score={payload.awayScore}
        hasPossession={payload.possession === 'away'}
        final={payload.final}
      />
      {payload.lastPlay !== undefined ? (
        <IslandLabel tier="expanded-sub">{payload.lastPlay}</IslandLabel>
      ) : null}
    </IslandExpandedCard>
  )
}

/* -------------------------------------------------------- registered --- */

export const sportsRenderer = defineRenderer<Kind>('sports', {
  title: 'Sports',
  Glyph: SportsGlyph as unknown as React.ComponentType<{ payload: SportsPayload }>,
  Minimal: SportsMinimal,
  Compact: SportsCompact,
  Expanded: SportsExpanded
})

registerActivityRenderer(sportsRenderer)
