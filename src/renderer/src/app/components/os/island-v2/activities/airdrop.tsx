/**
 * SelfImpulse — Dynamic Island AirDrop activity.
 *
 * File transfer progress: compact carries the share glyph + percent;
 * expanded shows the peer, file count, byte progress bar with
 * transferred/total labels, and the state machine (waiting →
 * transferring → done → failed). Done tints green and auto-dismisses
 * after a beat; failed tints red and stays until dismissed.
 */

import { useEffect } from 'react'
import { ISLAND_COLORS } from '../morph'
import {
  IslandBar,
  IslandCompactRow,
  IslandExpandedCard,
  IslandIcon,
  IslandLabel
} from '../parts'
import type { ActivityKind, AirDropPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { CheckIcon, ShareIcon, XIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'airdrop'>

/** Progress fraction. */
export function airDropProgress(payload: AirDropPayload): number {
  if (payload.totalBytes <= 0) return 0
  return Math.min(1, Math.max(0, payload.transferredBytes / payload.totalBytes))
}

/** Accent for state. */
export function airDropAccent(payload: AirDropPayload): string {
  switch (payload.state) {
    case 'done':
      return ISLAND_COLORS.green
    case 'failed':
      return ISLAND_COLORS.red
    default:
      return ISLAND_COLORS.blue
  }
}

/** Byte formatter (KB / MB with one decimal). */
export function formatIslandBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${bytes} B`
}

/* ------------------------------------------------------------- glyph --- */

function AirDropGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <ShareIcon />
    </span>
  )
}

/* ----------------------------------------------------------- minimal --- */

function AirDropMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <ShareIcon />
      </span>
      <IslandLabel tier="minimal">{Math.round(airDropProgress(payload) * 100)}%</IslandLabel>
    </span>
  )
}

/* ----------------------------------------------------------- compact --- */

function AirDropCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={airDropAccent(payload)}>
            {payload.state === 'done' ? <CheckIcon /> : payload.state === 'failed' ? <XIcon /> : <ShareIcon />}
          </IslandIcon>
          <IslandBar progress={airDropProgress(payload)} height={2.5} color={airDropAccent(payload)} />
        </>
      }
      trailing={
        <IslandLabel tier="compact" color={airDropAccent(payload)}>
          {payload.state === 'done' ? 'Sent' : payload.state === 'failed' ? 'Failed' : `${Math.round(airDropProgress(payload) * 100)}%`}
        </IslandLabel>
      }
    />
  )
}

/* ---------------------------------------------------------- expanded --- */

function AirDropExpanded({ payload, actions }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = airDropAccent(payload)
  const progress = airDropProgress(payload)
  useEffect((): (() => void) => {
    if (payload.state !== 'done') return (): void => undefined
    const t = setTimeout((): void => {
      actions.end()
    }, 900)
    return (): void => {
      clearTimeout(t)
    }
  }, [payload.state, actions])

  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={accent}>
            <ShareIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.peer}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.fileCount} {payload.fileCount === 1 ? 'file' : 'files'} ·{' '}
              {payload.state === 'transferring'
                ? 'Sending'
                : payload.state === 'waiting'
                  ? 'Waiting'
                  : payload.state === 'done'
                    ? 'Delivered'
                    : 'Failed'}
            </IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={accent}>
            {Math.round(progress * 100)}%
          </IslandLabel>
        </>
      }
    >
      <IslandBar progress={progress} height={4} color={accent} aria-label="Transfer progress" />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
        <IslandLabel tier="micro">{formatIslandBytes(payload.transferredBytes)}</IslandLabel>
        <IslandLabel tier="micro">{formatIslandBytes(payload.totalBytes)}</IslandLabel>
      </div>
    </IslandExpandedCard>
  )
}

/* -------------------------------------------------------- registered --- */

export const airDropRenderer = defineRenderer<Kind>('airdrop', {
  title: 'AirDrop',
  Glyph: AirDropGlyph as unknown as React.ComponentType<{ payload: AirDropPayload }>,
  Minimal: AirDropMinimal,
  Compact: AirDropCompact,
  Expanded: AirDropExpanded,
  accent: airDropAccent
})

registerActivityRenderer(airDropRenderer)
