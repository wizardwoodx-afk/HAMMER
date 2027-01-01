import { describe, expect, it, vi } from 'vitest'

/* The whole point of this file is that the shipped door is the one the gate opens.
 * A test that builds its own approver proves nothing about what production does,
 * which is exactly how a registered-but-never-called `registerApprover` survived. */
const ask = vi.hoisted(() => vi.fn())
vi.mock('../approvals', () => ({ approvals: { ask } }))

import { coworkInterventionApprover } from './interventionApprover'
import { QuarantineGate } from './policyArbiter'
import type { HumanInterventionRequest } from './types'

describe('cowork intervention approver', () => {
  it('asks the real question path with the session and the blocked action', async () => {
    ask.mockResolvedValueOnce({ approved: true, answer: 'yes' })

    const gate = new QuarantineGate(undefined, 5_000)
    gate.registerApprover(coworkInterventionApprover)

    const outcome = await gate.holdForIntervention({
      sessionId: 'task-42',
      actionName: 'delete_path',
      reason: 'irreversible filesystem mutation',
      riskScore: 0.9
    })

    expect(outcome.approved).toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
    const [taskId, input] = ask.mock.calls[0]
    expect(taskId).toBe('task-42')
    expect(input.question).toContain('delete_path')
    expect(input.context).toBe('irreversible filesystem mutation')
  })

  it('carries a refusal back as a refusal, not as a silent allow', async () => {
    ask.mockResolvedValueOnce({ approved: false, answer: 'not without a backup' })

    const gate = new QuarantineGate(undefined, 5_000)
    gate.registerApprover(coworkInterventionApprover)

    const outcome = await gate.holdForIntervention({
      sessionId: 'task-43',
      actionName: 'shell_exec',
      reason: 'unrestricted shell',
      riskScore: 0.8
    })

    expect(outcome.approved).toBe(false)
    expect(outcome.reason).toBe('not without a backup')
  })

  it('still fails closed when no approver is registered at all', async () => {
    const gate = new QuarantineGate(undefined, 5_000)

    const outcome = await gate.holdForIntervention({
      sessionId: 'task-44',
      actionName: 'shell_exec',
      reason: 'unrestricted shell',
      riskScore: 0.8
    })

    expect(outcome.approved).toBe(false)
    expect(outcome.reason).toContain('no human approver is registered')
    expect(ask).not.toHaveBeenCalled()
  })

  it('waits at least as long as the question stays answerable', async () => {
    /* The bug this pins: the gate used to race a 3 s timer against a dialog
     * that lives five minutes, so an approver that was correctly registered
     * still refused every gated step before a person could read the question.
     * Constructed with the gate's own default, not a timeout passed in. */
    vi.useFakeTimers()
    try {
      let resolveAsk: (value: { approved: boolean }) => void = () => undefined
      ask.mockImplementationOnce(() => new Promise((resolve) => { resolveAsk = resolve }))

      const gate = new QuarantineGate()
      gate.registerApprover(coworkInterventionApprover)
      const pending = gate.holdForIntervention({
        sessionId: 'task-45',
        actionName: 'kinetic_click',
        reason: 'effectful modality',
        riskScore: 0.5
      })

      await vi.advanceTimersByTimeAsync(3_000)
      let settled = false
      void pending.then(() => { settled = true })
      await Promise.resolve()
      expect(settled, 'a three-second refusal is not a human approval path').toBe(false)

      resolveAsk({ approved: true })
      await vi.advanceTimersByTimeAsync(1_000)
      await expect(pending).resolves.toMatchObject({ approved: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks a human only when the task has not already decided', async () => {
    const base: HumanInterventionRequest = {
      requestId: 'req-1',
      sessionId: 'task-46',
      timestamp: Date.now(),
      reason: 'effectful modality',
      resolved: false,
      component: {
        id: 'approval-1',
        componentType: 'approval_dialog',
        title: 'Verification Required',
        description: 'effectful modality',
        props: { actionName: 'kinetic_click' },
        requiresUserAction: true,
        actionOptions: []
      }
    }

    expect(await coworkInterventionApprover({ ...base, permissionMode: 'auto' })).toMatchObject({ approved: true })
    expect(ask, 'auto mode is a prior yes, not a new question').not.toHaveBeenCalled()

    expect(await coworkInterventionApprover({ ...base, permissionMode: 'plan' })).toMatchObject({ approved: false })
    expect(ask, 'plan mode performs nothing, so it does not queue a question either').not.toHaveBeenCalled()

    ask.mockResolvedValueOnce({ approved: true, answer: 'yes' })
    await coworkInterventionApprover({ ...base, permissionMode: 'manual' })
    expect(ask).toHaveBeenCalledTimes(1)

    ask.mockResolvedValueOnce({ approved: true })
    await coworkInterventionApprover({ ...base })
    expect(ask, 'an unknown mode is read as manual, the safer direction').toHaveBeenCalledTimes(2)
  })
})
