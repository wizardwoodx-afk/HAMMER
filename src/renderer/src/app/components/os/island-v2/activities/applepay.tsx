/**
 * SelfImpulse — Dynamic Island Apple Pay activity.
 *
 * The transaction confirmation: double-click presents the card with
 * the amount and a waiting animation while the NFC reader takes its
 * beat, then flips to the green checkmark (approved) or red cross
 * (declined) with a haptic. The compact presentation is the card
 * glyph + amount. Approved auto-dismisses so the island returns to
 * rest like a terminal receipt.
 */

import { useEffect } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { ISLAND_COLORS } from '../morph'
import { IslandCompactRow, IslandIcon, IslandLabel } from '../parts'
import type { ActivityKind, ApplePayPayload } from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { CheckIcon, PlugZapIcon, XIcon } from '../../icons'

type Kind = Extract<ActivityKind, 'applepay'>

export function payAccent(payload: ApplePayPayload): string {
  switch (payload.state) {
    case 'approved':
      return ISLAND_COLORS.green
    case 'declined':
      return ISLAND_COLORS.red
    default:
      return ISLAND_COLORS.ink
  }
}

export function payStateLabel(payload: ApplePayPayload): string {
  switch (payload.state) {
    case 'holding':
      return 'Hold near reader'
    case 'reading':
      return 'Reading…'
    case 'approved':
      return 'Done'
    case 'declined':
      return 'Declined'
  }
}

/* ------------------------------------------------------------- glyph --- */

function ApplePayGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <PlugZapIcon />
    </span>
  )
}

/* ----------------------------------------------------------- minimal --- */

function ApplePayMinimal({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
        <PlugZapIcon />
      </span>
      <IslandLabel tier="minimal" color={payAccent(payload)}>
        {payload.state === 'approved' ? '✓' : payload.state === 'declined' ? '✕' : payload.amountLabel}
      </IslandLabel>
    </span>
  )
}

/* ----------------------------------------------------------- compact --- */

function ApplePayCompact({ payload }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = payAccent(payload)
  return (
    <IslandCompactRow
      leading={
        <IslandIcon size="compact" color={accent}>
          {payload.state === 'approved' ? <CheckIcon /> : payload.state === 'declined' ? <XIcon /> : <PlugZapIcon />}
        </IslandIcon>
      }
      trailing={
        <IslandLabel tier="compact" color={accent}>
          {payload.state === 'approved' ? 'Done' : payload.state === 'declined' ? 'Declined' : payload.amountLabel}
        </IslandLabel>
      }
    />
  )
}

/* ---------------------------------------------------------- expanded --- */

function ApplePayExpanded({ payload, actions, reduced }: TypedSlotProps<Kind>): React.ReactElement {
  const accent = payAccent(payload)
  const dimmed = useReducedMotion() ?? false
  const animate = reduced || dimmed

  useEffect((): (() => void) => {
    if (payload.state !== 'approved') return (): void => undefined
    const t = setTimeout((): void => {
      actions.end()
    }, 800)
    return (): void => {
      clearTimeout(t)
    }
  }, [payload.state, actions])

  return (
    <div
      data-island-expanded=""
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        width: '100%',
        height: '100%',
        padding: '10px 18px'
      }}
    >
      <motion.div
        animate={
          animate
            ? { scale: 1, opacity: 1 }
            : payload.state === 'approved'
              ? { scale: [0.8, 1.12, 1], opacity: 1 }
              : { scale: 1, opacity: [0.6, 1, 0.6] }
        }
        transition={animate ? { duration: 0 } : { duration: payload.state === 'approved' ? 0.5 : 1.2, repeat: payload.state === 'approved' ? 0 : Infinity, ease: 'easeInOut' }}
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      >
        <IslandIcon size="expanded" color={accent}>
          {payload.state === 'approved' ? <CheckIcon /> : payload.state === 'declined' ? <XIcon /> : <PlugZapIcon />}
        </IslandIcon>
      </motion.div>
      <IslandLabel tier="expanded-title" color={ISLAND_COLORS.ink}>
        {payload.amountLabel}
      </IslandLabel>
      <IslandLabel tier="expanded-sub">
        {payStateLabel(payload)} · {payload.merchant}
      </IslandLabel>
      <IslandLabel tier="micro">
        {payload.device !== undefined ? `${payload.device}` : 'Apple Pay'}
        {payload.cardSuffix !== undefined ? ` ·· ${payload.cardSuffix}` : ''}
      </IslandLabel>
    </div>
  )
}

/* -------------------------------------------------------- registered --- */

export const applePayRenderer = defineRenderer<Kind>('applepay', {
  title: 'Apple Pay',
  Glyph: ApplePayGlyph as unknown as React.ComponentType<{ payload: ApplePayPayload }>,
  Minimal: ApplePayMinimal,
  Compact: ApplePayCompact,
  Expanded: ApplePayExpanded,
  accent: payAccent
})

registerActivityRenderer(applePayRenderer)
