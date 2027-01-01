/**
 * Dynamic Island parts tests — the chrome vocabulary.
 *
 * Each part is pinned to its Apple tier: label sizes, ring + bar
 * math, waveform clipping, control roles, and the duration formats
 * every activity leans on.
 */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import {
  IslandAvatar,
  IslandBar,
  IslandCompactRow,
  IslandControl,
  IslandDot,
  IslandExpandedCard,
  IslandIcon,
  IslandKeyValue,
  IslandLabel,
  IslandRing,
  IslandRoute,
  IslandSeparator,
  IslandStages,
  IslandWaveform,
  formatIslandClock,
  formatIslandDuration
} from './parts'
import { ISLAND_COLORS } from './morph'
import { MusicIcon, PauseIcon } from '../icons'

describe('formats', (): void => {
  test('formatIslandClock renders m:ss with padded seconds', (): void => {
    expect(formatIslandClock(0)).toBe('0:00')
    expect(formatIslandClock(9.4)).toBe('0:09')
    expect(formatIslandClock(75)).toBe('1:15')
    expect(formatIslandClock(-5)).toBe('0:00')
  })

  test('formatIslandDuration promotes to h:mm:ss past an hour', (): void => {
    expect(formatIslandDuration(59)).toBe('0:59')
    expect(formatIslandDuration(3600)).toBe('1:00:00')
    expect(formatIslandDuration(3675)).toBe('1:01:15')
  })
})

describe('IslandIcon', (): void => {
  test('renders the glyph at the requested tier', (): void => {
    const { container } = render(
      <IslandIcon size="expanded">
        <MusicIcon />
      </IslandIcon>
    )
    const span = container.firstElementChild as HTMLElement
    expect(span.style.width).toBe('20px')
    expect(span.style.color).toBe(ISLAND_COLORS.ink)
  })

  test('minimal and compact tiers use their own sizes', (): void => {
    const { container: minimal } = render(
      <IslandIcon size="minimal">
        <MusicIcon />
      </IslandIcon>
    )
    const { container: compact } = render(
      <IslandIcon size="compact">
        <MusicIcon />
      </IslandIcon>
    )
    expect((minimal.firstElementChild as HTMLElement).style.width).toBe('13px')
    expect((compact.firstElementChild as HTMLElement).style.width).toBe('15px')
  })

  test('an aria-label promotes the span to an image role', (): void => {
    render(
      <IslandIcon aria-label="Now playing">
        <MusicIcon />
      </IslandIcon>
    )
    expect(screen.getByRole('img', { name: 'Now playing' })).toBeInTheDocument()
  })
})

describe('IslandLabel', (): void => {
  test('the compact tier renders 13px semibold text', (): void => {
    render(<IslandLabel tier="compact">Nightcrawl</IslandLabel>)
    const label = screen.getByText('Nightcrawl')
    expect(label.style.fontSize).toBe('13px')
    expect(label.style.fontWeight).toBe('600')
  })

  test('the numeric tier is the big one', (): void => {
    render(<IslandLabel tier="numeric">12:15</IslandLabel>)
    expect(screen.getByText('12:15').style.fontSize).toBe('22px')
  })

  test('micro tier is uppercase caps', (): void => {
    render(<IslandLabel tier="micro">eta</IslandLabel>)
    expect(screen.getByText('eta').style.textTransform).toBe('uppercase')
  })

  test('truncate keeps nowrap; truncate off allows wrap', (): void => {
    const { rerender } = render(<IslandLabel truncate>alpha</IslandLabel>)
    expect(screen.getByText('alpha').style.whiteSpace).toBe('nowrap')
    rerender(<IslandLabel truncate={false}>alpha</IslandLabel>)
    expect(screen.getByText('alpha').style.whiteSpace).toBe('')
  })
})

describe('IslandRing', (): void => {
  test('quarter progress draws a quarter arc', (): void => {
    const { container } = render(<IslandRing progress={0.25} size={34} thickness={3} aria-label="Timer" />)
    const circles = container.querySelectorAll('circle')
    const arc = circles[circles.length - 1]
    const r = (34 - 3) / 2
    const circumference = 2 * Math.PI * r
    expect(parseFloat(arc.getAttribute('stroke-dashoffset') ?? '0')).toBeCloseTo(circumference * 0.75, 1)
    expect(screen.getByRole('img', { name: 'Timer' })).toBeInTheDocument()
  })

  test('the ring clamps out-of-range progress', (): void => {
    const { container, rerender } = render(<IslandRing progress={2} size={30} thickness={3} />)
    const readOffset = (el: HTMLElement): number =>
      parseFloat(el.querySelectorAll('circle')[1].getAttribute('stroke-dashoffset') ?? '0')
    const r = (30 - 3) / 2
    const full = 2 * Math.PI * r
    expect(readOffset(container)).toBeCloseTo(0, 1)
    rerender(<IslandRing progress={-1} size={30} thickness={3} />)
    expect(readOffset(container)).toBeCloseTo(full, 1)
  })

  test('children render inside the ring', (): void => {
    render(
      <IslandRing progress={0.5} size={40}>
        4m
      </IslandRing>
    )
    expect(screen.getByText('4m')).toBeInTheDocument()
  })
})

describe('IslandBar', (): void => {
  test('renders a progressbar with the clamped fill', (): void => {
    render(<IslandBar progress={0.5} aria-label="Upload" />)
    const bar = screen.getByRole('progressbar', { name: 'Upload' })
    expect(bar).toHaveAttribute('aria-valuenow', '50')
    expect(bar.firstElementChild).toHaveStyle({ width: '50%' })
  })

  test('out-of-range progress saturates instead of overflowing', (): void => {
    render(<IslandBar progress={5} aria-label="Big" />)
    expect(screen.getByRole('progressbar').firstElementChild).toHaveStyle({ width: '100%' })
  })
})

describe('IslandWaveform', (): void => {
  test('renders every level as a bar with deterministic heights', (): void => {
    const { container } = render(<IslandWaveform levels={[0.2, 0.5, 1]} width={40} />)
    const bars = container.firstElementChild?.children ?? []
    expect(bars).toHaveLength(3)
    expect((bars[0] as HTMLElement).style.height).toBe('3.2px')
    expect((bars[2] as HTMLElement).style.height).toBe('16px')
  })

  test('clips to the max bars the width can hold', (): void => {
    const { container } = render(<IslandWaveform levels={[1, 1, 1, 1, 1, 1, 1, 1]} width={10} barThickness={2} gap={2} />)
    // unit = 4 → max 2 bars
    expect(container.firstElementChild?.children).toHaveLength(2)
  })

  test('playing waves carry the flag; paused ones drop it', (): void => {
    const { container: playing } = render(<IslandWaveform levels={[0.5]} playing />)
    expect(playing.firstElementChild).toHaveAttribute('data-playing')
    const { container: paused } = render(<IslandWaveform levels={[0.5]} playing={false} />)
    expect(paused.firstElementChild).not.toHaveAttribute('data-playing')
  })
})

describe('IslandCompactRow', (): void => {
  test('renders leading, separator and trailing', (): void => {
    render(
      <IslandCompactRow
        leading={<span data-testid="lead">A</span>}
        trailing={<span data-testid="trail">B</span>}
      />
    )
    expect(screen.getByTestId('lead')).toBeInTheDocument()
    expect(screen.getByTestId('trail')).toBeInTheDocument()
    expect(document.querySelector('[aria-hidden]')).not.toBeNull()
  })
})

describe('IslandControl', (): void => {
  test('fires on press and exposes its accessible name', async (): Promise<void> => {
    const user = userEvent.setup()
    const onPress = vi.fn()
    render(
      <IslandControl aria-label="Pause" onPress={onPress}>
        <PauseIcon />
      </IslandControl>
    )
    await user.click(screen.getByRole('button', { name: 'Pause' }))
    expect(onPress).toHaveBeenCalledTimes(1)
  })

  test('disabled controls swallow presses', async (): Promise<void> => {
    const user = userEvent.setup()
    const onPress = vi.fn()
    render(
      <IslandControl aria-label="Mute" onPress={onPress} disabled>
        <PauseIcon />
      </IslandControl>
    )
    await user.click(screen.getByRole('button', { name: 'Mute' }))
    expect(onPress).not.toHaveBeenCalled()
  })

  test('variants paint green and red', (): void => {
    const { container } = render(
      <>
        <IslandControl aria-label="green" variant="green" onPress={(): void => undefined}>
          <PauseIcon />
        </IslandControl>
        <IslandControl aria-label="red" variant="red" onPress={(): void => undefined}>
          <PauseIcon />
        </IslandControl>
      </>
    )
    const green = screen.getByRole('button', { name: 'green' })
    const red = screen.getByRole('button', { name: 'red' })
    expect(green.style.background).toBe(ISLAND_COLORS.green)
    expect(red.style.background).toBe(ISLAND_COLORS.red)
    expect(container).toBeInTheDocument()
  })
})

describe('IslandExpandedCard', (): void => {
  test('renders header, body and controls slots', (): void => {
    render(
      <IslandExpandedCard
        header={<span data-testid="h">H</span>}
        controls={<span data-testid="c">C</span>}
      >
        <span data-testid="b">Body</span>
      </IslandExpandedCard>
    )
    expect(screen.getByTestId('h')).toBeInTheDocument()
    expect(screen.getByTestId('b')).toBeInTheDocument()
    expect(screen.getByTestId('c')).toBeInTheDocument()
  })

  test('header and controls are optional', (): void => {
    render(
      <IslandExpandedCard>
        <span>Body only</span>
      </IslandExpandedCard>
    )
    expect(screen.getByText('Body only')).toBeInTheDocument()
  })
})

describe('IslandAvatar', (): void => {
  test('renders upcased initials on the accent circle', (): void => {
    render(<IslandAvatar initials="mc" />)
    expect(screen.getByText('MC')).toBeInTheDocument()
  })

  test('caps at two initials', (): void => {
    render(<IslandAvatar initials="abcdef" />)
    expect(screen.getByText('AB')).toBeInTheDocument()
  })
})

describe('IslandDot / IslandSeparator', (): void => {
  test('the dot pulses with a glow when asked', (): void => {
    const { container } = render(<IslandDot pulse />)
    const dot = container.firstElementChild as HTMLElement
    expect(dot).toHaveAttribute('data-pulse')
    expect(dot.style.boxShadow).not.toBe('')
  })

  test('the separator is a one-point hairline', (): void => {
    const { container } = render(<IslandSeparator height={16} />)
    const sep = container.firstElementChild as HTMLElement
    expect(sep.style.width).toBe('1px')
    expect(sep.style.height).toBe('16px')
  })
})

describe('IslandKeyValue', (): void => {
  test('stacks label above value', (): void => {
    render(<IslandKeyValue label="alt" value="35,000 ft" />)
    expect(screen.getByText('alt')).toBeInTheDocument()
    expect(screen.getByText('35,000 ft')).toBeInTheDocument()
  })

  test('inline mode aligns on one baseline', (): void => {
    render(<IslandKeyValue label="gate" value="B22" stacked={false} />)
    expect(screen.getByText('gate')).toBeInTheDocument()
  })
})

describe('IslandRoute', (): void => {
  test('places the plane marker at the progress fraction', (): void => {
    render(<IslandRoute progress={0.5} totalLabel="6:45 AM" remainingLabel="3:12 PM" />)
    const marker = screen.getByText('6:45 AM · 3:12 PM').parentElement
    expect(marker).not.toBeNull()
  })

  test('shows the total and remaining labels when given', (): void => {
    render(<IslandRoute progress={0.25} totalLabel="SFO" remainingLabel="JFK" />)
    expect(screen.getByText('SFO · JFK')).toBeInTheDocument()
  })
})

describe('IslandStages', (): void => {
  test('fills stages up to and including current', (): void => {
    const { container } = render(<IslandStages stages={['order', 'prep', 'transit']} current={1} />)
    const items = container.querySelectorAll('[role="listitem"]')
    expect(items).toHaveLength(3)
    expect(items[1]).toHaveAttribute('aria-current', 'step'
    )
  })

  test('renders as a list', (): void => {
    const { container } = render(<IslandStages stages={['a', 'b']} current={0} />)
    expect(container.firstElementChild).toHaveAttribute('role', 'list')
  })
})
