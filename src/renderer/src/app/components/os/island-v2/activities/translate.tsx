/**
 * SelfImpulse — Dynamic Island translate + wallet-key activities.
 *
 *   - `translate`   — live translation: the mic glyph listens, then
 *     the translated phrase scrolls. Compact carries the language
 *     pair; expanded shows source → translated lines with the
 *     state machine (listening → translated → speaking).
 *   - `wallet-key`  — car / hotel / home keys: hold-near with the
 *     pulse ring, unlocked with the green flash. Express mode keys
 *     never show a prompt — just the confirm tick.
 */

import { ISLAND_COLORS } from '../morph'
import { IslandCompactRow, IslandExpandedCard, IslandIcon, IslandLabel, IslandRing } from '../parts'
import type { ActivityKind, TranslatePayload, WalletKeyPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { CheckIcon, GlobeIcon, KeySquareIcon, MicIcon, SpeakerIcon } from '../../icons'

/* ------------------------------------------------------- translate ---- */

type TranslateKind = Extract<ActivityKind, 'translate'>

export function translateAccent(payload: TranslatePayload): string {
  switch (payload.state) {
    case 'translated':
      return ISLAND_COLORS.green
    case 'speaking':
      return ISLAND_COLORS.blue
    default:
      return ISLAND_COLORS.ink
  }
}

function TranslateGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <GlobeIcon />
    </span>
  )
}

function TranslateMinimal({ payload }: TypedSlotProps<TranslateKind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        {payload.state === 'listening' ? <MicIcon /> : <GlobeIcon />}
      </span>
      <IslandLabel tier="minimal">{payload.targetLanguage}</IslandLabel>
    </span>
  )
}

function TranslateCompact({ payload }: TypedSlotProps<TranslateKind>): React.ReactElement {
  const accent = translateAccent(payload)
  return (
    <IslandCompactRow
      leading={
        <IslandIcon size="compact" color={accent}>
          {payload.state === 'listening' ? <MicIcon /> : <GlobeIcon />}
        </IslandIcon>
      }
      trailing={
        <IslandLabel tier="compact" color={accent}>
          {payload.sourceLanguage} → {payload.targetLanguage}
        </IslandLabel>
      }
    />
  )
}

function TranslateExpanded({ payload }: TypedSlotProps<TranslateKind>): React.ReactElement {
  const accent = translateAccent(payload)
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={accent}>
            {payload.state === 'speaking' ? <SpeakerIcon /> : <GlobeIcon />}
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">
              {payload.sourceLanguage} → {payload.targetLanguage}
            </IslandLabel>
            <IslandLabel tier="expanded-sub">{payload.state}</IslandLabel>
          </div>
        </>
      }
    >
      <IslandLabel tier="expanded-sub" truncate={false}>
        {payload.sourcePhrase}
      </IslandLabel>
      <IslandLabel tier="expanded-title" color={accent} truncate={false}>
        {payload.translatedPhrase}
      </IslandLabel>
    </IslandExpandedCard>
  )
}

export const translateRenderer = defineRenderer<TranslateKind>('translate', {
  title: 'Translate',
  Glyph: TranslateGlyph as unknown as React.ComponentType<{ payload: TranslatePayload }>,
  Minimal: TranslateMinimal,
  Compact: TranslateCompact,
  Expanded: TranslateExpanded,
  accent: translateAccent
})

registerActivityRenderer(translateRenderer)

/* ------------------------------------------------------ wallet key ---- */

type WalletKeyKind = Extract<ActivityKind, 'wallet-key'>

export function walletKeyAccent(payload: WalletKeyPayload): string {
  switch (payload.state) {
    case 'unlocked':
      return ISLAND_COLORS.green
    case 'locked':
      return ISLAND_COLORS.inkSecondary
    default:
      return ISLAND_COLORS.blue
  }
}

export function walletKeyKindLabel(kind: WalletKeyPayload['kind']): string {
  switch (kind) {
    case 'car':
      return 'Car Key'
    case 'hotel':
      return 'Hotel Key'
    case 'home':
      return 'Home Key'
    case 'office':
      return 'Office Key'
    case 'transit':
      return 'Transit Pass'
  }
}

function WalletKeyGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color: ISLAND_COLORS.blue }}>
      <KeySquareIcon />
    </span>
  )
}

function WalletKeyMinimal({ payload }: TypedSlotProps<WalletKeyKind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '100%', color: walletKeyAccent(payload) }}>
      {payload.state === 'unlocked' ? <CheckIcon /> : <KeySquareIcon />}
    </span>
  )
}

function WalletKeyCompact({ payload }: TypedSlotProps<WalletKeyKind>): React.ReactElement {
  const accent = walletKeyAccent(payload)
  return (
    <IslandCompactRow
      leading={
        <IslandIcon size="compact" color={accent}>
          {payload.state === 'unlocked' ? <CheckIcon /> : <KeySquareIcon />}
        </IslandIcon>
      }
      trailing={
        <IslandLabel tier="compact" color={accent}>
          {payload.state === 'unlocked' ? 'Unlocked' : 'Hold Near'}
        </IslandLabel>
      }
    />
  )
}

function WalletKeyExpanded({ payload }: TypedSlotProps<WalletKeyKind>): React.ReactElement {
  const accent = walletKeyAccent(payload)
  return (
    <IslandExpandedCard
      header={
        <>
          <IslandRing progress={payload.state === 'unlocked' ? 1 : 0.4} size={30} thickness={3} color={accent}>
            <span style={{ display: 'inline-flex', width: 13, height: 13, color: accent }}>
              {payload.state === 'unlocked' ? <CheckIcon /> : <KeySquareIcon />}
            </span>
          </IslandRing>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.device}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {walletKeyKindLabel(payload.kind)} · {payload.state}
            </IslandLabel>
          </div>
        </>
      }
    >
      {payload.batteryLabel !== undefined ? (
        <IslandLabel tier="micro">key battery {payload.batteryLabel}</IslandLabel>
      ) : null}
    </IslandExpandedCard>
  )
}

export const walletKeyRenderer = defineRenderer<WalletKeyKind>('wallet-key', {
  title: 'Wallet Key',
  Glyph: WalletKeyGlyph as unknown as React.ComponentType<{ payload: WalletKeyPayload }>,
  Minimal: WalletKeyMinimal,
  Compact: WalletKeyCompact,
  Expanded: WalletKeyExpanded,
  accent: walletKeyAccent
})

registerActivityRenderer(walletKeyRenderer)
