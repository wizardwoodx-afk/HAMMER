/**
 * SelfImpulse — <IslandStatusBar />.
 *
 * The iOS status bar furniture around the island: wall-clock left,
 * signal + wifi + battery glyphs right. Sits exactly at Apple's
 * vertical rhythm (island spans 37pt, status furniture vertically
 * centers in it). The clock ticks every 30s and formats locale-aware;
 * the battery reads from island settings demo state.
 */

import { forwardRef, useEffect, useState } from 'react'
import { ISLAND_COLORS, ISLAND_FONT_STACK } from './morph'
import type { IslandAmbient } from './types'

export interface IslandStatusBarProps {
  /** Wall clock override (ISO string or epoch ms) — tests pass fixed. */
  now?: number
  /** Battery percent to render. */
  batteryLevel?: number
  /** Signal bars 0..4. */
  signalBars?: 0 | 1 | 2 | 3 | 4
  /** Whether wifi is connected. */
  wifi?: boolean
  /** Ambient dim factor applies. */
  ambient?: IslandAmbient
  /** Points scale (matches the Island's). */
  scale?: number
  'data-testid'?: string
}

/** Format the wall clock as h:mm. */
export function formatStatusBarClock(date: Date): string {
  const h = date.getHours()
  const m = date.getMinutes()
  return `${h}:${String(m).padStart(2, '0')}`
}

/** One signal bar rung. */
function SignalBars({ bars, color }: { bars: number; color: string }): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'flex-end', gap: 1.5 }} aria-label={`Signal ${bars} of 4`} role="img">
      {[0, 1, 2, 3].map((i): React.ReactElement => (
        <span
          key={i}
          style={{
            width: 3,
            height: 4 + i * 2.5,
            borderRadius: 1,
            background: i < bars ? color : ISLAND_COLORS.track
          }}
        />
      ))}
    </span>
  )
}

/**
 * The status bar. Renders in island points; the device frame scales it.
 */
export const IslandStatusBar = forwardRef<HTMLDivElement, IslandStatusBarProps>(function IslandStatusBar(
  {
    now,
    batteryLevel = 87,
    signalBars = 4,
    wifi = true,
    ambient = 'bright',
    scale = 1,
    'data-testid': testId = 'island-status-bar'
  },
  ref
) {
  const [tickNow, setTickNow] = useState<number>(() => now ?? Date.now())
  useEffect((): (() => void) => {
    if (now !== undefined) return (): void => undefined
    const i = setInterval((): void => {
      setTickNow(Date.now())
    }, 30_000)
    return (): void => {
      clearInterval(i)
    }
  }, [now])

  const opacity = ambient === 'bright' ? 1 : ambient === 'dim' ? 0.4 : 0
  const color = ISLAND_COLORS.ink
  const date = new Date(now !== undefined ? now : tickNow)

  return (
    <div
      ref={ref}
      data-testid={testId}
      aria-hidden={false}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        width: '100%',
        height: 37,
        padding: '0 26px',
        fontFamily: ISLAND_FONT_STACK,
        color,
        opacity,
        transform: `scale(${scale})`,
        transformOrigin: 'top center',
        position: 'absolute',
        left: 0,
        top: 0,
        pointerEvents: 'none',
        boxSizing: 'border-box'
      }}
    >
      <span
        data-testid="island-status-clock"
        style={{ fontSize: 15, fontWeight: 600, letterSpacing: '0.02em' }}
      >
        {formatStatusBarClock(date)}
      </span>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <SignalBars bars={signalBars} color={color} />
        {wifi ? (
          <span aria-label="Wi-Fi connected" role="img" style={{ display: 'inline-flex', alignItems: 'center' }}>
            <svg width="16" height="12" viewBox="0 0 16 12" fill="none" aria-hidden="true">
              <path d="M1.2 4.4C4.2 1.8 8 1.8 14.8 4.4" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
              <path d="M3.6 7.1C5.6 5.4 8.4 5.4 12.4 7.1" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
              <circle cx="8" cy="10" r="1.5" fill={color} />
            </svg>
          </span>
        ) : null}
        <span
          role="img"
          aria-label={`Battery ${batteryLevel} percent`}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 1.5 }}
        >
          <span
            style={{
              width: 24,
              height: 12,
              borderRadius: 3.5,
              border: `1px solid ${ISLAND_COLORS.hairline}`,
              padding: 1,
              display: 'inline-flex',
              alignItems: 'center'
            }}
          >
            <span
              style={{
                width: `${Math.min(100, Math.max(0, batteryLevel))}%`,
                height: '100%',
                background: batteryLevel <= 20 ? ISLAND_COLORS.red : color,
                borderRadius: 2
              }}
            />
          </span>
          <span style={{ width: 1.5, height: 4.5, borderRadius: 1, background: ISLAND_COLORS.hairline }} />
        </span>
      </span>
    </div>
  )
})
