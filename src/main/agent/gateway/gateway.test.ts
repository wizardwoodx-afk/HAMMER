import { beforeAll, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { toolExecutionGateway } from './gateway'
import { idempotencyStore } from './idempotency'
import { resourceVersionGuard } from './versionLock'
import { actionJournal } from './actionJournal'
import { passportManager } from '../../sphragis/passport'
import { quarantineService } from '../../selfimpulse/trust/quarantine'
import { CAPTAIN_AGENT_ID } from '../../nomos'

beforeAll(() => {
  /* Passport verification itself is covered in sphragis/passport.test.ts.
     Here the gateway's own mechanics are under test, and the on-disk
     passport store belongs to the real profile (signed by the app's
     keychain key, which this test process's signer cannot speak for) —
     so the authority check is stubbed to the same "valid passport"
     answer a correctly-issued passport produces. */
  vi.spyOn(passportManager, 'checkAuthority').mockResolvedValue({ allowed: true })
})

describe('Tool Execution Gateway', () => {
  const request = (
    tool: { name: string; sideEffect: 'read' | 'write' | 'network' | 'execute'; risk: 'low' | 'high'; approval: 'never' | 'policy' | 'always' },
    countRef: { n: number },
    idempotencyKey?: string
  ) => ({
    ids: {
      actionId: 'act-1',
      agentId: CAPTAIN_AGENT_ID,
      principalId: 'user',
      taskId: 'task-1',
      runId: 'run-1'
    },
    tool,
    args: { param: 'value-1' },
    ...(idempotencyKey ? { idempotencyKey } : {}),
    execute: async () => {
      countRef.n++
      return { content: 'Executed successfully' }
    }
  })

  it('deduplicates only an action the caller asked to be performed once', async () => {
    idempotencyStore.clear()
    const count = { n: 0 }
    const tool = { name: 'test_tool', sideEffect: 'network' as const, risk: 'high' as const, approval: 'always' as const }

    const first = await toolExecutionGateway.execute(request(tool, count, 'idem-key-100'))
    expect(first.content).toBe('Executed successfully')
    expect(first.cached).toBeUndefined()
    expect(count.n).toBe(1)

    const second = await toolExecutionGateway.execute(request(tool, count, 'idem-key-100'))
    expect(second.content).toBe('Executed successfully')
    expect(second.cached).toBe(true)
    expect(count.n).toBe(1) // the action was not performed twice
  })

  it('never invents an idempotency key, so a repeated read or command really runs', async () => {
    /* Hashing tool plus arguments into a key for every call turned the
       duplicate-action guard into a result cache, and the agent then acted on
       file contents or command output that no longer existed. */
    for (const tool of [
      { name: 'read_file', sideEffect: 'read' as const, risk: 'low' as const, approval: 'never' as const },
      { name: 'write_file', sideEffect: 'write' as const, risk: 'low' as const, approval: 'policy' as const },
      { name: 'run_command', sideEffect: 'execute' as const, risk: 'high' as const, approval: 'always' as const }
    ]) {
      idempotencyStore.clear()
      const count = { n: 0 }
      await toolExecutionGateway.execute(request(tool, count))
      const second = await toolExecutionGateway.execute(request(tool, count))
      expect(second.cached, `${tool.name} answered from cache`).toBeUndefined()
      expect(count.n, `${tool.name} did not actually run the second time`).toBe(2)
    }
  })

  it('rejects execution when resource version check fails', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'version-test-'))
    const filePath = join(dir, 'test.txt')
    await fs.writeFile(filePath, 'Initial content', 'utf8')

    try {
      const realVersion = await resourceVersionGuard.getFileVersion(filePath)
      expect(realVersion).toBeDefined()

      const req = {
        ids: {
          actionId: 'act-2',
          agentId: CAPTAIN_AGENT_ID,
          principalId: 'user',
          taskId: 'task-1',
          runId: 'run-1'
        },
        tool: {
          name: 'write_file',
          sideEffect: 'write' as const,
          risk: 'high' as const,
          approval: 'never' as const
        },
        args: { path: filePath, content: 'Updated' },
        versionCheck: {
          resourcePath: filePath,
          expectedVersion: 'outdated-hash-12345'
        },
        execute: async () => ({ content: 'Should not run' })
      }

      const res = await toolExecutionGateway.execute(req)
      expect(res.isError).toBe(true)
      expect(res.content).toContain('Resource version conflict')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('blocks tool call containing sensitive plaintext secrets via guardrails', async () => {
    const req = {
      ids: {
        actionId: 'act-3',
        agentId: CAPTAIN_AGENT_ID,
        principalId: 'user',
        taskId: 'task-1',
        runId: 'run-1'
      },
      tool: {
        name: 'curl_tool',
        sideEffect: 'execute' as const,
        risk: 'high' as const,
        approval: 'never' as const
      },
      args: { token: 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890' },
      execute: async () => ({ content: 'sent' })
    }

    const res = await toolExecutionGateway.execute(req)
    expect(res.isError).toBe(true)
    expect(res.content).toContain('Tool execution blocked by safety guardrails')
    expect(res.content).toContain('Plaintext credential detected')
  })

  /* A caller-minted key binds the cached result to the action that earned
   * it. Reusing the key for a different tool (or the same tool with
   * different arguments) must refuse, never serve the first action's
   * result as this one's. */
  it('refuses to serve a cached result for a reused key on a different action', async () => {
    idempotencyStore.clear()
    const count = { n: 0 }
    const base = (toolName: string, args: Record<string, unknown>, taskId: string) => ({
      ids: {
        actionId: `act-${count.n}-${toolName}`,
        agentId: CAPTAIN_AGENT_ID,
        principalId: 'user',
        taskId,
        runId: 'run-1'
      },
      tool: { name: toolName, sideEffect: 'network' as const, risk: 'high' as const, approval: 'always' as const },
      args,
      idempotencyKey: 'idem-reused-key',
      execute: async () => {
        count.n++
        return { content: 'Executed successfully' }
      }
    })

    const first = await toolExecutionGateway.execute(base('test_tool', { param: 'one' }, 'task-idem-a'))
    expect(first.isError).toBe(false)
    expect(count.n).toBe(1)

    const otherTool = await toolExecutionGateway.execute(base('other_tool', { param: 'one' }, 'task-idem-b'))
    expect(otherTool.isError).toBe(true)
    expect(otherTool.content).toContain('already used for a different action')
    expect(count.n).toBe(1)

    const otherArgs = await toolExecutionGateway.execute(base('test_tool', { param: 'two' }, 'task-idem-c'))
    expect(otherArgs.isError).toBe(true)
    expect(otherArgs.content).toContain('already used for a different action')
    expect(count.n).toBe(1)
  })

  /* The effect already ran by the time the post-execution journal append
   * happens. Its failure must be logged, not rewritten into "Tool execution
   * failed" — that shape invites a duplicate retry of a completed action. */
  it('preserves the executed outcome when the post-execution journal fails', async () => {
    const count = { n: 0 }
    let appends = 0
    const appendSpy = vi.spyOn(actionJournal, 'append').mockImplementation(async () => {
      appends++
      if (appends === 2) throw new Error('journal disk full')
    })
    try {
      const req = request(
        { name: 'test_tool', sideEffect: 'network', risk: 'high', approval: 'always' },
        count
      )
      req.ids = { ...req.ids, taskId: 'task-post-journal' }
      const res = await toolExecutionGateway.execute(req)
      expect(count.n).toBe(1)
      expect(res.isError).toBe(false)
      expect(res.content).toBe('Executed successfully')
    } finally {
      appendSpy.mockRestore()
    }
  })

  it('journals a quarantine denial instead of returning it unrecorded', async () => {
    const records: Array<{ status: string; error?: string }> = []
    const appendSpy = vi.spyOn(actionJournal, 'append').mockImplementation(async (record) => {
      records.push(record)
    })
    const canExecuteSpy = vi.spyOn(quarantineService, 'canExecute').mockReturnValue({
      allowed: false,
      reason: 'sealed by review'
    })
    try {
      const count = { n: 0 }
      const req = request(
        { name: 'test_tool', sideEffect: 'network', risk: 'high', approval: 'always' },
        count
      )
      req.ids = { ...req.ids, taskId: 'task-quarantine-journal' }
      const res = await toolExecutionGateway.execute(req)
      expect(res.isError).toBe(true)
      expect(res.content).toContain('Quarantine/Kill Switch')
      expect(count.n).toBe(0)
      expect(records).toEqual([expect.objectContaining({ status: 'denied', error: 'sealed by review' })])
    } finally {
      appendSpy.mockRestore()
      canExecuteSpy.mockRestore()
    }
  })

  it('fails closed when a version check carries no expected version', async () => {
    const result = await resourceVersionGuard.verifyVersion({ resourcePath: 'C:/nowhere/file.txt' })
    expect(result.valid).toBe(false)
    expect(result.error).toContain('No expected version was supplied')
  })
})
