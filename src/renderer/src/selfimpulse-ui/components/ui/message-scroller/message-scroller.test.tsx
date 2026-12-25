import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import { createRef, type ReactNode } from 'react'
import { MessageScroller } from './message-scroller'
import type { MessageScrollerHandle } from './message-scroller'

type Box = { value: number }

/** Overrides a scroll metric on the element without real layout. */
function setMetric(
  element: HTMLElement,
  metric: 'scrollTop' | 'scrollHeight' | 'clientHeight',
  box: Box
): void {
  Object.defineProperty(element, metric, { configurable: true, get: (): number => box.value })
}

/** Renders N turns inside the scroller, keepable in sync via rerender. */
function turns(count: number): ReactNode[] {
  return Array.from({ length: count }, (_, index) => <p key={index}>turn {index + 1}</p>)
}

function mountScroller(count: number): {
  rerender: (nextCount: number) => void
  viewport: HTMLElement
} {
  const view = render(<MessageScroller>{turns(count)}</MessageScroller>)
  const viewport = screen.getByTestId('message-scroller-viewport')
  const rerender = (nextCount: number): void => {
    view.rerender(<MessageScroller>{turns(nextCount)}</MessageScroller>)
  }
  return { rerender, viewport }
}

function scrollUp(viewport: HTMLElement): void {
  const scrollTop: Box = { value: 0 }
  setMetric(viewport, 'scrollTop', scrollTop)
  setMetric(viewport, 'scrollHeight', { value: 200 })
  setMetric(viewport, 'clientHeight', { value: 50 })
  scrollTop.value = 20
  act((): void => {
    viewport.dispatchEvent(new Event('scroll'))
  })
}

describe('MessageScroller', (): void => {
  test('renders its children in the scrollable viewport', (): void => {
    mountScroller(3)
    const viewport = screen.getByTestId('message-scroller-viewport')
    expect(viewport.textContent).toContain('turn 1')
    expect(viewport.textContent).toContain('turn 3')
    expect(screen.getByTestId('message-scroller')).toBeDefined()
  })

  test('no jump pill is present initially', (): void => {
    mountScroller(2)
    expect(screen.queryByTestId('jump-to-latest')).toBeNull()
    expect(screen.getByTestId('message-scroller')).toHaveAttribute('data-jump-count', '0')
  })

  test('arrivals while at the bottom auto-follow without a pill', (): void => {
    const { rerender, viewport } = mountScroller(2)
    viewport.scrollTo = vi.fn()
    rerender(3)
    expect(viewport.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
    expect(screen.queryByTestId('jump-to-latest')).toBeNull()
  })

  test('arrivals while scrolled up count as misses and surface the pill', (): void => {
    const { rerender, viewport } = mountScroller(2)
    viewport.scrollTo = vi.fn()
    scrollUp(viewport)
    rerender(3)
    const pill = screen.getByTestId('jump-to-latest')
    expect(pill).toHaveAttribute('data-count', '1')
    expect(pill.textContent).toContain('Jump to latest')
    expect(viewport.scrollTo).not.toHaveBeenCalled()
  })

  test('the pill scrolls back to the latest and clears the count', async (): Promise<void> => {
    const user = userEvent.setup()
    const { rerender, viewport } = mountScroller(2)
    scrollUp(viewport)
    rerender(3)
    rerender(4)
    const pill = screen.getByTestId('jump-to-latest')
    expect(pill).toHaveAttribute('data-count', '2')
    viewport.scrollTo = vi.fn()
    await user.click(pill)
    expect(viewport.scrollTo).toHaveBeenCalledWith({ top: 200, behavior: 'smooth' })
    expect(screen.queryByTestId('jump-to-latest')).toBeNull()
    expect(screen.getByTestId('message-scroller')).toHaveAttribute('data-jump-count', '0')
  })

  test('exposes scrollToBottom through the ref handle', (): void => {
    const handleRef = createRef<MessageScrollerHandle>()
    render(<MessageScroller ref={handleRef}>{turns(2)}</MessageScroller>)
    const viewport = screen.getByTestId('message-scroller-viewport')
    setMetric(viewport, 'scrollHeight', { value: 320 })
    viewport.scrollTo = vi.fn()
    act((): void => {
      handleRef.current?.scrollToBottom()
    })
    expect(viewport.scrollTo).toHaveBeenCalledWith({ top: 320, behavior: 'smooth' })
    expect(screen.queryByTestId('jump-to-latest')).toBeNull()
  })
})
