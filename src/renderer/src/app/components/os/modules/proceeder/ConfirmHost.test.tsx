import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ConfirmHost } from './ConfirmHost'
import type { ConfirmCardRequest } from './ConfirmCard'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

type AnswerConfirm = (id: string, approved: boolean) => Promise<void>

interface BridgeHarness {
  bridge: {
    onConfirm: (cb: (request: ConfirmCardRequest) => void) => () => void
    answerConfirm: Mock<AnswerConfirm>
  }
  push: (request: ConfirmCardRequest) => void
  unsubscribed: () => boolean
}

function harness(): BridgeHarness {
  let handler: ((request: ConfirmCardRequest) => void) | null = null
  let unsubscribed = false
  return {
    bridge: {
      onConfirm: (cb) => {
        handler = cb
        return () => {
          unsubscribed = true
          handler = null
        }
      },
      answerConfirm: vi.fn<AnswerConfirm>(async () => undefined)
    },
    push: (request) => handler?.(request),
    unsubscribed: () => unsubscribed
  }
}

function request(overrides: Partial<ConfirmCardRequest> = {}): ConfirmCardRequest {
  return {
    id: 'c1',
    kind: 'send',
    summary: 'Type send content (12 chars, redacted)',
    countdownSeconds: 3,
    risk: 'high',
    ...overrides
  }
}

describe('ConfirmHost', () => {
  it('renders nothing without a request or a bridge', () => {
    const { container } = render(<ConfirmHost bridge={null} />)
    expect(container.innerHTML).toBe('')
    const { container: second } = render(<ConfirmHost bridge={{}} />)
    expect(second.innerHTML).toBe('')
  })

  it('shows the card for a pushed request and answers with the id', async () => {
    const h = harness()
    render(<ConfirmHost bridge={h.bridge} />)
    act(() => h.push(request()))
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    expect(screen.getByText(/Type send content/)).toBeTruthy()
    expect(screen.getByText(/high risk/)).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    })
    expect(h.bridge.answerConfirm).toHaveBeenCalledWith('c1', false)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('approves only through the explicit primary button', async () => {
    const h = harness()
    render(<ConfirmHost bridge={h.bridge} />)
    act(() => h.push(request({ kind: 'delete', risk: 'critical' })))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Proceed now' }))
    })
    expect(h.bridge.answerConfirm).toHaveBeenCalledWith('c1', true)
  })

  it('denies by itself when the visible countdown reaches zero', async () => {
    vi.useFakeTimers()
    const h = harness()
    let clock = 1_000
    render(<ConfirmHost bridge={h.bridge} now={() => clock} />)
    act(() => h.push(request({ countdownSeconds: 2 })))
    expect(screen.getByRole('alertdialog')).toBeTruthy()

    await act(async () => {
      clock += 1_000
      vi.advanceTimersByTime(1_000)
    })
    expect(h.bridge.answerConfirm).not.toHaveBeenCalled()

    await act(async () => {
      clock += 1_000
      vi.advanceTimersByTime(1_000)
    })
    expect(h.bridge.answerConfirm).toHaveBeenCalledWith('c1', false)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('queues a second request behind the first', async () => {
    const h = harness()
    render(<ConfirmHost bridge={h.bridge} />)
    act(() => {
      h.push(request({ id: 'c1', summary: 'first action' }))
      h.push(request({ id: 'c2', summary: 'second action' }))
    })
    expect(screen.getByText(/first action/)).toBeTruthy()
    expect(screen.queryByText(/second action/)).toBeNull()
    expect(screen.getByText(/1 more confirmation waiting/)).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    })
    expect(screen.getByText(/second action/)).toBeTruthy()
  })

  it('reports an answer failure and still drops the card', async () => {
    const h = harness()
    h.bridge.answerConfirm.mockRejectedValueOnce(new Error('channel closed'))
    const onError = vi.fn()
    render(<ConfirmHost bridge={h.bridge} onError={onError} />)
    act(() => h.push(request()))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    })
    expect(onError).toHaveBeenCalledWith('channel closed')
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('unsubscribes from the bridge on unmount', () => {
    const h = harness()
    const { unmount } = render(<ConfirmHost bridge={h.bridge} />)
    unmount()
    expect(h.unsubscribed()).toBe(true)
  })
})
