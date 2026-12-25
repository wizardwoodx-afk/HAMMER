/**
 * The Cowork approval path, proven reachable from the tool the agent calls.
 *
 * This file exists because the wiring was once "registered on a kernel nothing
 * executes through, and tested by cases that built their own approver". Both
 * halves are checked here against the shipped instances: the real
 * `cowork_kinetic_actuate` tool, the real `CoworkKernel` it acts through, the
 * real `QuarantineGate`, and the exported `coworkInterventionApprover` — with
 * only the human's answer faked, because that is the one thing a test cannot
 * supply.
 */
import { describe, expect, it, vi } from 'vitest'

const ask = vi.hoisted(() => vi.fn())
vi.mock('../../approvals', () => ({
  approvals: { ask },
  DEFAULT_TTL_MS: 5 * 60 * 1000
}))

import { coworkKernel, coworkTools } from './coworkTools'

const ctxFor = (permissionMode: 'plan' | 'manual' | 'auto') =>
  ({ task: { id: 'task-cowork-approval', permissionMode } }) as never

const ctx = ctxFor('manual')

const actuate = coworkTools.find((tool) => tool.name === 'cowork_kinetic_actuate')!

describe('cowork_kinetic_actuate crosses the approval gate', () => {
  it('is the real tool, on the real kernel, with the door registered', () => {
    expect(actuate, 'the tool still exists').toBeDefined()
    expect(coworkKernel.getSessionId()).toBe('selfimpulse_cowork_main')
  })

  it('asks the human through the shipped approver, and does not move the cursor when refused', async () => {
    ask.mockResolvedValueOnce({ approved: false, answer: 'not while I am typing' })
    const dispatch = vi.spyOn(coworkKernel.kinetic, 'dispatchKineticEvent')

    const result = await actuate!.execute(
      { action: 'click', coordinates: { x: 400, y: 200 } },
      ctx
    )

    expect(ask, 'the question is asked against the kernel session').toHaveBeenCalledWith(
      'selfimpulse_cowork_main',
      expect.objectContaining({ question: expect.stringContaining('kinetic_click') })
    )
    expect(dispatch, 'no OS input was sent').not.toHaveBeenCalled()
    expect(result.isError).toBe(true)
    expect(result.content).toContain('not while I am typing')
    dispatch.mockRestore()
  })

  it('dispatches exactly once when the human approves', async () => {
    ask.mockResolvedValueOnce({ approved: true })
    const dispatch = vi.spyOn(coworkKernel.kinetic, 'dispatchKineticEvent').mockResolvedValue({
      success: true,
      executedPathPoints: 1
    } as never)

    const result = await actuate!.execute(
      { action: 'type_text', textPayload: 'hello' },
      ctx
    )

    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(result.isError).toBeFalsy()
    expect(JSON.parse(result.content).executed).toBe(true)
    dispatch.mockRestore()
  })

  it('does not ask a second question in a task that already granted the action', async () => {
    const dispatch = vi.spyOn(coworkKernel.kinetic, 'dispatchKineticEvent').mockResolvedValue({
      success: true
    } as never)

    const result = await actuate!.execute({ action: 'click', coordinates: { x: 9, y: 9 } }, ctxFor('auto'))

    expect(ask, 'auto mode is the person having already said yes to effectful action').not.toHaveBeenCalled()
    expect(result.isError).toBeFalsy()
    expect(dispatch).toHaveBeenCalled()
    dispatch.mockRestore()
  })

  it('refuses to actuate the operating system in plan mode', async () => {
    const dispatch = vi.spyOn(coworkKernel.kinetic, 'dispatchKineticEvent')

    const result = await actuate!.execute({ action: 'click', coordinates: { x: 9, y: 9 } }, ctxFor('plan'))

    expect(ask).not.toHaveBeenCalled()
    expect(dispatch, 'plan mode performs nothing').not.toHaveBeenCalled()
    expect(result.isError).toBe(true)
    expect(result.content).toMatch(/plan mode/i)
    dispatch.mockRestore()
  })
})
