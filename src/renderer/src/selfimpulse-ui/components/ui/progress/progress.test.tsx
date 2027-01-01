import { render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { Progress, ProgressRing } from './progress'

describe('Progress', (): void => {
  test('exposes the progressbar ARIA contract', (): void => {
    render(<Progress value={40} max={200} />)
    const bar = screen.getByRole('progressbar')
    expect(bar).toHaveAttribute('aria-valuemin', '0')
    expect(bar).toHaveAttribute('aria-valuemax', '200')
    expect(bar).toHaveAttribute('aria-valuenow', '40')
  })

  test('rail width tracks the percentage of max', (): void => {
    render(<Progress value={25} max={200} />)
    expect(screen.getByTestId('progress-rail')).toHaveStyle({ width: '12.5%' })
  })

  test('values above max clamp to a full rail', (): void => {
    render(<Progress value={150} />)
    expect(screen.getByTestId('progress')).toHaveAttribute('aria-valuenow', '100')
    expect(screen.getByTestId('progress-rail')).toHaveStyle({ width: '100%' })
  })

  test('negative values clamp to an empty rail', (): void => {
    render(<Progress value={-20} />)
    expect(screen.getByTestId('progress')).toHaveAttribute('aria-valuenow', '0')
    expect(screen.getByTestId('progress-rail')).toHaveStyle({ width: '0%' })
  })

  test('indeterminate carries no aria-valuenow', (): void => {
    render(<Progress indeterminate />)
    const bar = screen.getByRole('progressbar')
    expect(bar.hasAttribute('aria-valuenow')).toBe(false)
    expect(bar).toHaveAttribute('data-state', 'indeterminate')
    expect(screen.getByTestId('progress-rail').className).toContain('w-[30%]')
  })

  test('status variants tint the rail', (): void => {
    const danger = render(<Progress value={10} status="danger" />)
    expect(screen.getByTestId('progress-rail').className).toContain('bg-status-danger')
    danger.unmount()
    const success = render(<Progress value={10} status="success" />)
    expect(screen.getByTestId('progress-rail').className).toContain('bg-status-success')
    success.unmount()
    render(<Progress value={10} />)
    expect(screen.getByTestId('progress-rail').className).toContain('bg-accent')
  })
})

describe('ProgressRing', (): void => {
  test('computes the arc from stroke math', (): void => {
    render(<ProgressRing value={50} size={32} thickness={4} />)
    const rail = screen.getByTestId('progress-ring-rail')
    const radius = (32 - 4) / 2
    const circumference = 2 * Math.PI * radius
    expect(Number(rail.getAttribute('r'))).toBe(radius)
    expect(Number(rail.getAttribute('stroke-dasharray'))).toBeCloseTo(circumference, 4)
    expect(Number(rail.getAttribute('stroke-dashoffset'))).toBeCloseTo(circumference / 2, 2)
  })

  test('a full value collapses the dash offset to zero', (): void => {
    render(<ProgressRing value={100} />)
    expect(Number(screen.getByTestId('progress-ring-rail').getAttribute('stroke-dashoffset'))).toBeCloseTo(0, 4)
  })

  test('ring values clamp to [0, max]', (): void => {
    render(<ProgressRing value={250} />)
    const ring = screen.getByTestId('progress-ring')
    expect(ring).toHaveAttribute('aria-valuenow', '100')
    expect(ring).toHaveAttribute('aria-valuemax', '100')
  })

  test('renders the center label slot', (): void => {
    render(<ProgressRing value={62}>62%</ProgressRing>)
    expect(screen.getByTestId('progress-ring-label').textContent).toBe('62%')
  })

  test('status variants tint the arc stroke', (): void => {
    const warning = render(<ProgressRing value={10} status="warning" />)
    expect(screen.getByTestId('progress-ring-rail').className).toContain('stroke-status-warning')
    warning.unmount()
    render(<ProgressRing value={10} status="danger" />)
    expect(screen.getByTestId('progress-ring-rail').className).toContain('stroke-status-danger')
  })
})
