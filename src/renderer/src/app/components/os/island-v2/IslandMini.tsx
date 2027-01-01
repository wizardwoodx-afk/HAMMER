/**
 * SelfImpulse — <IslandMini />.
 *
 * The embedded island: the compact presentation only, sized for
 * dashboards, headers and list rows — anywhere the full five-state
 * choreography would be noise but one live datum still matters.
 * It renders the same chrome, the same renderer, the same store;
 * it just never expands. A tap still opens the *app* (the onOpen
 * callback), exactly as the real compact pill does when no card is
 * mounted.
 *
 * The surface deliberately has no gestures beyond the tap: a mini
 * island that grew would be a full island.
 */

import { forwardRef, useMemo } from 'react'
import { ISLAND_COLORS, ISLAND_FONT_STACK } from './morph'
import { DEVICE_SPECS, compactPill } from './geometry'
import { useIslandSelector, useIslandSurfaceStore } from './IslandProvider'
import { getRenderer } from './activities/registry'
import './activities/register-all'
import type { ActivityRecord, IslandDeviceClass } from './types'

export interface IslandMiniProps {
  /** Pin to a specific activity id; default: the stack head. */
  activityId?: string
  /** Device geometry class (default standard). */
  device?: IslandDeviceClass
  /** Pixel scale: Apple points × scale = px (default 1). */
  scale?: number
  /** Fires when tapped — the app opens. */
  onOpen?: (record: ActivityRecord) => void
  'data-testid'?: string
}

/**
 * The embedded mini island — compact chrome, no expansion.
 */
export const IslandMini = forwardRef<HTMLDivElement, IslandMiniProps>(function IslandMini(
  { activityId, device = 'standard', scale = 1, onOpen, 'data-testid': testId = 'island-mini' },
  ref
) {
  const store = useIslandSurfaceStore()
  const activities = useIslandSelector((s): ActivityRecord[] => s.activities)
  const record = useMemo(
    (): ActivityRecord | undefined =>
      (activityId !== undefined ? activities.find((r): boolean => r.id === activityId) : undefined) ??
      activities[0],
    [activities, activityId]
  )
  const spec = DEVICE_SPECS[device]
  const pill = compactPill(spec)

  if (record === undefined) {
    // Resting state: the idle silhouette, tiny.
    return (
      <div
        ref={ref}
        data-testid={testId}
        data-island-state="idle"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: ISLAND_FONT_STACK,
          height: spec.idleHeight * scale
        }}
      >
        <div
          aria-label="Dynamic Island idle"
          style={{
            width: spec.idleWidth * scale,
            height: spec.idleHeight * scale,
            borderRadius: spec.idleRadius * scale,
            background: ISLAND_COLORS.chrome
          }}
        />
      </div>
    )
  }

  const renderer = getRenderer(record.kind)
  const Compact = renderer?.Compact

  return (
    <div
      ref={ref}
      data-testid={testId}
      data-island-state="compact"
      data-mini-kind={record.kind}
      role="button"
      tabIndex={0}
      aria-label={`${renderer?.title ?? record.kind} — compact`}
      onClick={(): void => {
        onOpen?.(record)
      }}
      onKeyDown={(e): void => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen?.(record)
        }
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontFamily: ISLAND_FONT_STACK,
        height: spec.idleHeight * scale,
        cursor: 'pointer',
        outline: 'none'
      }}
    >
      <div
        style={{
          width: pill.width * scale,
          height: pill.height * scale,
          borderRadius: pill.radius * scale,
          background: ISLAND_COLORS.chrome,
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'stretch'
        }}
      >
        {Compact !== undefined ? (
          <div
            style={{
              width: pill.width,
              height: pill.height,
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
              display: 'flex',
              alignItems: 'stretch'
            }}
          >
            <Compact
              payload={record.payload}
              record={record}
              actions={{
                update: (payload): void => {
                  store.getState().updateActivity(record.id, payload as never)
                },
                end: (): void => {
                  store.getState().endActivity(record.id)
                },
                pulse: (kind): void => {
                  store.getState().pulseHaptic(kind)
                }
              }}
              reduced={false}
            />
          </div>
        ) : null}
      </div>
    </div>
  )
})
