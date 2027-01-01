/**
 * SelfImpulse — Dynamic Island SharePlay activity.
 *
 * A synchronized watch/listen session: the participants monogram stack
 * + content title on compact; expanded shows the session timer, the
 * participant count, and the sync state (in-sync / buffering /
 * host-rewound). In-sync tints green; buffering shows the animated
 * dots.
 */

import { ISLAND_COLORS } from '../morph'
import {
  formatIslandDuration,
  IslandAvatar,
  IslandCompactRow,
  IslandExpandedCard,
  IslandIcon,
  IslandLabel
} from '../parts'
import type { ActivityKind, SharePlayPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { ShareIcon, VoiceIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'shareplay'>

export function sharePlayAccent(payload: SharePlayPayload): string {
  if (payload.syncState === 'in-sync') return ISLAND_COLORS.green
  if (payload.syncState === 'buffering') return ISLAND_COLORS.orange
  return ISLAND_COLORS.blue
}

export function sharePlayStateLabel(payload: SharePlayPayload): string {
  switch (payload.syncState) {
    case 'in-sync':
      return 'In sync'
    case 'buffering':
      return 'Syncing…'
    case 'host-rewound':
      return 'Host rewound'
  }
}

/* ------------------------------------------------------------- glyph --- */

function SharePlayGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <ShareIcon />
    </span>
  )
}

/* ----------------------------------------------------------- minimal --- */

function SharePlayMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <ShareIcon />
      </span>
      <IslandLabel tier="minimal">{payload.participants}</IslandLabel>
    </span>
  )
}

/* ----------------------------------------------------------- compact --- */

function SharePlayCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={sharePlayAccent(payload)}>
            <ShareIcon />
          </IslandIcon>
          <IslandAvatar initials={`${payload.participants}`} size={18} color={sharePlayAccent(payload)} />
        </>
      }
      trailing={
        <IslandLabel tier="compact" color={sharePlayAccent(payload)}>
          {formatIslandDuration(payload.elapsedSeconds)}
        </IslandLabel>
      }
    />
  )
}

/* ---------------------------------------------------------- expanded --- */

function SharePlayExpanded({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = sharePlayAccent(payload)
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandAvatar initials={`${payload.participants}`} size={28} color={accent} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.contentTitle}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.appName} · {sharePlayStateLabel(payload)}
            </IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={accent}>
            {formatIslandDuration(payload.elapsedSeconds)}
          </IslandLabel>
        </>
      }
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ display: 'inline-flex', width: 12, height: 12, color: accent }}>
          <VoiceIcon />
        </span>
        <IslandLabel tier="expanded-sub" color={ISLAND_COLORS.ink}>
          {payload.participants} {payload.participants === 1 ? 'participant' : 'participants'}
        </IslandLabel>
        <span style={{ flex: '1 1 auto' }} />
        <IslandLabel tier="micro">{payload.syncState}</IslandLabel>
      </div>
    </IslandExpandedCard>
  )
}

/* -------------------------------------------------------- registered --- */

export const sharePlayRenderer = defineRenderer<Kind>('shareplay', {
  title: 'SharePlay',
  Glyph: SharePlayGlyph as unknown as React.ComponentType<{ payload: SharePlayPayload }>,
  Minimal: SharePlayMinimal,
  Compact: SharePlayCompact,
  Expanded: SharePlayExpanded,
  accent: sharePlayAccent
})

registerActivityRenderer(sharePlayRenderer)
