import { render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { TokenBreakdown, TokenMeter, formatTokenCount, tokenCost, tokenSegments } from './token-meter'

describe('tokenCost', (): void => {
  test('prices a run per million tokens', (): void => {
    expect(tokenCost(1_000_000, 15)).toBe(15)
    expect(tokenCost(12_400, 15)).toBeCloseTo(0.186, 6)
    expect(tokenCost(500_000, 3)).toBe(1.5)
  })

  test('zero or negative inputs read as zero, never NaN', (): void => {
    expect(tokenCost(0, 15)).toBe(0)
    expect(tokenCost(-100, 15)).toBe(0)
    expect(tokenCost(1_000, 0)).toBe(0)
    expect(tokenCost(Number.NaN, 15)).toBe(0)
    expect(tokenCost(1_000, Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('tokenSegments', (): void => {
  test('chunks the budget into 1k ticks and fills only the reached ones', (): void => {
    const segments = tokenSegments(2_500, 10_000)
    expect(segments).toHaveLength(10)
    expect(segments.filter((segment) => segment.filled)).toHaveLength(3)
    expect(segments[2]?.start).toBe(2000)
    expect(segments[3]?.filled).toBe(false)
  })

  test('ticks past 70% warn and past 90% are danger', (): void => {
    const segments = tokenSegments(0, 10_000)
    expect(segments[6]?.threshold).toBe('ok')
    expect(segments[7]?.threshold).toBe('warning')
    expect(segments[8]?.threshold).toBe('warning')
    expect(segments[9]?.threshold).toBe('danger')
  })

  test('the last tick may be partial; empty budgets render nothing', (): void => {
    expect(tokenSegments(0, 9_500)).toHaveLength(10)
    expect(tokenSegments(0, 0)).toHaveLength(0)
    expect(tokenSegments(5, 0)).toHaveLength(0)
  })

  test('usage is clamped to the budget and the chunk is overridable', (): void => {
    const over = tokenSegments(15_000, 10_000)
    expect(over.every((segment) => segment.filled)).toBe(true)
    expect(tokenSegments(0, 9_000, 3_000)).toHaveLength(3)
    expect(tokenSegments(0, 9_000, 3_000)[2]?.start).toBe(6_000)
  })
})

describe('formatTokenCount', (): void => {
  test('keeps short counts raw and compacts thousands', (): void => {
    expect(formatTokenCount(840)).toBe('840')
    expect(formatTokenCount(1_000)).toBe('1k')
    expect(formatTokenCount(1_500)).toBe('1.5k')
    expect(formatTokenCount(12_400)).toBe('12.4k')
    expect(formatTokenCount(200_000)).toBe('200k')
  })
})

describe('TokenMeter', (): void => {
  test('is a named meter with the raw count and the tabular compact figure', (): void => {
    render(<TokenMeter used={12_400} total={200_000} />)
    const meter = screen.getByRole('meter', { name: 'context' })
    expect(meter).toHaveAttribute('aria-valuenow', '12400')
    expect(meter).toHaveAttribute('aria-valuemax', '200000')
    expect(meter).toHaveAttribute('aria-valuetext', '12.4k of 200k tokens')
    expect(screen.getByTestId('token-meter-value').textContent).toBe('12.4k / 200k')
    expect(screen.getByTestId('token-meter-value').className).toContain('tabular-nums')
  })

  test('a 200k budget coarsens to 50 ticks of 4k, all sunken while idle', (): void => {
    render(<TokenMeter total={200_000} />)
    const ticks = screen.getAllByTestId('token-meter-segment')
    expect(ticks).toHaveLength(50)
    expect(ticks.every((tick) => tick.getAttribute('data-filled') === 'false')).toBe(true)
    expect(screen.getByTestId('token-meter')).toHaveAttribute('data-state', 'ok')
  })

  test('crossing 70% turns the meter warning; 90% danger; the leading ticks recolor', (): void => {
    const { rerender } = render(<TokenMeter used={15_000} total={20_000} />)
    expect(screen.getByTestId('token-meter')).toHaveAttribute('data-state', 'warning')
    rerender(<TokenMeter used={19_000} total={20_000} />)
    expect(screen.getByTestId('token-meter')).toHaveAttribute('data-state', 'danger')
    const filled = screen
      .getAllByTestId('token-meter-segment')
      .filter((tick) => tick.getAttribute('data-filled') === 'true')
    expect(filled.at(-1)?.className).toContain('bg-status-danger')
    expect(filled.at(-3)?.className).toContain('bg-status-warning')
  })

  test('the cost estimate appears only when a price is given', (): void => {
    const { rerender } = render(<TokenMeter used={12_400} total={200_000} />)
    expect(screen.queryByTestId('token-meter-cost')).toBeNull()
    rerender(<TokenMeter used={12_400} total={200_000} pricePerMillion={15} />)
    expect(screen.getByTestId('token-meter-cost').textContent).toContain('$0.186')
  })

  test('over-budget usage clamps to the ceiling instead of escaping the bar', (): void => {
    render(<TokenMeter used={250_000} total={200_000} />)
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '200000')
    expect(screen.getByTestId('token-meter-value').textContent).toBe('200k / 200k')
    expect(screen.getAllByTestId('token-meter-segment').every((tick) => tick.getAttribute('data-filled') === 'true')).toBe(true)
  })
})

describe('TokenBreakdown', (): void => {
  test('renders one mono row per provided role with count and share', (): void => {
    render(<TokenBreakdown system={1_000} prompt={2_000} completion={500} />)
    const rows = screen.getAllByTestId('token-breakdown-row')
    expect(rows.map((row) => row.getAttribute('data-role'))).toEqual(['system', 'prompt', 'completion'])
    expect(rows[0]?.textContent).toContain('1,000')
    expect(rows[0]?.textContent).toContain('29%')
    expect(screen.getByTestId('token-breakdown-total').textContent).toContain('3.5k')
  })

  test('omitted roles leave no row; zero totals keep 0% shares', (): void => {
    render(<TokenBreakdown tools={0} />)
    const rows = screen.getAllByTestId('token-breakdown-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.textContent).toContain('0%')
    expect(screen.getByTestId('token-breakdown-total').textContent).toContain('0')
  })
})
