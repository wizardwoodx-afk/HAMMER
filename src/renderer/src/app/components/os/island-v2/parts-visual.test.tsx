/**
 * Dynamic Island visual parts tests — the second-generation
 * vocabulary: sparklines, badges, chips, the LIVE tag, arc gauges,
 * the equalizer, shimmer, stat grids, meters, indeterminate bars,
 * status capsules, Liquid Glass panels, the privacy dot and the
 * focus glyphs.
 */

import { render } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import {
  IslandArcGauge,
  IslandBadge,
  IslandChip,
  IslandEqualizer,
  IslandGlassPanel,
  IslandIndeterminateBar,
  IslandLiveTag,
  IslandMeterRow,
  IslandMoonGlyph,
  IslandPrivacyDot,
  IslandShimmer,
  IslandSparkline,
  IslandStatGrid,
  IslandStatusCapsule,
  IslandSunburst,
  IslandSunCloudGlyph
} from './parts-visual'
import {
  IslandAmbientGlow,
  IslandEdgeLight,
  IslandIntelligenceRing,
  IslandSiriGlow
} from './glow'
import { smoothPath } from './visuals'

describe('IslandSparkline', (): void => {
  test('renders the smooth path, the area fill and the cursor', (): void => {
    const { container } = render(
      <IslandSparkline points={[1, 4, 2, 6]} width={40} height={16} cursor={0.5} aria-label="trend" />
    )
    const svg = container.querySelector('svg[data-island-sparkline]')
    expect(svg).not.toBeNull()
    expect(svg?.getAttribute('role')).toBe('img')
    expect(svg?.getAttribute('aria-label')).toBe('trend')
    const paths = svg?.querySelectorAll('path')
    expect(paths).toHaveLength(2)
    expect(paths?.[0]?.getAttribute('d')).toContain('Z')
    expect(paths?.[1]?.getAttribute('d')).toBe(smoothPath([1, 4, 2, 6], 40, 16))
    expect(svg?.querySelectorAll('circle')).toHaveLength(1)
  })

  test('area fill is optional', (): void => {
    const { container } = render(<IslandSparkline points={[1, 4]} width={20} height={10} area={false} />)
    expect(container.querySelectorAll('path')).toHaveLength(1)
  })
})

describe('IslandBadge', (): void => {
  test('solid badges invert to black text on the accent', (): void => {
    const { container } = render(<IslandBadge>+2</IslandBadge>)
    const badge = container.querySelector('[data-island-badge]') as HTMLElement
    expect(badge.getAttribute('data-variant')).toBe('solid')
    expect(badge.style.background).not.toBe('')
    expect(badge.style.color).toBe('#000')
    expect(badge.textContent).toBe('+2')
  })

  test('ghost badges outline in hairline', (): void => {
    const { container } = render(<IslandBadge variant="ghost">3</IslandBadge>)
    const badge = container.querySelector('[data-island-badge]') as HTMLElement
    expect(badge.getAttribute('data-variant')).toBe('ghost')
    expect(badge.style.border).toContain('0.5px')
  })
})

describe('IslandChip', (): void => {
  test('tones map to tinted backgrounds', (): void => {
    for (const tone of ['plain', 'green', 'red', 'orange', 'blue'] as const) {
      const { container } = render(<IslandChip tone={tone}>x</IslandChip>)
      const chip = container.querySelector('[data-island-chip]') as HTMLElement
      expect(chip.getAttribute('data-tone')).toBe(tone)
      expect(chip.style.background).not.toBe('')
    }
  })

  test('leading icons shrink to 11px', (): void => {
    const { container } = render(<IslandChip icon={<span>g</span>}>tag</IslandChip>)
    const icon = container.querySelector('[data-island-chip] > span') as HTMLElement
    expect(icon.style.width).toBe('11px')
  })
})

describe('IslandLiveTag', (): void => {
  test('breathes a red dot beside the label', (): void => {
    const { container } = render(<IslandLiveTag />)
    const tag = container.querySelector('[data-island-live-tag]') as HTMLElement
    expect(tag.textContent).toBe('LIVE')
    expect(container.querySelector('[data-island-live-dot]')).not.toBeNull()
  })

  test('the label is customizable', (): void => {
    const { container } = render(<IslandLiveTag label="Q4 2:41" />)
    expect(container.querySelector('[data-island-live-tag]')?.textContent).toBe('Q4 2:41')
  })
})

describe('IslandArcGauge', (): void => {
  test('draws the 180° track and the value arc', (): void => {
    const { container } = render(
      <IslandArcGauge value={0.5} aria-label="speed">
        <span>42</span>
      </IslandArcGauge>
    )
    const gauge = container.querySelector('[data-island-arc-gauge]') as HTMLElement
    expect(gauge.getAttribute('role')).toBe('img')
    const paths = gauge.querySelectorAll('path')
    expect(paths).toHaveLength(2)
    expect(gauge.textContent).toContain('42')
  })

  test('the dash offset halves at 50%', (): void => {
    const { container } = render(<IslandArcGauge value={0.5} />)
    const value = container.querySelectorAll('path')[1]
    const offset = Number(value.getAttribute('stroke-dashoffset'))
    const array = Number(value.getAttribute('stroke-dasharray'))
    expect(offset).toBeCloseTo(array / 2, 1)
  })
})

describe('IslandEqualizer', (): void => {
  test('renders exactly the requested bars, deterministically', (): void => {
    const a = render(<IslandEqualizer frame={4} bars={5} />).container
    const b = render(<IslandEqualizer frame={4} bars={5} />).container
    expect(a.querySelectorAll('[data-island-equalizer] > span')).toHaveLength(5)
    expect(a.innerHTML).toBe(b.innerHTML)
  })

  test('paused equalizers dim and freeze', (): void => {
    const { container } = render(<IslandEqualizer frame={9} playing={false} />)
    const eq = container.querySelector('[data-island-equalizer]') as HTMLElement
    expect(eq.getAttribute('data-playing')).toBeNull()
  })
})

describe('IslandShimmer', (): void => {
  test('the sweep gradient is positioned by phase', (): void => {
    const { container } = render(<IslandShimmer phase={0.5}>text</IslandShimmer>)
    const shimmer = container.querySelector('[data-island-shimmer]') as HTMLElement
    const band = shimmer.children[0] as HTMLElement
    expect(band.style.background).toContain('linear-gradient')
    expect(band.getAttribute('aria-hidden')).toBe('true')
    expect(shimmer.textContent).toBe('text')
  })
})

describe('IslandStatGrid', (): void => {
  test('grids label/value cells', (): void => {
    const { container } = render(
      <IslandStatGrid
        cells={[
          { label: 'Gate', value: 'B12' },
          { label: 'Boarding', value: '10:35' }
        ]}
      />
    )
    const grid = container.querySelector('[data-island-stat-grid]') as HTMLElement
    expect(grid.style.gridTemplateColumns).toContain('repeat(2')
    expect(grid.textContent).toContain('B12')
    expect(grid.textContent).toContain('10:35')
  })
})

describe('IslandMeterRow', (): void => {
  test('exposes the progressbar semantics with the rounded value', (): void => {
    const { container } = render(
      <IslandMeterRow label="humidity" value={0.44} valueLabel="44%" />
    )
    const meter = container.querySelector('[data-island-meter]') as HTMLElement
    const bar = meter.querySelector('[role="progressbar"]') as HTMLElement
    expect(bar.getAttribute('aria-valuenow')).toBe('44')
    expect(meter.textContent).toContain('humidity')
    expect(meter.textContent).toContain('44%')
  })
})

describe('IslandIndeterminateBar', (): void => {
  test('keeps a 30% rider on the track', (): void => {
    const { container } = render(<IslandIndeterminateBar aria-label="syncing" />)
    const bar = container.querySelector('[data-island-indeterminate]') as HTMLElement
    expect(bar.getAttribute('aria-label')).toBe('syncing')
    const rider = bar.children[0] as HTMLElement
    expect(rider.style.width).toBe('30%')
  })
})

describe('IslandStatusCapsule', (): void => {
  test('packs icon, label and meta into the banner chip', (): void => {
    const { container } = render(
      <IslandStatusCapsule label="Maps" meta="2 min" icon={<span>i</span>} />
    )
    const capsule = container.querySelector('[data-island-capsule]') as HTMLElement
    expect(capsule.textContent).toContain('Maps')
    expect(capsule.textContent).toContain('2 min')
  })
})

describe('IslandGlassPanel', (): void => {
  test('the material drives blur, saturation and the specular stack', (): void => {
    const { container } = render(<IslandGlassPanel material="panel">body</IslandGlassPanel>)
    const glass = container.querySelector('[data-island-glass]') as HTMLElement
    expect(glass.getAttribute('data-material')).toBe('panel')
    expect(glass.style.backdropFilter).toContain('blur(30px)')
    expect(glass.style.backdropFilter).toContain('saturate(1.5)')
    expect(glass.style.boxShadow).toContain('inset')
  })

  test('card material is the darkest glass', (): void => {
    const { container } = render(<IslandGlassPanel material="card">x</IslandGlassPanel>)
    const glass = container.querySelector('[data-island-glass]') as HTMLElement
    expect(glass.style.backdropFilter).toContain('blur(22px)')
  })
})

describe('IslandPrivacyDot', (): void => {
  test('camera is orange, microphone is green — and labeled', (): void => {
    const cam = render(<IslandPrivacyDot sensor="camera" pulse={false} />)
    expect(cam.container.querySelector('[data-island-privacy-dot]')?.getAttribute('data-sensor')).toBe('camera')
    expect(cam.container.querySelector('[data-island-privacy-dot]')?.getAttribute('aria-label')).toBe('Camera in use')
    const mic = render(<IslandPrivacyDot sensor="microphone" pulse={false} />)
    expect(mic.container.querySelector('[data-island-privacy-dot]')?.getAttribute('aria-label')).toBe('Microphone in use')
  })
})

describe('the focus + weather glyphs', (): void => {
  test('the sunburst has a core and eight rays', (): void => {
    const { container } = render(<IslandSunburst />)
    const svg = container.querySelector('svg[data-island-glyph="sunburst"]') as SVGSVGElement
    expect(svg.querySelectorAll('circle')).toHaveLength(1)
    expect(svg.querySelectorAll('rect')).toHaveLength(8)
  })

  test('the moon and the sun-cloud draw as paths', (): void => {
    const moon = render(<IslandMoonGlyph />).container
    expect(moon.querySelector('svg[data-island-glyph="moon"] path')).not.toBeNull()
    const sunCloud = render(<IslandSunCloudGlyph />).container
    expect(sunCloud.querySelector('svg[data-island-glyph="sun-cloud"] path')).not.toBeNull()
  })
})

describe('the light system', (): void => {
  test('the Siri glow mounts four strata only while active', (): void => {
    const off = render(<IslandSiriGlow active={false} width={100} height={40} radius={20} />)
    expect(off.container.querySelector('[data-island-siri-glow]')).toBeNull()
    const on = render(<IslandSiriGlow active width={100} height={40} radius={20} still />)
    expect(on.container.querySelectorAll('[data-island-glow-stratum]')).toHaveLength(4)
  })

  test('the ambient glow is a soft bloom that never intercepts pointers', (): void => {
    const { container } = render(<IslandAmbientGlow color="rgba(0,255,0,0.2)" width={100} height={40} />)
    const glow = container.querySelector('[data-island-ambient-glow]') as HTMLElement
    expect(glow.style.pointerEvents).toBe('none')
    expect(glow.style.filter).toContain('blur')
  })

  test('the edge light is an aria-hidden rim', (): void => {
    const { container } = render(<IslandEdgeLight strength={0.8} />)
    const rim = container.querySelector('[data-island-edge-light]') as HTMLElement
    expect(rim.getAttribute('aria-hidden')).toBe('true')
    expect(rim.style.boxShadow).toContain('inset')
    expect(rim.style.opacity).toBe('0.8')
  })

  test('the intelligence ring sweeps 240° with a comet head', (): void => {
    const { container } = render(<IslandIntelligenceRing frame={0} />)
    const svg = container.querySelector('svg[data-island-intelligence-ring]') as SVGSVGElement
    const circles = svg.querySelectorAll('circle')
    expect(circles).toHaveLength(2)
    const head = circles[1]
    const dash = head.getAttribute('stroke-dasharray')?.split(' ') ?? []
    const array = Number(dash[0])
    const c = 2 * Math.PI * 8
    expect(array).toBeCloseTo(c * 0.66, 1)
  })
})
