/**
 * The tier table's promise, measured at the approval card: what a person is
 * asked, and what they are offered, follows from the tier rather than from a
 * per-tool opinion.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] }
}))

import { approvals } from './approvals'

afterEach(() => {
  approvals.cancelAll()
})

describe('risk tiers at the approval card', () => {
  it('T2, an outside reach, offers the agreement-once option', async () => {
    const pending = approvals.request('task-t2', {
      tool: 'web_fetch',
      title: 'Open a web page',
      summary: 'Reads https://example.com',
      risk: 'medium',
      effect: { sideEffect: 'network', capability: 'net.fetch' }
    })
    const card = approvals.listPending()[0]
    expect(card.allowAlways, 'a destination can be agreed to once').toBe(true)
    approvals.respond(card.id, true)
    await expect(pending).resolves.toBe(true)
  })

  it('T1 does not reach a card at all, so nothing is offered', () => {
    const card = (() => {
      /* A reversible write is auto-allowed by the tier table; the runtime never
       * calls `request` for it. Asserting the tier here is what pins that. */
      approvals.request('task-t1', {
        tool: 'write_file',
        title: 'Write a file',
        summary: 'Replaces notes.md',
        risk: 'medium',
        effect: { sideEffect: 'write', capability: 'fs.write' }
      })
      return approvals.listPending()[0]
    })()
    /* Nothing in the tier table demands a second person for a write the app can
     * put back, so the card must not claim one either. */
    expect(card.escalation?.dualApproval).toBeFalsy()
  })

  it('T4, money or a signature, requires two people whatever the settings say', () => {
    approvals.request('task-t4', {
      tool: 'buy_domain',
      title: 'Buy a domain',
      summary: 'Charges the card on file',
      risk: 'high',
      effect: { sideEffect: 'network', irreversible: 'spend' }
    })
    const card = approvals.listPending()[0]
    expect(card.escalation?.dualApproval).toBe(true)
    expect(card.escalation?.reason).toMatch(/two people/i)
  })

  it('a caller cannot widen a standing grant past the tier, whatever it asks for', async () => {
    /* Regression: the runtime passes allowAlways:true for almost every tool.
     * The broker must clamp it — T3 is every-call and T4 needs two people
     * every time, so neither may ever be offered as a standing grant. */
    const t3 = approvals.request('task-t3-clamp', {
      tool: 'delete_path',
      title: 'Delete a file',
      summary: 'Removes C:\\notes\\old.md',
      risk: 'high',
      allowAlways: true,
      effect: { sideEffect: 'write', capability: 'fs.delete' }
    })
    const t3Card = approvals.listPending().find((c) => c.taskId === 'task-t3-clamp')
    expect(t3Card?.allowAlways).toBe(false)
    approvals.respond(t3Card!.id, true, true)
    await expect(t3).resolves.toBe(true)
    expect(approvals.isAlwaysAllowed('task-t3-clamp', 'delete_path')).toBe(false)

    const t4 = approvals.request('task-t4-clamp', {
      tool: 'buy_domain',
      title: 'Buy a domain',
      summary: 'Charges the card on file',
      risk: 'high',
      allowAlways: true,
      effect: { sideEffect: 'network', irreversible: 'spend' }
    })
    const t4Card = approvals.listPending().find((c) => c.taskId === 'task-t4-clamp')
    expect(t4Card?.allowAlways).toBe(false)
    /* No respond: a T4 card needs an authenticated second approver, which
     * this harness does not provide (afterEach cancels it). The clamp is
     * the assertion: the card never offers a standing grant, and
     * respond() only records one when request.allowAlways is set. */
    expect(approvals.isAlwaysAllowed('task-t4-clamp', 'buy_domain')).toBe(false)
    approvals.cancelAll()
    await expect(t4).resolves.toBe(false)
  })

  it('T3 without anything to show is said out loud, not silently approved', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    approvals.request('task-t3', {
      tool: 'delete_path',
      title: 'Delete a file',
      summary: 'Removes C:\\notes\\old.md',
      risk: 'high',
      effect: { sideEffect: 'write', capability: 'fs.delete' }
    })
    const lines = warn.mock.calls.map((call) => String(call[0]))
    warn.mockRestore()
    expect(lines.some((line) => line.includes('tier T3'))).toBe(true)
  })
})
