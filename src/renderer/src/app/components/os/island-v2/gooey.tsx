/**
 * SelfImpulse — Dynamic Island gooey layer.
 *
 * The liquid merge. When a second activity arrives, Apple's island
 * doesn't slide a bubble out — the bubble *pours* out of the pill,
 * connected by a stretching liquid neck that thins and snaps. The
 * Android rebuilds do it with an AGSL shader (blur the alpha
 * channel, then cut it hard at ~50%); the web's identical
 * construction is an SVG `feGaussianBlur` + `feColorMatrix` pair.
 *
 * Architecture note — the filter must never touch text. Blurring
 * content and cutting its alpha would rasterize glyphs into halos.
 * So the layer system is:
 *
 *   [gooey shapes]   black rounded rects only — chrome + bubbles,
 *                    rendered through the filter, producing the
 *                    merged liquid mass *behind* everything.
 *   [chrome+bubbles] the real interactive layer: transparent
 *                    background while gooey is on, so only its
 *                    content, edge light and shadows paint.
 *
 * The two layers are fed the same geometry (the store's island
 * geometry), so they stay registered through every morph.
 */

import type { CSSProperties } from 'react'
import { GOOEY_BLUR, GOOEY_CUTOFF, GOOEY_FILTER_ID, gooeyFilterUrl } from './visuals'
import type { Rect } from './types'

/** Re-exported for consumers that style their own layer. */
export { gooeyFilterUrl, GOOEY_FILTER_ID }

/**
 * The filter itself. One `<svg>` def, mounted once per island.
 * `feColorMatrix` values: alpha' = 19·α − 9 — the hard cutoff at
 * α≈0.47 that regrows hard edges from the blur, and the necks
 * between shapes near each other.
 */
export function IslandGooeyDefs(): React.ReactElement {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="0"
      height="0"
      style={{ position: 'absolute', width: 0, height: 0, pointerEvents: 'none' }}
    >
      <defs>
        <filter id={GOOEY_FILTER_ID} x="-30%" y="-30%" width="160%" height="160%" colorInterpolationFilters="sRGB">
          <feGaussianBlur in="SourceGraphic" stdDeviation={GOOEY_BLUR} result="blur" />
          <feColorMatrix
            in="blur"
            type="matrix"
            values={`1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 ${GOOEY_CUTOFF}`}
            result="goo"
          />
          <feBlend in="SourceGraphic" in2="goo" mode="normal" />
        </filter>
      </defs>
    </svg>
  )
}

export interface IslandGooeyShapesProps {
  /** The pill chrome rect (island points × scale already applied by caller helpers). */
  pill: Rect
  /** The detached bubble rects. */
  bubbles: readonly Rect[]
  /** Render scale — points × scale = px. */
  scale: number
  /** Chrome color (pure black; kept a prop for themed builds). */
  color?: string
}

/**
 * The filtered shape layer: pure black rounded rects for the chrome
 * and every bubble. This element's parent applies
 * `filter: url(#island-gooey)`; keep it free of text, borders and
 * shadows — they belong to the crisp layer.
 */
export function IslandGooeyShapes({ pill, bubbles, scale, color = '#000000' }: IslandGooeyShapesProps): React.ReactElement {
  return (
    <div aria-hidden="true" data-island-gooey-shapes="" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      <div
        style={{
          position: 'absolute',
          left: pill.x * scale,
          top: 0,
          width: pill.width * scale,
          height: pill.height * scale,
          borderRadius: pill.radius * scale,
          background: color
        }}
      />
      {bubbles.map((bubble, i): React.ReactElement => (
        <div
          key={i}
          style={{
            position: 'absolute',
            left: bubble.x * scale,
            top: 0,
            width: bubble.width * scale,
            height: bubble.height * scale,
            borderRadius: (bubble.height / 2) * scale,
            background: color
          }}
        />
      ))}
    </div>
  )
}

/**
 * Whether the gooey treatment should run: the setting is on AND at
 * least one bubble is present (an alone island is already a perfect
 * pill — filtering it only costs GPU).
 */
export function gooeyActive(settings: { gooey: boolean }, bubbleCount: number): boolean {
  return settings.gooey && bubbleCount > 0
}

/** The CSS `filter` value to apply to the shapes' parent, or undefined. */
export function gooeyStyle(active: boolean): CSSProperties | undefined {
  return active ? { filter: gooeyFilterUrl() } : undefined
}
