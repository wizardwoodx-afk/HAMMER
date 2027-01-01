import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { HoverCard, HoverCardContent, HoverCardTrigger } from './hover-card'

function mountCard(props: Partial<Parameters<typeof HoverCard>[0]> = {}): ReturnType<typeof render> {
  return render(
    <HoverCard {...props}>
      <HoverCardTrigger>
        <button type="button">@ada</button>
      </HoverCardTrigger>
      <HoverCardContent name="Ada Lovelace" meta="Run architect">
        Analytical engine maintainer.
      </HoverCardContent>
    </HoverCard>
  )
}

describe('HoverCard', (): void => {
  beforeEach((): void => {
    vi.useFakeTimers()
  })

  afterEach((): void => {
    vi.useRealTimers()
  })

  test('hover intent opens the card after the rest delay', (): void => {
    mountCard()
    const trigger = screen.getByTestId('hover-card-trigger')
    fireEvent.pointerEnter(trigger)
    act((): void => {
      vi.advanceTimersByTime(99)
    })
    expect(screen.queryByTestId('hover-card-content')).toBeNull()
    act((): void => {
      vi.advanceTimersByTime(2)
    })
    expect(screen.getByTestId('hover-card-content')).toBeDefined()
    expect(trigger).toHaveAttribute('data-state', 'open')
  })

  test('carries the dialog aria contract', (): void => {
    mountCard()
    const trigger = screen.getByTestId('hover-card-trigger')
    fireEvent.pointerEnter(trigger)
    act((): void => {
      vi.advanceTimersByTime(120)
    })
    const content = screen.getByTestId('hover-card-content')
    expect(content).toHaveAttribute('role', 'dialog')
    expect(content.getAttribute('aria-labelledby')).toBe(screen.getByTestId('hover-card-name').id)
    expect(screen.getByTestId('hover-card-name').textContent).toBe('Ada Lovelace')
    expect(trigger).toHaveAttribute('data-state', 'open')
  })

  test('pointer leave closes the card after the grace delay', (): void => {
    mountCard()
    const trigger = screen.getByTestId('hover-card-trigger')
    fireEvent.pointerEnter(trigger)
    act((): void => {
      vi.advanceTimersByTime(120)
    })
    fireEvent.pointerLeave(trigger)
    act((): void => {
      vi.advanceTimersByTime(149)
    })
    expect(trigger).toHaveAttribute('data-state', 'open')
    act((): void => {
      vi.advanceTimersByTime(2)
    })
    expect(trigger).toHaveAttribute('data-state', 'closed')
  })

  test('focus opens the card without a delay', (): void => {
    mountCard()
    const trigger = screen.getByTestId('hover-card-trigger')
    fireEvent.focus(trigger)
    expect(screen.getByTestId('hover-card-content')).toBeDefined()
    fireEvent.blur(trigger)
    expect(trigger).toHaveAttribute('data-state', 'closed')
  })

  test('a touch tap never opens the card — hover or focus', (): void => {
    mountCard()
    const trigger = screen.getByTestId('hover-card-trigger')
    act((): void => {
      trigger.dispatchEvent(
        new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true })
      )
    })
    fireEvent.pointerEnter(trigger)
    act((): void => {
      vi.advanceTimersByTime(200)
    })
    expect(screen.queryByTestId('hover-card-content')).toBeNull()
    fireEvent.focus(trigger)
    expect(screen.queryByTestId('hover-card-content')).toBeNull()
    expect(trigger).toHaveAttribute('data-state', 'closed')
  })

  test('escape closes an open card', (): void => {
    mountCard()
    const trigger = screen.getByTestId('hover-card-trigger')
    fireEvent.focus(trigger)
    expect(screen.getByTestId('hover-card-content')).toBeDefined()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(trigger).toHaveAttribute('data-state', 'closed')
  })
})
