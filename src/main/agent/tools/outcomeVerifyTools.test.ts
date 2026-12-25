import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolContext } from './types'

/**
 * The command criteria of outcome_verify run agent-authored code, so their
 * approval is the security property under test: without a person's yes on the
 * exact command, the verifier is never handed one to run.
 */
const h = vi.hoisted(() => ({
  verify: vi.fn(),
  propose: vi.fn()
}))

vi.mock('../../services/agentSystems', () => ({
  outcomeVerifier: {
    verifyOutcome: h.verify,
    proposeWorkspaceChange: h.propose
  }
}))

import { approvals } from '../../approvals'
import { outcomeVerifyTool } from './outcomeVerifyTools'

function verificationRecord() {
  return {
    id: 'verification_1',
    goalId: 'goal_1',
    workerSessionId: 'worker',
    verifierSessionId: 'verifier',
    attempt: 1,
    overall: 'pass' as const,
    results: [],
    evidenceHashes: {},
    maxContinuations: 3,
    continuationsUsed: 0,
    continuation: null,
    verifiedAt: '2026-01-01T00:00:00.000Z'
  }
}

function context(overrides: Partial<ToolContext> = {}): ToolContext {
  const workspace = mkdtempSync(join(tmpdir(), 'si-outcome-tool-'))
  return {
    task: { id: 'task_1' } as ToolContext['task'],
    workspace,
    roots: [workspace],
    allowShell: true,
    addArtifact: async () => null,
    setBrowser: () => undefined,
    setPlan: () => undefined,
    toast: () => undefined,
    ...overrides
  }
}

const verifyArgs = {
  action: 'verify' as const,
  goalId: 'goal_1',
  workerSessionId: 'worker',
  verifierSessionId: 'verifier'
}

let decisions: unknown[] = []

beforeEach(() => {
  decisions = []
  h.verify.mockReset()
  h.propose.mockReset()
  h.verify.mockImplementation(async (input: { approveCommand?: (c: string, d: string) => Promise<boolean>; workspaceRoot: string }) => {
    decisions.push(input.approveCommand ? await input.approveCommand('npm test', input.workspaceRoot) : 'no-channel')
    return verificationRecord()
  })
  h.propose.mockResolvedValue({
    id: 'change_1',
    title: 'Notes',
    files: [{ path: 'notes.md', content: 'x' }],
    proposerId: 'agent-1',
    workspaceRoot: '',
    diffSummary: 'write notes.md',
    status: 'proposed',
    createdAt: '2026-01-01T00:00:00.000Z'
  })
})

afterEach(() => {
  approvals.cancelAll()
  vi.restoreAllMocks()
})

describe('outcome_verify command approval', () => {
  it('asks a person for the exact command and never runs it on a denial', async () => {
    const ctx = context()
    const first = outcomeVerifyTool.execute(verifyArgs, ctx)
    await vi.waitFor(() => expect(approvals.listPending()).toHaveLength(1))
    const request = approvals.listPending()[0]!
    expect(request.tool).toBe('outcome_verify')
    expect(request.summary).toBe('npm test')
    expect(request.risk).toBe('high')
    expect(request.allowAlways).toBe(false)
    expect(request.details).toContain('npm test')
    expect(request.details).toContain(ctx.workspace)
    await approvals.respond(request.id, false)
    await first
    expect(decisions).toEqual([false])

    const second = outcomeVerifyTool.execute(verifyArgs, ctx)
    await vi.waitFor(() => expect(approvals.listPending()).toHaveLength(1))
    await approvals.respond(approvals.listPending()[0]!.id, true)
    await second
    expect(decisions).toEqual([false, true])
  })

  it('declares the command approval as a T3 shell execution with no standing grant', async () => {
    const ctx = context()
    const requestSpy = vi.spyOn(approvals, 'request').mockResolvedValue(false)
    await outcomeVerifyTool.execute(verifyArgs, ctx)
    expect(requestSpy).toHaveBeenCalledTimes(1)
    const [taskId, request] = requestSpy.mock.calls[0]!
    expect(taskId).toBe('task_1')
    expect(request).toMatchObject({
      tool: 'outcome_verify',
      summary: 'npm test',
      risk: 'high',
      allowAlways: false,
      effect: { sideEffect: 'execute', capability: 'shell.exec' }
    })
    expect(decisions).toEqual([false])
  })

  it('refuses commands without asking when shell access is disabled', async () => {
    const ctx = context({ allowShell: false })
    const requestSpy = vi.spyOn(approvals, 'request')
    await outcomeVerifyTool.execute(verifyArgs, ctx)
    expect(requestSpy).not.toHaveBeenCalled()
    expect(decisions).toEqual([false])
  })
})

describe('outcome_verify workspace confinement', () => {
  it('refuses a workspace root outside the task\u2019s granted folders', async () => {
    const ctx = context()
    const outside = mkdtempSync(join(tmpdir(), 'si-outcome-outside-'))
    const refused = await outcomeVerifyTool.execute({ ...verifyArgs, workspaceRoot: outside }, ctx)
    expect(refused.isError).toBe(true)
    expect(refused.content).toMatch(/outside the folders granted/)
    expect(h.verify).not.toHaveBeenCalled()
  })

  it('resolves a named root inside the task folders and defaults to the task workspace', async () => {
    const ctx = context()
    vi.spyOn(approvals, 'request').mockResolvedValue(false)
    const inside = join(ctx.workspace, 'nested')
    mkdirSync(inside, { recursive: true })

    await outcomeVerifyTool.execute({ ...verifyArgs, workspaceRoot: inside }, ctx)
    expect(h.verify).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceRoot: inside }))

    await outcomeVerifyTool.execute(verifyArgs, ctx)
    expect(h.verify).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceRoot: ctx.workspace }))
  })

  it('confines a proposed change\u2019s workspace root the same way', async () => {
    const ctx = context()
    const outside = mkdtempSync(join(tmpdir(), 'si-outcome-outside-'))
    const refused = await outcomeVerifyTool.execute(
      {
        action: 'propose_change',
        title: 'Notes',
        proposerId: 'agent-1',
        files: [{ path: 'notes.md', content: 'x' }],
        workspaceRoot: outside
      },
      ctx
    )
    expect(refused.isError).toBe(true)
    expect(h.propose).not.toHaveBeenCalled()

    await outcomeVerifyTool.execute(
      { action: 'propose_change', title: 'Notes', proposerId: 'agent-1', files: [{ path: 'notes.md', content: 'x' }] },
      ctx
    )
    expect(h.propose).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceRoot: ctx.workspace }))
  })
})
