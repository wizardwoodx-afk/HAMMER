import { render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { Badge, formatBadgeCount } from './badge'

describe('formatBadgeCount', (): void => {
  test('passes values under the cap through', (): void => {
    expect(formatBadgeCount(7, 99)).toBe('7')
  })

  test('caps at 99 with the + suffix', (): void => {
    expect(formatBadgeCount(147, 99)).toBe('99+')
  })

  test('caps at 100 with the + suffix', (): void => {
    expect(formatBadgeCount(240, 100)).toBe('100+')
  })

  test('folds thousands to k notation', (): void => {
    expect(formatBadgeCount(9420, 999)).toBe('9k+')
  })
})

describe('Badge', (): void => {
  test('renders text children with the neutral variant', (): void => {
    render(<Badge>draft</Badge>)
    const badge = screen.getByTestId('badge')
    expect(badge).toHaveAttribute('data-variant', 'neutral')
    expect(badge.textContent).toBe('draft')
  })

  test('numeric children respect the max cap', (): void => {
    render(<Badge max={99}>{147}</Badge>)
    expect(screen.getByTestId('badge').textContent).toBe('99+')
  })

  test('withDot adds the leading dot', (): void => {
    render(<Badge variant="success" withDot>passing</Badge>)
    expect(screen.getByTestId('badge-dot')).toBeDefined()
    expect(screen.getByTestId('badge')).toHaveAttribute('data-variant', 'success')
  })

  test('numeric children without max render raw', (): void => {
    render(<Badge>{42}</Badge>)
    expect(screen.getByTestId('badge').textContent).toBe('42')
  })
})
