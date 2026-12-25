/**
 * The heartbeat owns one more duty: expired sub-agent mandates are reaped on
 * every beat, not only opportunistically before a spawn. These tests pin that
 * the sweep runs on each tick and that a failing sweep never breaks the beat.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('../paths', () => ({
  getPaths: () => ({ root: 'C:/temp/test-autonomous-sweep-root' })
}))

vi.mock('../store', () => ({
  store: {
    createTask: vi.fn().mockResolvedValue({ id: 'task_mock_123' }),
    listAllTasks: vi.fn().mockReturnValue([]),
    getPublicSettings: vi.fn().mockReturnValue({ defaultPermissionMode: 'manual' })
  }
}))

const mocks = vi.hoisted(() => ({
  sweepTimeouts: vi.fn().mockResolvedValue([])
}))

vi.mock('./agentSystems', () => ({
  wakeQueue: { dueTimerAgents: () => [], drain: () => [] },
  subagentSwitchboard: { sweepTimeouts: mocks.sweepTimeouts }
}))

vi.mock('./wakeTick', () => ({
  runWakeTick: () => ({ dueAgents: [], dispatched: [] })
}))

import { SelfImpulseAutonomousEngine } from './autonomousEngine'

function tick(engine: SelfImpulseAutonomousEngine): void {
  ;(engine as unknown as { tick: () => void }).tick()
}

async function beat(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
}

describe('autonomous heartbeat switchboard sweep', () => {
  it('sweeps expired sub-agent runs on every tick', async () => {
    mocks.sweepTimeouts.mockClear()
    const engine = new SelfImpulseAutonomousEngine()

    tick(engine)
    await beat()
    tick(engine)
    await beat()

    expect(mocks.sweepTimeouts).toHaveBeenCalledTimes(2)
  })

  it('keeps beating when the sweep fails', async () => {
    mocks.sweepTimeouts.mockClear()
    mocks.sweepTimeouts.mockRejectedValueOnce(new Error('switchboard store gone'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const engine = new SelfImpulseAutonomousEngine()
      tick(engine)
      await beat()
      expect(warn).toHaveBeenCalledWith(
        '[autonomous] sub-agent timeout sweep failed:',
        'switchboard store gone'
      )
    } finally {
      warn.mockRestore()
    }
  })
})
