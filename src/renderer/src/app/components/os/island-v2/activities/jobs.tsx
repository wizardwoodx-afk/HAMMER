/**
 * SelfImpulse — Dynamic Island enterprise activities, part 2.
 *
 * The long-running job trackers:
 *
 *   - `sync`   — file sync / upload / download with file counts,
 *                speed and ETA; error tints red, complete green.
 *   - `print`  — print jobs with page progress, printer name and
 *                the jam state (amber).
 *   - `burn`   — the generic long-haul job: progress + ETA +
 *                throughput; the pause/resume control is live.
 */

import { useCallback } from 'react'
import { ISLAND_COLORS } from '../morph'
import { IslandBar } from '../parts'
import { IslandCompactRow, IslandExpandedCard, IslandIcon, IslandLabel } from '../parts'
import type { ActivityKind, BurnPayload, PrintPayload, SyncPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { CircleCheckIcon, FileTextIcon, PauseIcon, PlayIcon, RefreshCwIcon } from '../../icons'

/* ------------------------------------------------------------- sync --- */

type SyncKind = Extract<ActivityKind, 'sync'>

export function syncProgress(payload: SyncPayload): number {
  return Math.min(1, Math.max(0, payload.doneFiles / Math.max(1, payload.totalFiles)))
}

export function syncAccent(payload: SyncPayload): string {
  switch (payload.state) {
    case 'complete':
      return ISLAND_COLORS.green
    case 'error':
      return ISLAND_COLORS.red
    default:
      return ISLAND_COLORS.blue
  }
}

function SyncGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <RefreshCwIcon />
    </span>
  )
}

function SyncMinimal({ payload }: TypedSlotProps<SyncKind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <RefreshCwIcon />
      </span>
      <IslandLabel tier="minimal">
        {payload.doneFiles}/{payload.totalFiles}
      </IslandLabel>
    </span>
  )
}

function SyncCompact({ payload }: TypedSlotProps<SyncKind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={syncAccent(payload)}>
            <RefreshCwIcon />
          </IslandIcon>
          <IslandLabel tier="compact">
            {payload.doneFiles}/{payload.totalFiles}
          </IslandLabel>
        </>
      }
      trailing={
        <IslandLabel tier="compact" color={syncAccent(payload)}>
          {payload.state === 'uploading' ? 'Uploading' : payload.state === 'downloading' ? 'Downloading' : payload.state === 'verifying' ? 'Verifying' : payload.state === 'complete' ? 'Done' : 'Error'}
        </IslandLabel>
      }
    />
  )
}

function SyncExpanded({ payload }: TypedSlotProps<SyncKind>): React.ReactElement {
  const accent = syncAccent(payload)
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={accent}>
            <RefreshCwIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.jobName}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.doneFiles} of {payload.totalFiles} files · {payload.state}
            </IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={accent}>
            {Math.round(syncProgress(payload) * 100)}%
          </IslandLabel>
        </>
      }
    >
      <IslandBar progress={syncProgress(payload)} height={4} color={accent} aria-label="Sync progress" />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
        <IslandLabel tier="micro">{payload.speedLabel ?? '—'}</IslandLabel>
        <IslandLabel tier="micro">{payload.etaLabel ?? '—'}</IslandLabel>
      </div>
    </IslandExpandedCard>
  )
}

export const syncRenderer = defineRenderer<SyncKind>('sync', {
  title: 'Sync',
  Glyph: SyncGlyph as unknown as React.ComponentType<{ payload: SyncPayload }>,
  Minimal: SyncMinimal,
  Compact: SyncCompact,
  Expanded: SyncExpanded,
  accent: syncAccent
})

registerActivityRenderer(syncRenderer)

/* ----------------------------------------------------------- print --- */

type PrintKind = Extract<ActivityKind, 'print'>

export function printProgress(payload: PrintPayload): number {
  return Math.min(1, Math.max(0, payload.pagesDone / Math.max(1, payload.pages)))
}

export function printAccent(payload: PrintPayload): string {
  switch (payload.state) {
    case 'done':
      return ISLAND_COLORS.green
    case 'jam':
      return ISLAND_COLORS.orange
    case 'error':
      return ISLAND_COLORS.red
    default:
      return ISLAND_COLORS.blue
  }
}

function PrintGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <FileTextIcon />
    </span>
  )
}

function PrintMinimal({ payload }: TypedSlotProps<PrintKind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <FileTextIcon />
      </span>
      <IslandLabel tier="minimal">
        {payload.pagesDone}/{payload.pages}
      </IslandLabel>
    </span>
  )
}

function PrintCompact({ payload }: TypedSlotProps<PrintKind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={printAccent(payload)}>
            <FileTextIcon />
          </IslandIcon>
          <IslandLabel tier="compact">
            {payload.pagesDone}/{payload.pages}p
          </IslandLabel>
        </>
      }
      trailing={<IslandLabel tier="compact">{payload.printer}</IslandLabel>}
    />
  )
}

function PrintExpanded({ payload }: TypedSlotProps<PrintKind>): React.ReactElement {
  const accent = printAccent(payload)
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={accent}>
            <FileTextIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.document}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.printer} · {payload.pagesDone} of {payload.pages} pages
            </IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={accent}>
            {Math.round(printProgress(payload) * 100)}%
          </IslandLabel>
        </>
      }
    >
      <IslandBar progress={printProgress(payload)} height={4} color={accent} aria-label="Print progress" />
      <IslandLabel tier="micro">{payload.state}</IslandLabel>
    </IslandExpandedCard>
  )
}

export const printRenderer = defineRenderer<PrintKind>('print', {
  title: 'Print',
  Glyph: PrintGlyph as unknown as React.ComponentType<{ payload: PrintPayload }>,
  Minimal: PrintMinimal,
  Compact: PrintCompact,
  Expanded: PrintExpanded,
  accent: printAccent
})

registerActivityRenderer(printRenderer)

/* ------------------------------------------------------------ burn --- */

type BurnKind = Extract<ActivityKind, 'burn'>

export function burnAccent(payload: BurnPayload): string {
  switch (payload.state) {
    case 'complete':
      return ISLAND_COLORS.green
    case 'failed':
      return ISLAND_COLORS.red
    case 'paused':
      return ISLAND_COLORS.orange
    default:
      return ISLAND_COLORS.indigo
  }
}

function BurnGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <FileTextIcon />
    </span>
  )
}

function BurnMinimal({ payload }: TypedSlotProps<BurnKind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <FileTextIcon />
      </span>
      <IslandLabel tier="minimal">{Math.round(payload.progress * 100)}%</IslandLabel>
    </span>
  )
}

function BurnCompact({ payload }: TypedSlotProps<BurnKind>): React.ReactElement {
  const accent = burnAccent(payload)
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={accent}>
            {payload.state === 'complete' ? <CircleCheckIcon /> : <FileTextIcon />}
          </IslandIcon>
          <IslandLabel tier="compact">{payload.jobName}</IslandLabel>
        </>
      }
      trailing={
        <IslandLabel tier="compact" color={accent}>
          {Math.round(payload.progress * 100)}%
        </IslandLabel>
      }
    />
  )
}

function BurnExpanded({ payload, actions }: TypedSlotProps<BurnKind>): React.ReactElement {
  const accent = burnAccent(payload)
  const togglePause = useCallback((): void => {
    actions.update({ ...payload, state: payload.state === 'paused' ? 'running' : 'paused' })
    actions.pulse('light')
  }, [actions, payload])
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={accent}>
            <FileTextIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.jobName}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.state} · {payload.throughputLabel}
            </IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={accent}>
            {Math.round(payload.progress * 100)}%
          </IslandLabel>
        </>
      }
      controls={
        <button
          type="button"
          onClick={togglePause}
          data-island-control=""
          aria-label={payload.state === 'paused' ? 'Resume job' : 'Pause job'}
          style={{
            borderRadius: 999,
            border: 'none',
            background: ISLAND_COLORS.hairline,
            color: ISLAND_COLORS.ink,
            padding: '4px 14px',
            cursor: 'pointer',
            fontSize: 11,
            fontWeight: 600,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6
          }}
        >
          {payload.state === 'paused' ? <PlayIcon /> : <PauseIcon />}
          {payload.state === 'paused' ? 'Resume' : 'Pause'}
        </button>
      }
    >
      <IslandBar progress={payload.progress} height={4} color={accent} aria-label="Job progress" />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
        <IslandLabel tier="micro">ETA {payload.etaLabel}</IslandLabel>
        <IslandLabel tier="micro">{payload.throughputLabel}</IslandLabel>
      </div>
    </IslandExpandedCard>
  )
}

export const burnRenderer = defineRenderer<BurnKind>('burn', {
  title: 'Job',
  Glyph: BurnGlyph as unknown as React.ComponentType<{ payload: BurnPayload }>,
  Minimal: BurnMinimal,
  Compact: BurnCompact,
  Expanded: BurnExpanded,
  accent: burnAccent
})

registerActivityRenderer(burnRenderer)
