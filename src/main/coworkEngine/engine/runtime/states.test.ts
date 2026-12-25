import { describe, expect, it, vi } from 'vitest'
import { RunStatusTracker } from './states'

describe('RunStatusTracker persistence', () => {
  it('retries a critical status mirror after a transient failure', async () => {
    const persist = vi.fn()
      .mockRejectedValueOnce(new Error('locked'))
      .mockResolvedValue(undefined)
    const tracker = new RunStatusTracker({
      runId: 'run_1',
      status: 'executing',
      sink: { onTransition: () => undefined, persist },
      nowIso: () => '2026-01-01T00:00:00.000Z'
    })

    tracker.to('paused', 'user pause')
    await tracker.flushPersistence()
    expect(persist).toHaveBeenCalledTimes(2)
    expect(tracker.status).toBe('paused')
  })

  it('surfaces exhausted status persistence failures to the run', async () => {
    const persist = vi.fn().mockRejectedValue(new Error('disk unavailable'))
    const tracker = new RunStatusTracker({
      runId: 'run_1',
      status: 'executing',
      sink: { onTransition: () => undefined, persist },
      nowIso: () => '2026-01-01T00:00:00.000Z'
    })

    tracker.to('interrupted')
    await expect(tracker.flushPersistence()).rejects.toThrow('disk unavailable')
    expect(persist).toHaveBeenCalledTimes(3)
  })
})
