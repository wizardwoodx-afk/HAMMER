/**
 * Dynamic Island gooey layer tests — the liquid merge.
 *
 * The SVG filter anatomy (blur + hard alpha cutoff), the shape
 * layer's registration with the geometry, and the gating rule: gooey
 * runs only when the setting is on AND bubbles exist.
 */

import { render } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { IslandGooeyDefs, IslandGooeyShapes, gooeyActive, gooeyFilterUrl, gooeyStyle } from './gooey'
import { GOOEY_FILTER_ID } from './visuals'
import type { Rect } from './types'

const PILL: Rect = { x: 120, y: 0, width: 201, height: 37, radius: 18.5 }
const BUBBLE: Rect = { x: 70, y: 0, width: 37, height: 37, radius: 18.5 }

describe('the filter', (): void => {
  test('the defs mount the blur + cutoff filter exactly once', (): void => {
    const { container } = render(<IslandGooeyDefs />)
    const filter = container.querySelector(`filter#${GOOEY_FILTER_ID}`)
    expect(filter).not.toBeNull()
    const blur = filter?.querySelector('feGaussianBlur')
    expect(blur?.getAttribute('stdDeviation')).toBe('7')
    const matrix = filter?.querySelector('feColorMatrix')
    expect(matrix?.getAttribute('values')).toContain('19 -9')
  })

  test('the defs svg is invisible and inert', (): void => {
    const { container } = render(<IslandGooeyDefs />)
    const svg = container.querySelector('svg') as SVGSVGElement
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.style.pointerEvents).toBe('none')
  })
})

describe('the shape layer', (): void => {
  test('renders one black rect per shape at the scaled geometry', (): void => {
    const { container } = render(
      <IslandGooeyShapes pill={PILL} bubbles={[BUBBLE, BUBBLE]} scale={2} />
    )
    const layer = container.querySelector('[data-island-gooey-shapes]') as HTMLElement
    expect(layer.getAttribute('aria-hidden')).toBe('true')
    const rects = layer.querySelectorAll(':scope > div')
    expect(rects).toHaveLength(3)
    const pillRect = rects[0] as HTMLElement
    expect(pillRect.style.left).toBe('240px')
    expect(pillRect.style.width).toBe('402px')
    expect(pillRect.style.borderRadius).toBe('37px')
    expect(pillRect.style.background).toBe('#000000')
    expect(pillRect.textContent).toBe('')
  })

  test('bubble rects round at half their height', (): void => {
    const { container } = render(<IslandGooeyShapes pill={PILL} bubbles={[BUBBLE]} scale={2} />)
    const bubbleRect = container.querySelectorAll('[data-island-gooey-shapes] > div')[1] as HTMLElement
    expect(bubbleRect.style.borderRadius).toBe('37px')
  })
})

describe('the gating rule', (): void => {
  test('gooey needs both the setting and a bubble', (): void => {
    expect(gooeyActive({ gooey: true }, 1)).toBe(true)
    expect(gooeyActive({ gooey: true }, 0)).toBe(false)
    expect(gooeyActive({ gooey: false }, 2)).toBe(false)
  })

  test('the style applies the filter url only when active', (): void => {
    expect(gooeyStyle(true)?.filter).toBe(gooeyFilterUrl())
    expect(gooeyStyle(false)).toBeUndefined()
  })
})
