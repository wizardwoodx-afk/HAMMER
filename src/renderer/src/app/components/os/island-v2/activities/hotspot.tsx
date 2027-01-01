/**
 * SelfImpulse — Dynamic Island hotspot activity.
 *
 * Personal hotspot active: the chain-link glyph + client count on
 * the compact pill; expanded shows the tether type, byte count and
 * connected devices. Green when clients are connected, plain when
 * broadcasting empty.
 */

import { ISLAND_COLORS } from '../morph'
import { IslandCompactRow, IslandExpandedCard, IslandIcon, IslandLabel } from '../parts'
import type { ActivityKind, HotspotPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { RadioIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'hotspot'>

export function hotspotAccent(payload: HotspotPayload): string {
  return payload.clients > 0 ? ISLAND_COLORS.green : ISLAND_COLORS.ink
}

export function hotspotViaLabel(via: HotspotPayload['via']): string {
  switch (via) {
    case 'usb':
      return 'USB'
    case 'wifi':
      return 'Wi-Fi'
    case 'bluetooth':
      return 'Bluetooth'
  }
}

/* ------------------------------------------------------------- glyph --- */

function HotspotGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <RadioIcon />
    </span>
  )
}

function HotspotMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <RadioIcon />
      </span>
      <IslandLabel tier="minimal">{payload.clients}</IslandLabel>
    </span>
  )
}

function HotspotCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <>
          <IslandIcon size="compact" color={hotspotAccent(payload)}>
            <RadioIcon />
          </IslandIcon>
          <IslandLabel tier="compact" color={hotspotAccent(payload)}>
            {payload.clients}
          </IslandLabel>
        </>
      }
      trailing={
        <IslandLabel tier="compact">Hotspot</IslandLabel>
      }
    />
  )
}

function HotspotExpanded({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={hotspotAccent(payload)}>
            <RadioIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">Personal Hotspot</IslandLabel>
            <IslandLabel tier="expanded-sub">via {hotspotViaLabel(payload.via)}</IslandLabel>
          </div>
          <IslandLabel tier="numeric" color={hotspotAccent(payload)}>
            {payload.clients}
          </IslandLabel>
        </>
      }
    >
      <IslandLabel tier="expanded-sub">
        {payload.clients === 0
          ? 'No devices connected'
          : `${payload.clients} ${payload.clients === 1 ? 'device' : 'devices'} connected`}
      </IslandLabel>
      <IslandLabel tier="micro">transferred {payload.bytesLabel}</IslandLabel>
    </IslandExpandedCard>
  )
}

/* -------------------------------------------------------- registered --- */

export const hotspotRenderer = defineRenderer<Kind>('hotspot', {
  title: 'Hotspot',
  Glyph: HotspotGlyph as unknown as React.ComponentType<{ payload: HotspotPayload }>,
  Minimal: HotspotMinimal,
  Compact: HotspotCompact,
  Expanded: HotspotExpanded,
  accent: hotspotAccent
})

registerActivityRenderer(hotspotRenderer)
