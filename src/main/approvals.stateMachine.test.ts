import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  governance: {
    approvalEscalation: {
      enabled: true,
      requireDualApprovalForHighRisk: true,
      escalationRole: 'admin' as const
    }
  },
  sendApprovalRequest: vi.fn()
}))

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: vi.fn(() => '') }
}))
vi.mock('./emitter', () => ({ sendApprovalRequest: h.sendApprovalRequest }))
vi.mock('./store', () => ({ store: { getPublicSettings: () => ({ governance: h.governance }) } }))

import { approvals } from './approvals'
import type { ApprovalIdentity } from '@shared/types'

const REQUEST = {
  tool: 'delete_path',
  title: 'Delete a file',
  summary: 'Remove old.txt',
  risk: 'high' as const
}
const ADMIN: ApprovalIdentity = { id: 'operator-1', role: 'admin' }
const REVIEWER: ApprovalIdentity = { id: 'operator-2', role: 'admin' }

beforeEach(() => {
  h.governance.approvalEscalation.requireDualApprovalForHighRisk = true
  h.sendApprovalRequest.mockClear()
  approvals.setApprovalIdentityProvider(() => ADMIN)
})

afterEach(() => {
  approvals.cancelAll()
  approvals.setApprovalIdentityProvider(undefined)
})

describe('dual approval state machine', () => {
  it('does not resolve or grant always permission before two distinct approvers reach quorum', async () => {
    const result = approvals.request('task-dual', { ...REQUEST, allowAlways: true })
    const id = approvals.listPending()[0].id

    const firstResponse = approvals.respond(id, { id, approved: true, always: true }, ADMIN)
    expect(approvals.listPending()[0].escalation).toMatchObject({
      state: 'pending',
      requiredApprovers: 2,
      decisions: [{ id: ADMIN.id, role: ADMIN.role, approved: true }]
    })
    expect(approvals.isAlwaysAllowed('task-dual', REQUEST.tool)).toBe(false)

    const secondResponse = approvals.respond(id, { id, approved: true, always: true }, REVIEWER)
    await Promise.all([firstResponse, secondResponse])

    await expect(result).resolves.toBe(true)
    expect(approvals.listPending()).toEqual([])
    expect(approvals.isAlwaysAllowed('task-dual', REQUEST.tool)).toBe(true)
  })

  it('refuses a second decision from the same approver without reaching quorum', async () => {
    const result = approvals.request('task-distinct', REQUEST)
    const id = approvals.listPending()[0].id
    const first = approvals.respond(id, { id, approved: true }, ADMIN)

    await expect(approvals.respond(id, { id, approved: true }, ADMIN)).rejects.toThrow(/distinct/i)
    expect(approvals.listPending()).toHaveLength(1)

    const second = approvals.respond(id, { id, approved: true }, REVIEWER)
    await Promise.all([first, second])
    await expect(result).resolves.toBe(true)
  })

  it('fails closed when no authenticated identity is available', async () => {
    approvals.setApprovalIdentityProvider(undefined)
    const result = approvals.request('task-no-identity', REQUEST)
    const id = approvals.listPending()[0].id
    const response = approvals.respond(id, { id, approved: true })

    await response
    await expect(result).resolves.toBe(false)
    expect(approvals.listPending()).toEqual([])
  })

  it('lets the local owner satisfy a single-approver escalation with no provider installed', async () => {
    h.governance.approvalEscalation.requireDualApprovalForHighRisk = false
    approvals.setApprovalIdentityProvider(undefined)
    const result = approvals.request('task-local-owner', REQUEST)
    const id = approvals.listPending()[0].id
    const response = approvals.respond(id, { id, approved: true })

    await response
    await expect(result).resolves.toBe(true)
    expect(approvals.listPending()).toEqual([])
  })

  it('ignores identity claimed by the renderer and fails closed without a trusted provider', async () => {
    approvals.setApprovalIdentityProvider(undefined)
    const result = approvals.request('task-spoofed', REQUEST)
    const id = approvals.listPending()[0].id
    await approvals.respond(id, {
      id,
      approved: true,
      approverId: 'forged-admin',
      role: 'admin'
    })

    await expect(result).resolves.toBe(false)
  })

  it('fails closed when the authenticated role does not satisfy escalation policy', async () => {
    approvals.setApprovalIdentityProvider(() => ({ id: 'viewer', role: 'lead_engineer' }))
    const result = approvals.request('task-wrong-role', REQUEST)
    const id = approvals.listPending()[0].id
    await approvals.respond(id, { id, approved: true })

    await expect(result).resolves.toBe(false)
  })

  it('lets one valid denial deny the whole request without waiting for quorum', async () => {
    const result = approvals.request('task-denied', REQUEST)
    const id = approvals.listPending()[0].id
    const first = approvals.respond(id, { id, approved: true }, ADMIN)
    const denial = approvals.respond(id, { id, approved: false }, REVIEWER)

    await Promise.all([first, denial])
    await expect(result).resolves.toBe(false)
  })

  it('makes a financial T4 action dual even when high-risk dual escalation is disabled', async () => {
    h.governance.approvalEscalation.requireDualApprovalForHighRisk = false
    const result = approvals.request('task-t4', {
      ...REQUEST,
      effect: { sideEffect: 'network', irreversible: 'spend' }
    })
    const id = approvals.listPending()[0].id
    expect(approvals.listPending()[0].escalation).toMatchObject({ dualApproval: true, requiredApprovers: 2 })

    const first = approvals.respond(id, { id, approved: true }, ADMIN)
    const second = approvals.respond(id, { id, approved: true }, REVIEWER)
    await Promise.all([first, second])
    await expect(result).resolves.toBe(true)
  })
})
