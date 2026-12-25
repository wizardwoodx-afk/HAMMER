import { afterEach, describe, expect, it } from 'vitest'
import {
  publishAgUiEvent,
  recentAgUiEvents,
  resetAgUiLiveState,
  subscribeAgUiEvents
} from './live'
import type { AgUiEvent } from './types'

afterEach(() => resetAgUiLiveState())

describe('the live AG-UI mirror', () => {
  it('maps an event and fans the envelopes out to subscribers', () => {
    const received: AgUiEvent[] = []
    const unsubscribe = subscribeAgUiEvents((event) => received.push(event))

    const mapped = publishAgUiEvent({ type: 'toast', level: 'info', message: 'hello' })

    expect(mapped.length).toBeGreaterThan(0)
    expect(received).toEqual(mapped)
    expect(recentAgUiEvents(1)).toEqual([mapped[mapped.length - 1]])
    unsubscribe()
  })

  it('keeps each run\'s state separate', () => {
    publishAgUiEvent({ type: 'status', taskId: 'task-a', status: 'running' })
    publishAgUiEvent({ type: 'delta', taskId: 'task-a', messageId: 'm1', delta: 'hi' })
    publishAgUiEvent({ type: 'status', taskId: 'task-b', status: 'running' })

    const runStarted = recentAgUiEvents(200).filter((event) =>
      String(event.type).includes('RUN')
    )
    /* One run start per task, not a single shared run. */
    expect(runStarted.length).toBeGreaterThanOrEqual(2)
  })

  it('bounds the buffer', () => {
    for (let i = 0; i < 600; i += 1) {
      publishAgUiEvent({ type: 'toast', level: 'info', message: `t${i}` })
    }
    expect(recentAgUiEvents(10_000).length).toBeLessThanOrEqual(500)
  })

  it('stops delivering after unsubscribe', () => {
    const received: AgUiEvent[] = []
    const unsubscribe = subscribeAgUiEvents((event) => received.push(event))
    unsubscribe()
    publishAgUiEvent({ type: 'toast', level: 'info', message: 'after' })
    expect(received).toEqual([])
  })

  it('survives a throwing subscriber', () => {
    subscribeAgUiEvents(() => {
      throw new Error('boom')
    })
    const received: AgUiEvent[] = []
    subscribeAgUiEvents((event) => received.push(event))

    expect(() =>
      publishAgUiEvent({ type: 'toast', level: 'info', message: 'still delivered' })
    ).not.toThrow()
    expect(received.length).toBeGreaterThan(0)
  })
})
