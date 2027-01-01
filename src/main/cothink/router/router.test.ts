import { describe, expect, it, vi } from 'vitest'
import { createRouter } from './router'
import type { AgentTurnRunner, CothinkEvent } from './types'

function fakeRunner(): AgentTurnRunner {
  return {
    async run(input, emit) {
      emit({ kind: 'assistant-text', sessionId: input.sessionId, text: `echo:${input.text}` })
      emit({ kind: 'turn-complete', sessionId: input.sessionId })
    }
  }
}

describe('cothink router', () => {
  it('streams runner events to subscribers for a user message', async () => {
    const router = createRouter(fakeRunner())
    const events: CothinkEvent[] = []
    router.subscribe((e) => events.push(e))
    await router.dispatch({ kind: 'user-message', sessionId: 's1', text: 'hi' })
    expect(events).toEqual([
      { kind: 'assistant-text', sessionId: 's1', text: 'echo:hi' },
      { kind: 'turn-complete', sessionId: 's1' }
    ])
  })

  it('unsubscribe stops delivery', async () => {
    const router = createRouter(fakeRunner())
    const spy = vi.fn()
    const off = router.subscribe(spy)
    off()
    await router.dispatch({ kind: 'user-message', sessionId: 's1', text: 'hi' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('turn errors surface as error events, not throws', async () => {
    const router = createRouter({
      async run() {
        throw new Error('boom')
      }
    })
    const events: CothinkEvent[] = []
    router.subscribe((e) => events.push(e))
    await router.dispatch({ kind: 'user-message', sessionId: 's2', text: 'x' })
    expect(events).toEqual([{ kind: 'error', sessionId: 's2', message: 'boom' }])
  })
})