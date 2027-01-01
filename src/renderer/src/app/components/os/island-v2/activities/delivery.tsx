/**
 * SelfImpulse — Dynamic Island delivery activity.
 *
 * The food-delivery stage machine (order → prep → pickup → transit →
 * arriving → delivered). Compact carries the bag glyph + ETA
 * minutes; expanded is the courier card — stage tracker, courier
 * name, ETA countdown, and the item / total data grains. Arriving
 * tints green and pulses — the "food is at the door" moment.
 */

import { ISLAND_COLORS } from '../morph'
import { IslandStages } from '../parts'
import { IslandCompactRow, IslandExpandedCard, IslandIcon, IslandLabel } from '../parts'
import type { ActivityKind, DeliveryPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { PackageIcon, TimerIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'delivery'>

/** The canonical stage labels in order. */
export const DELIVERY_STAGES = ['order', 'prep', 'pickup', 'transit', 'arriving', 'delivered'] as const

/** Stage → index. */
export function stageIndex(stage: DeliveryPayload['stage']): number {
  return DELIVERY_STAGES.indexOf(stage)
}

/** Stage → human label. */
export function stageLabel(stage: DeliveryPayload['stage']): string {
  switch (stage) {
    case 'order':
      return 'Order placed'
    case 'prep':
      return 'Preparing food'
    case 'pickup':
      return 'Ready for pickup'
    case 'transit':
      return 'On the way'
    case 'arriving':
      return 'Arriving now'
    case 'delivered':
      return 'Delivered'
  }
}

/** Stage accent — arriving/delivered green, rest white. */
export function deliveryAccent(payload: DeliveryPayload): string {
  if (payload.stage === 'arriving' || payload.stage === 'delivered') return ISLAND_COLORS.green
  return ISLAND_COLORS.ink
}

/** ETA label or stage fallback. */
export function deliveryEtaLabel(payload: DeliveryPayload): string {
  if (payload.stage === 'delivered') return 'Delivered'
  if (payload.etaMinutes === undefined) return stageLabel(payload.stage)
  return `${payload.etaMinutes} min`
}

/* ------------------------------------------------------------- glyph --- */

function DeliveryGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <PackageIcon />
    </span>
  )
}

/* ----------------------------------------------------------- minimal --- */

function DeliveryMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <PackageIcon />
      </span>
      <IslandLabel tier="minimal">{deliveryEtaLabel(payload)}</IslandLabel>
    </span>
  )
}

/* ----------------------------------------------------------- compact --- */

function DeliveryCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={deliveryAccent(payload)}>
            <PackageIcon />
          </IslandIcon>
          <IslandLabel tier="compact" color={deliveryAccent(payload)}>
            {deliveryEtaLabel(payload)}
          </IslandLabel>
        </>
      }
      trailing={
        <IslandLabel tier="compact">{payload.service}</IslandLabel>
      }
    />
  )
}

/* ---------------------------------------------------------- expanded --- */

function DeliveryExpanded({ payload, reduced }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = deliveryAccent(payload)
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={accent}>
            <PackageIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.service}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {stageLabel(payload.stage)}
              {payload.courierName !== undefined ? ` · ${payload.courierName}` : ''}
            </IslandLabel>
          </div>
          {payload.stage !== 'delivered' && payload.etaMinutes !== undefined ? (
            <IslandLabel tier="numeric" color={accent}>
              {payload.etaMinutes}′
            </IslandLabel>
          ) : null}
        </>
      }
    >
      <IslandStages stages={DELIVERY_STAGES} current={stageIndex(payload.stage)} color={accent} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%' }}>
        <span style={{ display: 'inline-flex', width: 12, height: 12, alignItems: 'center', justifyContent: 'center', color: ISLAND_COLORS.inkSecondary }}>
          <TimerIcon />
        </span>
        <IslandLabel tier="expanded-sub" color={ISLAND_COLORS.ink}>
          {deliveryEtaLabel(payload)}
        </IslandLabel>
        <span style={{ flex: '1 1 auto' }} />
        {payload.itemCount !== undefined ? (
          <IslandLabel tier="micro">{payload.itemCount} items</IslandLabel>
        ) : null}
        {payload.orderTotalLabel !== undefined ? (
          <IslandLabel tier="micro">{payload.orderTotalLabel}</IslandLabel>
        ) : null}
      </div>
      {payload.stage === 'arriving' && !reduced ? (
        <span
          aria-hidden="true"
          style={{
            height: 2,
            borderRadius: 1,
            width: '100%',
            background: `linear-gradient(90deg, transparent, ${ISLAND_COLORS.green}, transparent)`,
            animation: 'island-arriving 1.4s linear infinite'
          }}
        />
      ) : null}
    </IslandExpandedCard>
  )
}

/* -------------------------------------------------------- registered --- */

export const deliveryRenderer = defineRenderer<Kind>('delivery', {
  title: 'Delivery',
  Glyph: DeliveryGlyph as unknown as React.ComponentType<{ payload: DeliveryPayload }>,
  Minimal: DeliveryMinimal,
  Compact: DeliveryCompact,
  Expanded: DeliveryExpanded,
  accent: deliveryAccent
})

registerActivityRenderer(deliveryRenderer)
