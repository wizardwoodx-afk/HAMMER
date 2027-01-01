/**
 * SelfImpulse — Dynamic Island enterprise activities, part 1.
 *
 * The SelfImpulse-own extensions that make the island at home in the
 * enterprise console:
 *
 *   - `order`     — the order pipeline: stage tracker from placed to
 *                   fulfilled, with the value + item count and the
 *                   flagged (attention) state tinted amber.
 *   - `agent-run` — an agent / pipeline execution: step counter with
 *                   the current step line, tokens burned, and the
 *                   awaiting-input state that exposes an ack control.
 *   - `build`     — CI: pipeline + branch, progress, duration, and
 *                   pass/fail/cancelled states with their accents.
 */

import { useCallback } from 'react'
import { ISLAND_COLORS } from '../morph'
import { IslandBar, IslandStages } from '../parts'
import { IslandCompactRow, IslandExpandedCard, IslandIcon, IslandLabel } from '../parts'
import type {
  ActivityKind,
  AgentRunPayload,
  BuildPayload,
  OrderPayload
} from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import {
  BotIcon,
  BoxesIcon,
  CircleCheckIcon,
  CircleXIcon,
  GitBranchIcon,
  HammerIcon,
  WorkflowIcon,
  ZapIcon
} from '../../icons'

/* ------------------------------------------------------------- order --- */

type OrderKind = Extract<ActivityKind, 'order'>

export function orderProgress(payload: OrderPayload): number {
  const total = Math.max(1, payload.stages.length - 1)
  return Math.min(1, Math.max(0, payload.stageIndex / total))
}

export function orderAccent(payload: OrderPayload): string {
  if (payload.flagged === true) return ISLAND_COLORS.orange
  if (payload.stageIndex >= payload.stages.length - 1) return ISLAND_COLORS.green
  return ISLAND_COLORS.blue
}

function OrderGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <BoxesIcon />
    </span>
  )
}

function OrderMinimal({ payload }: TypedSlotProps<OrderKind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <BoxesIcon />
      </span>
      <IslandLabel tier="minimal">#{payload.orderId.slice(-3)}</IslandLabel>
    </span>
  )
}

function OrderCompact({ payload }: TypedSlotProps<OrderKind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={orderAccent(payload)}>
            <BoxesIcon />
          </IslandIcon>
          <IslandLabel tier="compact">#{payload.orderId}</IslandLabel>
        </>
      }
      trailing={
        <IslandLabel tier="compact" color={orderAccent(payload)}>
          {payload.stages[payload.stageIndex] ?? payload.stages[0]}
        </IslandLabel>
      }
    />
  )
}

function OrderExpanded({ payload }: TypedSlotProps<OrderKind>): React.ReactElement {
  const accent = orderAccent(payload)
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={accent}>
            <BoxesIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">#{payload.orderId} · {payload.customer}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.stages[payload.stageIndex] ?? '—'} of {payload.stages.length}
              {payload.flagged === true ? ' · flagged' : ''}
            </IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={accent}>
            {Math.round(orderProgress(payload) * 100)}%
          </IslandLabel>
        </>
      }
    >
      <IslandStages stages={payload.stages} current={payload.stageIndex} color={accent} />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
        <IslandLabel tier="micro">{payload.itemsCount} items</IslandLabel>
        <IslandLabel tier="micro">{payload.valueLabel}</IslandLabel>
      </div>
    </IslandExpandedCard>
  )
}

export const orderRenderer = defineRenderer<OrderKind>('order', {
  title: 'Order',
  Glyph: OrderGlyph as unknown as React.ComponentType<{ payload: OrderPayload }>,
  Minimal: OrderMinimal,
  Compact: OrderCompact,
  Expanded: OrderExpanded,
  accent: orderAccent
})

registerActivityRenderer(orderRenderer)

/* --------------------------------------------------------- agent ---- */

type AgentKind = Extract<ActivityKind, 'agent-run'>

export function agentAccent(payload: AgentRunPayload): string {
  switch (payload.state) {
    case 'succeeded':
      return ISLAND_COLORS.green
    case 'failed':
      return ISLAND_COLORS.red
    case 'awaiting-input':
      return ISLAND_COLORS.orange
    default:
      return ISLAND_COLORS.indigo
  }
}

function AgentGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <BotIcon />
    </span>
  )
}

function AgentMinimal({ payload }: TypedSlotProps<AgentKind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <BotIcon />
      </span>
      <IslandLabel tier="minimal">
        {payload.stepsDone}/{payload.steps}
      </IslandLabel>
    </span>
  )
}

function AgentCompact({ payload }: TypedSlotProps<AgentKind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={agentAccent(payload)}>
            <BotIcon />
          </IslandIcon>
          <IslandLabel tier="compact">
            {payload.stepsDone}/{payload.steps}
          </IslandLabel>
        </>
      }
      trailing={
        <IslandLabel tier="compact" color={agentAccent(payload)}>
          {payload.runName}
        </IslandLabel>
      }
    />
  )
}

function AgentExpanded({ payload, actions }: TypedSlotProps<AgentKind>): React.ReactElement {
  const accent = agentAccent(payload)
  const ack = useCallback((): void => {
    actions.update({ ...payload, state: 'running' })
    actions.pulse('success')
  }, [actions, payload])
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={accent}>
            <BotIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.runName}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.agentName} · {payload.state}
            </IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={accent}>
            {payload.stepsDone}/{payload.steps}
          </IslandLabel>
        </>
      }
      {...(payload.state === 'awaiting-input'
        ? {
            controls: (
              <button
                type="button"
                onClick={ack}
                data-island-control=""
                aria-label="Acknowledge and continue"
                style={{
                  borderRadius: 999,
                  border: 'none',
                  background: ISLAND_COLORS.hairline,
                  color: ISLAND_COLORS.ink,
                  padding: '4px 14px',
                  cursor: 'pointer',
                  fontSize: 11,
                  fontWeight: 600
                }}
              >
                Acknowledge
              </button>
            )
          }
        : {})}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
        <span style={{ display: 'inline-flex', width: 12, height: 12, color: accent }}>
          <WorkflowIcon />
        </span>
        <IslandLabel tier="expanded-sub" color={ISLAND_COLORS.ink} style={{ flex: '1 1 auto' }}>
          {payload.currentStep ?? '…'}
        </IslandLabel>
        {payload.tokensLabel !== undefined ? (
          <IslandLabel tier="micro">{payload.tokensLabel}</IslandLabel>
        ) : null}
      </div>
      <IslandBar progress={payload.stepsDone / Math.max(1, payload.steps)} height={3} color={accent} aria-label="Run progress" />
    </IslandExpandedCard>
  )
}

export const agentRunRenderer = defineRenderer<AgentKind>('agent-run', {
  title: 'Agent Run',
  Glyph: AgentGlyph as unknown as React.ComponentType<{ payload: AgentRunPayload }>,
  Minimal: AgentMinimal,
  Compact: AgentCompact,
  Expanded: AgentExpanded,
  accent: agentAccent
})

registerActivityRenderer(agentRunRenderer)

/* ------------------------------------------------------------ build -- */

type BuildKind = Extract<ActivityKind, 'build'>

export function buildAccent(payload: BuildPayload): string {
  switch (payload.state) {
    case 'passed':
      return ISLAND_COLORS.green
    case 'failed':
      return ISLAND_COLORS.red
    case 'cancelled':
      return ISLAND_COLORS.inkSecondary
    default:
      return ISLAND_COLORS.blue
  }
}

function BuildGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <HammerIcon />
    </span>
  )
}

function BuildMinimal({ payload }: TypedSlotProps<BuildKind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <HammerIcon />
      </span>
      <IslandLabel tier="minimal">#{payload.buildNumber}</IslandLabel>
    </span>
  )
}

function BuildCompact({ payload }: TypedSlotProps<BuildKind>): React.ReactElement {
  const accent = buildAccent(payload)
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={accent}>
            {payload.state === 'passed' ? (
              <CircleCheckIcon />
            ) : payload.state === 'failed' ? (
              <CircleXIcon />
            ) : (
              <HammerIcon />
            )}
          </IslandIcon>
          <IslandLabel tier="compact">#{payload.buildNumber}</IslandLabel>
        </>
      }
      trailing={
        <IslandLabel tier="compact" color={accent}>
          {payload.state === 'running' ? `${Math.round(payload.progress * 100)}%` : payload.state}
        </IslandLabel>
      }
    />
  )
}

function BuildExpanded({ payload }: TypedSlotProps<BuildKind>): React.ReactElement {
  const accent = buildAccent(payload)
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={accent}>
            {payload.state === 'passed' ? (
              <CircleCheckIcon />
            ) : payload.state === 'failed' ? (
              <CircleXIcon />
            ) : (
              <HammerIcon />
            )}
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">
              {payload.pipeline} #{payload.buildNumber}
            </IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.branch} · {payload.state} · {Math.floor(payload.durationSeconds / 60)}m
              {payload.durationSeconds % 60}s
            </IslandLabel>
          </div>
          <IslandIcon size="compact" color={ISLAND_COLORS.inkSecondary}>
            <GitBranchIcon />
          </IslandIcon>
        </>
      }
    >
      {payload.state === 'running' || payload.state === 'queued' ? (
        <IslandBar progress={payload.progress} height={4} color={accent} aria-label="Build progress" />
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ display: 'inline-flex', width: 12, height: 12, color: accent }}>
            <ZapIcon />
          </span>
          <IslandLabel tier="expanded-sub" color={ISLAND_COLORS.ink}>
            {payload.state === 'passed' ? 'Build passed' : payload.state === 'failed' ? 'Build failed' : 'Cancelled'}
          </IslandLabel>
        </div>
      )}
      {payload.commitMessage !== undefined ? (
        <IslandLabel tier="micro" truncate={false}>
          {payload.commitMessage}
        </IslandLabel>
      ) : null}
    </IslandExpandedCard>
  )
}

export const buildRenderer = defineRenderer<BuildKind>('build', {
  title: 'Build',
  Glyph: BuildGlyph as unknown as React.ComponentType<{ payload: BuildPayload }>,
  Minimal: BuildMinimal,
  Compact: BuildCompact,
  Expanded: BuildExpanded,
  accent: buildAccent
})

registerActivityRenderer(buildRenderer)
