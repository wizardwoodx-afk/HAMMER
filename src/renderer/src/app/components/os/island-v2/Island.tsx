/**
 * SelfImpulse — <Island />, the Dynamic Island shell.
 *
 * The choreography component: it subscribes to the island store,
 * computes the geometry for the current state, and morphs the chrome
 * (width, height, radius) between Apple's five presentations on the
 * island spring curves. Everything inside the chrome is drawn by a
 * per-kind renderer looked up in the registry; this component only
 * owns shape, gestures and accessibility.
 *
 * Interaction contract (exactly the iOS one):
 *   - tap           → activate (renderer decides; default expands)
 *   - long-press    → expand to the card
 *   - swipe-x       → cycle between simultaneous activities
 *   - swipe-up      → collapse the card
 *   - Enter / Space / Escape / ArrowLeft / ArrowRight — keyboard parity
 *
 * Accessibility: the island is one `role="complementary"` region with
 * an ARIA live channel; expanded cards trap focus on their controls;
 * every morph is announced by state change, not animation.
 */

import { forwardRef, useCallback, useEffect, useMemo, useRef } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { DEVICE_SPECS, islandGeometry } from './geometry'
import { ISLAND_COLORS, ISLAND_FONT_STACK, ambientFactor, islandSpring, springForTransition } from './morph'
import { IslandPulse } from './parts'
import { useIslandSelector, useIslandSurfaceStore } from './IslandProvider'
import { getRenderer } from './activities/registry'
import type { RendererActions } from './activities/registry'
import './activities/register-all'
import { createIslandGestures } from './gestures'
import type { ActivityRecord } from './types'

export interface IslandProps {
  /** Render scale: Apple points × this = pixels. Default 2 (retina-authentic). */
  scale?: number
  /** Fires when a tap activates the island and no renderer overrides. */
  onActivate?: (record: ActivityRecord) => void
  /** Fixed width override (px) — the playground computes scale from it. */
  width?: number
  className?: string
  /** Test id hook. */
  'data-testid'?: string
}

/**
 * The Dynamic Island. Render inside `<IslandProvider>`, usually via
 * `<IslandDevice>` (which adds the phone frame + wallpaper).
 */
export const Island = forwardRef<HTMLDivElement, IslandProps>(function Island(
  { scale = 2, onActivate, className, 'data-testid': testId = 'island' },
  ref
) {
  const reduced = useReducedMotion() ?? false
  const store = useIslandSurfaceStore()

  const state = useIslandSelector((s): typeof s.state => s.state)
  const activities = useIslandSelector((s): typeof s.activities => s.activities)
  const selectedId = useIslandSelector((s): typeof s.selectedId => s.selectedId)
  const expandedId = useIslandSelector((s): typeof s.expandedId => s.expandedId)
  const device = useIslandSelector((s): typeof s.device => s.device)
  const ambient = useIslandSelector((s): typeof s.ambient => s.ambient)
  const pulse = useIslandSelector((s): typeof s.pulse => s.pulse)
  const settings = useIslandSelector((s): typeof s.settings => s.settings)

  const spec = DEVICE_SPECS[device]
  const primary = useMemo(
    (): ActivityRecord | undefined => activities.find((r): boolean => r.id === selectedId) ?? activities[0],
    [activities, selectedId]
  )
  const expandedRecord = useMemo(
    (): ActivityRecord | undefined => activities.find((r): boolean => r.id === expandedId),
    [activities, expandedId]
  )
  const showing = expandedRecord ?? primary

  const bubbleCount = Math.max(0, Math.min(activities.length - 1, settings.maxBubbles))
  const geometry = useMemo(
    (): ReturnType<typeof islandGeometry> => islandGeometry(state, device, { bubbleCount }),
    [state, device, bubbleCount]
  )
  const ambientDim = ambientFactor(ambient)

  /* ---------------------------------------------------------- actions -- */

  const actionsFor = useCallback(
    (record: ActivityRecord): RendererActions => ({
      // Renderer payloads are opaque at the shell — the engine's
      // generic update re-narrows them by the record's own kind.
      update: (payload): void => {
        store.getState().updateActivity(record.id, payload as never)
      },
      end: (): void => {
        store.getState().endActivity(record.id)
      },
      pulse: (kind): void => {
        store.getState().pulseHaptic(kind)
      }
    }),
    [store]
  )

  /* ---------------------------------------------------------- gestures -- */

  const recognizerRef = useRef<ReturnType<typeof createIslandGestures> | null>(null)
  if (recognizerRef.current === null) {
    // Gesture handlers read the store at CALL time — a recognizer
    // created once would otherwise close over the first render's
    // (empty) stack, and long-presses would never find a target.
    recognizerRef.current = createIslandGestures({
      onActivate: (): void => {
        const s = store.getState()
        const record =
          s.activities.find((r): boolean => r.id === s.selectedId) ?? s.activities[0]
        if (record === undefined) return
        const renderer = getRenderer(record.kind)
        if (renderer === undefined) {
          onActivate?.(record)
          return
        }
        // Renderers with interactive controls default to expand-on-tap;
        // informational ones surface onActivate to the app.
        const informational =
          record.kind === 'faceid' ||
          record.kind === 'applepay' ||
          record.kind === 'silent' ||
          record.kind === 'flashlight' ||
          record.kind === 'focus'
        if (informational) {
          onActivate?.(record)
        } else {
          s.expand(record.id)
        }
      },
      onLongPress: (): void => {
        const s = store.getState()
        const record =
          s.activities.find((r): boolean => r.id === s.selectedId) ?? s.activities[0]
        if (record !== undefined) s.expand(record.id)
      },
      onSwipeLeft: (): void => {
        store.getState().cycleSelection(1)
      },
      onSwipeRight: (): void => {
        store.getState().cycleSelection(-1)
      },
      onSwipeUp: (): void => {
        store.getState().collapse()
      }
    })
  }
  const recognizer = recognizerRef.current

  useEffect((): (() => void) => {
    const node = chromeRef.current
    if (node === null) return (): void => undefined
    const down = (e: PointerEvent): void => recognizer.onPointerDown(e)
    const move = (e: PointerEvent): void => recognizer.onPointerMove(e)
    const up = (e: PointerEvent): void => recognizer.onPointerUp(e)
    node.addEventListener('pointerdown', down)
    node.addEventListener('pointermove', move)
    node.addEventListener('pointerup', up)
    node.addEventListener('pointercancel', up)
    return (): void => {
      node.removeEventListener('pointerdown', down)
      node.removeEventListener('pointermove', move)
      node.removeEventListener('pointerup', up)
      node.removeEventListener('pointercancel', up)
    }
  }, [recognizer])

  const chromeRef = useRef<HTMLDivElement | null>(null)

  /* ------------------------------------------------------- keyboard ----- */

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent): void => {
      const record = showing
      switch (event.key) {
        case 'Enter':
        case ' ':
          event.preventDefault()
          if (record !== undefined) {
            if (state === 'expanded') store.getState().collapse()
            else store.getState().expand(record.id)
          }
          break
        case 'Escape':
          event.preventDefault()
          store.getState().collapse()
          break
        case 'ArrowLeft':
          event.preventDefault()
          store.getState().cycleSelection(-1)
          break
        case 'ArrowRight':
          event.preventDefault()
          store.getState().cycleSelection(1)
          break
      }
    },
    [showing, state, store]
  )

  /* --------------------------------------------------------- renders --- */

  const renderer = showing !== undefined ? getRenderer(showing.kind) : undefined
  const spring = springForTransition('idle', state)
  const transition = reduced ? { duration: 0 } : islandSpring(spring)

  // The chrome rect, scaled to pixels, positioned absolutely within a
  // full-width stable root.
  const pill = geometry.pill
  const chromeStyle: React.CSSProperties = {
    position: 'absolute',
    left: pill.x * scale,
    top: 0,
    width: pill.width * scale,
    height: pill.height * scale,
    borderRadius: pill.radius * scale,
    background: ISLAND_COLORS.chrome,
    overflow: 'hidden',
    pointerEvents: 'auto',
    cursor: activities.length > 0 ? 'pointer' : 'default'
  }

  // Content lives in a point-sized box scaled up — text stays crisp.
  const contentBox: React.CSSProperties = {
    width: pill.width,
    height: pill.height,
    transform: `scale(${scale})`,
    transformOrigin: 'top left',
    opacity: ambientDim,
    display: 'flex',
    alignItems: 'stretch'
  }

  const dot = useMemo((): { x: number; y: number; d: number } => {
    const d = spec.cameraDotDiameter
    // In idle, the dot sits right of the pill box; in larger states it
    // keeps its absolute screen position inside the widened chrome.
    const idlePillW = spec.idleWidth - d - 6.5
    const screenX = (spec.screenWidth - spec.idleWidth) / 2 + idlePillW + 6.5
    return {
      x: state === 'idle' || state === 'minimal' ? pill.x + pill.width : screenX,
      y: (pill.height - d) / 2,
      d
    }
  }, [spec, pill, state])

  const renderSlot = (slot: 'Compact' | 'Expanded' | 'Minimal'): React.ReactNode => {
    if (showing === undefined || renderer === undefined) return null
    const Slot = slot === 'Minimal' ? renderer.Minimal : renderer[slot]
    if (Slot === undefined) return null
    return (
      <Slot
        payload={showing.payload}
        record={showing}
        actions={actionsFor(showing)}
        reduced={reduced}
      />
    )
  }

  const bubbleRecords = activities.filter((r): boolean => r.id !== primary?.id).slice(0, settings.maxBubbles)

  const regionLabel =
    activities.length === 0
      ? 'Dynamic Island'
      : `Dynamic Island, ${activities.length} ${activities.length === 1 ? 'activity' : 'activities'}`

  return (
    <div
      ref={ref}
      data-testid={testId}
      data-island-state={state}
      data-activity-count={activities.length}
      className={className}
      role="complementary"
      aria-label={regionLabel}
      style={{
        position: 'relative',
        width: '100%',
        height: Math.max(spec.idleHeight, pill.height) * scale,
        fontFamily: ISLAND_FONT_STACK,
        pointerEvents: 'none',
        outline: 'none',
        WebkitUserSelect: 'none',
        userSelect: 'none',
        touchAction: 'none'
      }}
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-live="polite"
      aria-atomic={false}
    >
      {/* The chrome — the morphing black pill. */}
      <motion.div
        ref={chromeRef}
        data-island-chrome=""
        data-island-state={state}
        style={chromeStyle}
        animate={{
          left: pill.x * scale,
          top: 0,
          width: pill.width * scale,
          height: pill.height * scale,
          borderRadius: pill.radius * scale
        }}
        transition={transition}
        initial={false}
      >
        {/* Camera dot — the sensor silhouette stays visible under light. */}
        <span
          aria-hidden="true"
          data-island-camera=""
          style={{
            position: 'absolute',
            left: (dot.x - pill.x) * scale,
            top: dot.y * scale,
            width: dot.d * scale,
            height: dot.d * scale,
            borderRadius: (dot.d / 2) * scale,
            background: 'rgba(255,255,255,0.045)'
          }}
        />

        {/* Content per state. */}
        <div style={contentBox}>
          {state === 'idle' ? null : null}
          {state === 'minimal' ? renderSlot('Minimal') : null}
          {state === 'compact' ? renderSlot('Compact') : null}
          {state === 'expanded' || state === 'maximal' ? renderSlot('Expanded') : null}
        </div>

        {/* Visual haptic ripple. */}
        {settings.haptics && pulse !== null ? <IslandPulse sequence={pulse.sequence} kind={pulse.kind} /> : null}
      </motion.div>

      {/* Detached minimal bubbles for simultaneous activities.
          No AnimatePresence: exit animations leave zombie nodes in
          happy-dom, and an island that lies about its own bubble
          count is worse than an instant dismissal. Arrival still
          springs — the pop is the signature; the exit is a collapse. */}
      <>
        {bubbleRecords.map((record, i): React.ReactElement => {
          const bubble = geometry.bubbles[i]
          if (bubble === undefined) return null as unknown as React.ReactElement
          const bubbleRenderer = getRenderer(record.kind)
          const Glyph = bubbleRenderer?.Glyph
          const key = `bubble-${record.id}`
          return (
            <motion.div
              key={key}
              data-island-bubble=""
              data-bubble-kind={record.kind}
              initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.4, x: 0 }}
              animate={{ opacity: 1, scale: 1, x: 0 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.4 }}
              transition={reduced ? { duration: 0 } : islandSpring('bubble')}
              role="button"
              aria-label={`${bubbleRenderer?.title ?? record.kind} activity`}
              tabIndex={-1}
              onPointerDown={(e): void => recognizer.onPointerDown(e.nativeEvent)}
              onPointerUp={(e): void => {
                // A bubble tap selects its activity; the recognizer also
                // receives the gesture for long-press expansion.
                recognizer.onPointerUp(e.nativeEvent)
                store.getState().select(record.id)
              }}
              onPointerMove={(e): void => recognizer.onPointerMove(e.nativeEvent)}
              onPointerCancel={(e): void => recognizer.onPointerUp(e.nativeEvent)}
              style={{
                position: 'absolute',
                left: bubble.x * scale,
                top: 0,
                width: bubble.width * scale,
                height: bubble.height * scale,
                borderRadius: (bubble.height / 2) * scale,
                background: ISLAND_COLORS.chrome,
                overflow: 'hidden',
                pointerEvents: 'auto',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <div
                style={{
                  width: bubble.width,
                  height: bubble.height,
                  transform: `scale(${scale})`,
                  transformOrigin: 'top left',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  opacity: ambientDim
                }}
              >
                {Glyph !== undefined ? <Glyph payload={record.payload} /> : null}
              </div>
            </motion.div>
          )
        })}
      </>
    </div>
  )
})

/**
 * Announcement-only subregion: the ARIA text mirrors of island
 * changes. Kept separate so the live region never reads geometry.
 */
export function IslandAnnouncer(): React.ReactElement {
  const activities = useIslandSelector((s): typeof s.activities => s.activities)
  const state = useIslandSelector((s): typeof s.state => s.state)
  const text =
    activities.length === 0
      ? 'No live activities'
      : `${activities.length} live ${activities.length === 1 ? 'activity' : 'activities'}: ${activities
          .map((r): string => r.kind)
          .join(', ')}. Island ${state}.`
  return (
    <span role="status" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}>
      {text}
    </span>
  )
}
