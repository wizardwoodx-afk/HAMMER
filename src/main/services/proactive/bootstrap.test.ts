/**
 * Attach/detach wiring: the routine bridge is the one proactive duty with a
 * timer, so the quit path must hold its instance and stop it.
 */
import { describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  create: vi.fn()
}))

vi.mock('../routineBridge', () => ({ createRoutineBridge: hoisted.create }))
vi.mock('../agentSystems', () => ({
  teammateRoutines: {},
  teammateService: { logWork: vi.fn() }
}))

import { attachProactiveEngine, detachProactiveEngine } from './bootstrap'

describe('proactive engine lifecycle', () => {
  it('keeps the routine bridge instance and stops it on detach', () => {
    hoisted.create.mockReturnValue({ start: hoisted.start, stop: hoisted.stop })

    attachProactiveEngine()
    expect(hoisted.create).toHaveBeenCalledTimes(1)
    expect(hoisted.start).toHaveBeenCalledTimes(1)

    detachProactiveEngine()
    expect(hoisted.stop).toHaveBeenCalledTimes(1)

    // Idempotent: a second detach (or one with nothing attached) is a no-op.
    detachProactiveEngine()
    expect(hoisted.stop).toHaveBeenCalledTimes(1)
  })
})
