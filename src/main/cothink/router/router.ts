import type { AgentTurnRunner, CothinkEnvelope, CothinkEvent, CothinkRouter } from './types'

export function createRouter(runner: AgentTurnRunner): CothinkRouter {
  const listeners = new Set<(e: CothinkEvent) => void>()
  const emit = (e: CothinkEvent) => {
    for (const l of listeners) l(e)
  }
  return {
    async dispatch(env: CothinkEnvelope) {
      if (env.kind !== 'user-message') return
      try {
        await runner.run({ sessionId: env.sessionId, text: env.text }, emit)
      } catch (err) {
        emit({
          kind: 'error',
          sessionId: env.sessionId,
          message: err instanceof Error ? err.message : String(err)
        })
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}