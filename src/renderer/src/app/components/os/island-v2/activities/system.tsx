/**
 * SelfImpulse — Dynamic Island focus + silent + flashlight activities.
 *
 * The system toggle trio. These are the *quiet* island residents —
 * they appear, confirm, and leave:
 *
 *   - `focus`    — the Focus mode switch: moon glyph, mode name,
 *                  until-label; expanded lists allowed apps count.
 *   - `silent`  — the bell with slash glyph; expanded shows the
 *                  vibrate-on-silent hardware state.
 *   - `flashlight` — the torch: on with a bright beam, off when
 *                  toggled; expanded exposes the brightness level bar.
 *
 * All three auto-expire: a toggle indicator's job is confirmation,
 * not persistence — the effect below ends the activity after the
 * settle window (2.4s) exactly as iOS does.
 */

import { useEffect } from 'react'
import { ISLAND_COLORS } from '../morph'
import { IslandBar, IslandCompactRow, IslandExpandedCard, IslandIcon, IslandLabel } from '../parts'
import type {
  ActivityKind,
  FlashlightPayload,
  FocusPayload,
  SilentPayload
} from '../types'
import { defineRenderer, registerActivityRenderer, type TypedSlotProps } from './registry'
import { BellIcon, BellOffIcon, FlashlightIcon, MoonStarIcon } from '../../icons'

/** How long a toggle indicator stays up before auto-ending (ms). */
export const TOGGLE_RESIDENCE_MS = 2400

/* -------------------------------------------------------- focus mode --- */

type FocusKind = Extract<ActivityKind, 'focus'>

export function focusModeLabel(mode: FocusPayload['mode']): string {
  switch (mode) {
    case 'do-not-disturb':
      return 'Do Not Disturb'
    case 'personal':
      return 'Personal'
    case 'work':
      return 'Work'
    case 'sleep':
      return 'Sleep'
    case 'driving':
      return 'Driving'
    case 'fitness':
      return 'Fitness'
    case 'gaming':
      return 'Gaming'
    case 'reading':
      return 'Reading'
    case 'mindfulness':
      return 'Mindfulness'
  }
}

function FocusGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', color: ISLAND_COLORS.indigo }}>
      <MoonStarIcon />
    </span>
  )
}

function FocusCompact({ payload }: TypedSlotProps<FocusKind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <IslandIcon size="compact" color={payload.enabled ? ISLAND_COLORS.indigo : ISLAND_COLORS.inkSecondary}>
          <MoonStarIcon />
        </IslandIcon>
      }
      trailing={
        <IslandLabel tier="compact" color={payload.enabled ? ISLAND_COLORS.indigo : ISLAND_COLORS.inkSecondary}>
          {focusModeLabel(payload.mode)} {payload.enabled ? 'On' : 'Off'}
        </IslandLabel>
      }
    />
  )
}

function FocusExpanded({ payload, actions }: TypedSlotProps<FocusKind>): React.ReactElement {
  useEffect((): (() => void) => {
    const t = setTimeout((): void => {
      actions.end()
    }, TOGGLE_RESIDENCE_MS)
    return (): void => {
      clearTimeout(t)
    }
  }, [actions])

  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={payload.enabled ? ISLAND_COLORS.indigo : ISLAND_COLORS.inkSecondary}>
            <MoonStarIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">
              {focusModeLabel(payload.mode)} {payload.enabled ? 'On' : 'Off'}
            </IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.untilLabel !== undefined ? `until ${payload.untilLabel}` : 'until you turn it off'}
            </IslandLabel>
          </div>
        </>
      }
    >
      <IslandLabel tier="expanded-sub">
        {payload.allowedApps !== undefined
          ? `${payload.allowedApps} ${payload.allowedApps === 1 ? 'app' : 'apps'} allowed`
          : 'Allowed apps only'}
      </IslandLabel>
    </IslandExpandedCard>
  )
}

export const focusRenderer = defineRenderer<FocusKind>('focus', {
  title: 'Focus',
  Glyph: FocusGlyph as unknown as React.ComponentType<{ payload: FocusPayload }>,
  Compact: FocusCompact,
  Expanded: FocusExpanded,
  accent: (): string => ISLAND_COLORS.indigo
})

registerActivityRenderer(focusRenderer)

/* --------------------------------------------------------- silent ---- */

type SilentKind = Extract<ActivityKind, 'silent'>

function SilentMinimal({ payload }: TypedSlotProps<SilentKind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '100%', color: payload.silent ? ISLAND_COLORS.ink : ISLAND_COLORS.inkSecondary }}>
      {payload.silent ? <BellOffIcon /> : <BellIcon />}
    </span>
  )
}

function SilentGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <BellOffIcon />
    </span>
  )
}

function SilentCompact({ payload }: TypedSlotProps<SilentKind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <IslandIcon size="compact" color={ISLAND_COLORS.ink}>
          {payload.silent ? <BellOffIcon /> : <BellIcon />}
        </IslandIcon>
      }
      trailing={
        <IslandLabel tier="compact">{payload.silent ? 'Silent' : 'Ring'}</IslandLabel>
      }
    />
  )
}

function SilentExpanded({ payload, actions }: TypedSlotProps<SilentKind>): React.ReactElement {
  useEffect((): (() => void) => {
    const t = setTimeout((): void => {
      actions.end()
    }, TOGGLE_RESIDENCE_MS)
    return (): void => {
      clearTimeout(t)
    }
  }, [actions])

  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded">
            {payload.silent ? <BellOffIcon /> : <BellIcon />}
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">{payload.silent ? 'Silent' : 'Ring'}</IslandLabel>
            <IslandLabel tier="expanded-sub">
              Vibrate on silent is {payload.vibrate ? 'on' : 'off'}
            </IslandLabel>
          </div>
        </>
      }
    />
  )
}

export const silentRenderer = defineRenderer<SilentKind>('silent', {
  title: 'Silent',
  Glyph: SilentGlyph as unknown as React.ComponentType<{ payload: SilentPayload }>,
  Minimal: SilentMinimal,
  Compact: SilentCompact,
  Expanded: SilentExpanded
})

registerActivityRenderer(silentRenderer)

/* ------------------------------------------------------ flashlight --- */

type TorchKind = Extract<ActivityKind, 'flashlight'>

function FlashlightGlyph(): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center' }}>
      <FlashlightIcon />
    </span>
  )
}

function FlashlightMinimal({ payload }: TypedSlotProps<TorchKind>): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '100%', color: payload.on ? ISLAND_COLORS.yellow : ISLAND_COLORS.inkSecondary }}>
      <FlashlightIcon />
    </span>
  )
}

function FlashlightCompact({ payload }: TypedSlotProps<TorchKind>): React.ReactElement {
  return (
    <IslandCompactRow
      leading={
        <IslandIcon size="compact" color={payload.on ? ISLAND_COLORS.yellow : ISLAND_COLORS.inkSecondary}>
          <FlashlightIcon />
        </IslandIcon>
      }
      trailing={
        <IslandLabel tier="compact" color={payload.on ? ISLAND_COLORS.yellow : ISLAND_COLORS.inkSecondary}>
          {payload.on ? 'On' : 'Off'}
        </IslandLabel>
      }
    />
  )
}

function FlashlightExpanded({ payload, actions }: TypedSlotProps<TorchKind>): React.ReactElement {
  useEffect((): (() => void) => {
    const t = setTimeout((): void => {
      actions.end()
    }, TOGGLE_RESIDENCE_MS)
    return (): void => {
      clearTimeout(t)
    }
  }, [actions])

  return (
    <IslandExpandedCard
      header={
        <>
          <IslandIcon size="expanded" color={payload.on ? ISLAND_COLORS.yellow : ISLAND_COLORS.inkSecondary}>
            <FlashlightIcon />
          </IslandIcon>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: '1 1 auto' }}>
            <IslandLabel tier="expanded-title">Flashlight</IslandLabel>
            <IslandLabel tier="expanded-sub">
              {payload.on ? `On · ${Math.round(payload.level * 100)}%` : 'Off'}
            </IslandLabel>
          </div>
        </>
      }
    >
      <IslandBar
        progress={payload.on ? payload.level : 0}
        height={4}
        color={ISLAND_COLORS.yellow}
        aria-label="Flashlight brightness"
      />
    </IslandExpandedCard>
  )
}

export const flashlightRenderer = defineRenderer<TorchKind>('flashlight', {
  title: 'Flashlight',
  Glyph: FlashlightGlyph as unknown as React.ComponentType<{ payload: FlashlightPayload }>,
  Minimal: FlashlightMinimal,
  Compact: FlashlightCompact,
  Expanded: FlashlightExpanded,
  accent: (payload): string => (payload.on ? ISLAND_COLORS.yellow : ISLAND_COLORS.inkSecondary)
})

registerActivityRenderer(flashlightRenderer)
