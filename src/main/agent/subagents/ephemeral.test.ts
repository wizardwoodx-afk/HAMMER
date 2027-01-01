import { describe, expect, it, vi } from 'vitest'
import type { RuntimeAuditEvent } from '@shared/audit'
import {
  EphemeralSubagentError,
  EphemeralSubagentManager,
  resolveEphemeralTools
} from './ephemeral'
import { Schemas, validateIpc } from '../../ipcValidate'

function createAuditSpy() {
  const events: RuntimeAuditEvent[] = []
  return {
    events,
    writer: {
      record: vi.fn(async (event: RuntimeAuditEvent) => {
        events.push(event)
      })
    }
  }
}

describe('resolveEphemeralTools', () => {
  it('allows read-only tools permitted by the engine and denies mutating/shell/GUI tools', () => {
    const scope = resolveEphemeralTools('work', [
      'read_file',
      'search_files',
      'write_file',
      'delete_path',
      'run_command',
      'rook_gui_actuate',
      'browser_open'
    ])

    expect(scope.allowedTools).toEqual(['read_file', 'search_files'])
    expect(scope.deniedTools).toEqual([
      'write_file',
      'delete_path',
      'run_command',
      'rook_gui_actuate',
      'browser_open'
    ])
  })

  it('defaults to read-only allowlist when no requestedTools are passed', () => {
    const personal = resolveEphemeralTools('personal')
    const work = resolveEphemeralTools('work')

    expect(personal.allowedTools).not.toContain('run_command')
    expect(personal.allowedTools).not.toContain('write_file')
    expect(work.allowedTools).not.toContain('run_command')
    expect(work.allowedTools).not.toContain('write_file')
  })
})

describe('EphemeralSubagentManager', () => {
  it('runs full lifecycle (spawned -> running -> completed -> disposed) for all trigger kinds', async () => {
    const audit = createAuditSpy()
    const stages: string[] = []
    const manager = new EphemeralSubagentManager({ audit: audit.writer })
    const unsubscribe = manager.onLifecycle((note) => {
      stages.push(note.event.stage)
    })

    for (const triggerKind of ['schedule', 'file', 'webhook', 'delegation'] as const) {
      const run = await manager.trigger({
        triggerKind,
        triggerSource: `test-${triggerKind}`,
        instruction: `Inspect ${triggerKind} payload`,
        engineId: 'personal',
        role: 'analyze'
      })

      expect(run.triggerKind).toBe(triggerKind)
      expect(run.engineId).toBe('personal')
      expect(run.status).toBe('disposed')
      expect(run.disposed).toBe(true)
      expect(run.disposedAt).toBeTruthy()
      expect(run.summary).toContain(triggerKind)
      expect(run.lifecycle.map((e) => e.stage)).toEqual([
        'spawned',
        'running',
        'completed',
        'disposed'
      ])
    }

    unsubscribe()
    expect(stages.length).toBe(16)
    expect(manager.activeCount).toBe(0)
    await vi.waitFor(() => {
      expect(audit.events.length).toBe(4)
    })
    expect(audit.events.every((e) => e.action === 'ephemeral_subagent.completed')).toBe(true)
  })

  it('binds immutably to the parent engine and refuses cross-engine overrides', async () => {
    const audit = createAuditSpy()
    const manager = new EphemeralSubagentManager({
      audit: audit.writer,
      resolveParentEngine: ({ parentTaskId }) =>
        parentTaskId === 'task-work-1' ? 'work' : undefined
    })

    const okRun = await manager.trigger({
      triggerKind: 'delegation',
      triggerSource: 'parent-task',
      instruction: 'Check workspace summary',
      parentTaskId: 'task-work-1'
    })
    expect(okRun.engineId).toBe('work')

    await expect(
      manager.trigger({
        triggerKind: 'delegation',
        triggerSource: 'parent-task',
        instruction: 'Try switching engine to personal',
        parentTaskId: 'task-work-1',
        engineId: 'personal'
      })
    ).rejects.toMatchObject({
      name: 'EphemeralSubagentError',
      code: 'ephemeral/engine_immutable'
    })
  })

  it('enforces concurrency cap and records a denied audit entry', async () => {
    const audit = createAuditSpy()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    const manager = new EphemeralSubagentManager({
      maxConcurrency: 1,
      audit: audit.writer,
      executor: async () => {
        await gate
        return { summary: 'done' }
      }
    })

    const first = manager.trigger({
      triggerKind: 'schedule',
      triggerSource: 'cron-1',
      instruction: 'Wait on gate',
      ttlMs: 5_000
    })

    await vi.waitFor(() => {
      expect(manager.activeCount).toBe(1)
    })

    await expect(
      manager.trigger({
        triggerKind: 'webhook',
        triggerSource: 'hook-2',
        instruction: 'Should be rejected'
      })
    ).rejects.toMatchObject({
      code: 'ephemeral/concurrency_limit'
    })

    expect(audit.events.some((e) => e.action === 'ephemeral_subagent.rejected' && e.outcome === 'denied')).toBe(
      true
    )

    release()
    const settled = await first
    expect(settled.disposed).toBe(true)
    expect(manager.activeCount).toBe(0)
  })

  it('times out runs exceeding TTL, aborts signal, clears scratch, and disposes', async () => {
    const audit = createAuditSpy()
    let capturedScratch: Map<string, unknown> | undefined
    let aborted = false

    const manager = new EphemeralSubagentManager({
      audit: audit.writer,
      executor: async ({ signal, scratch }) => {
        capturedScratch = scratch
        scratch.set('temp', 'secret-value')
        return await new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted = true
            reject(new Error('aborted by ttl'))
          })
        })
      }
    })

    const run = await manager.trigger({
      triggerKind: 'file',
      triggerSource: 'watcher',
      instruction: 'Simulate hang',
      ttlMs: 250
    })

    expect(aborted).toBe(true)
    expect(run.errorCode).toBe('ephemeral/timed_out')
    expect(run.disposed).toBe(true)
    expect(run.lifecycle.map((e) => e.stage)).toEqual([
      'spawned',
      'running',
      'timed_out',
      'disposed'
    ])
    expect(capturedScratch?.size).toBe(0)
    expect(manager.activeCount).toBe(0)
  })

  it('cancels an active run cleanly and marks it disposed', async () => {
    const audit = createAuditSpy()
    const manager = new EphemeralSubagentManager({
      audit: audit.writer,
      executor: async ({ signal }) =>
        await new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('cancelled')))
        })
    })

    const pending = manager.trigger({
      triggerKind: 'webhook',
      triggerSource: 'slack',
      instruction: 'Long running check',
      ttlMs: 5_000
    })

    await vi.waitFor(() => {
      expect(manager.activeCount).toBe(1)
    })

    const activeId = manager.list().runs[0].id
    expect(manager.cancel(activeId)).toBe(true)
    expect(manager.cancel('non-existent')).toBe(false)

    const run = await pending
    expect(run.errorCode).toBe('ephemeral/cancelled')
    expect(run.disposed).toBe(true)
    expect(run.lifecycle.map((e) => e.stage)).toEqual([
      'spawned',
      'running',
      'cancelled',
      'disposed'
    ])
    expect(manager.activeCount).toBe(0)
  })

  it('fails closed on executor errors and redacts tokens in error text', async () => {
    const audit = createAuditSpy()
    const manager = new EphemeralSubagentManager({
      audit: audit.writer,
      executor: async () => {
        throw new Error('Upstream failed with sk-1234567890abcdef and Bearer secret_token_xyz')
      }
    })

    const run = await manager.trigger({
      triggerKind: 'webhook',
      triggerSource: 'github',
      instruction: 'Check PR'
    })

    expect(run.errorCode).toBe('ephemeral/execution_failed')
    expect(run.error).not.toContain('sk-1234567890abcdef')
    expect(run.error).not.toContain('secret_token_xyz')
    expect(run.error).toContain('[redacted-token]')
    expect(run.error).toContain('[redacted]')
    expect(run.disposed).toBe(true)
  })

  it('rejects invalid input and invalid TTL before spawning', async () => {
    const manager = new EphemeralSubagentManager()

    await expect(
      manager.trigger({
        triggerKind: 'schedule',
        triggerSource: '   ',
        instruction: 'Valid instruction'
      })
    ).rejects.toBeInstanceOf(EphemeralSubagentError)

    await expect(
      manager.trigger({
        triggerKind: 'schedule',
        triggerSource: 'cron',
        instruction: 'Valid instruction',
        ttlMs: 10
      })
    ).rejects.toMatchObject({ code: 'ephemeral/ttl_invalid' })
  })

  it('filters list() by engineId and triggerKind', async () => {
    const manager = new EphemeralSubagentManager({ audit: createAuditSpy().writer })

    await manager.trigger({
      triggerKind: 'schedule',
      triggerSource: 's1',
      instruction: 'i1',
      engineId: 'personal'
    })
    await manager.trigger({
      triggerKind: 'file',
      triggerSource: 'f1',
      instruction: 'i2',
      engineId: 'work'
    })

    const workOnly = manager.list({ engineId: 'work' })
    expect(workOnly.runs).toHaveLength(1)
    expect(workOnly.runs[0].triggerKind).toBe('file')

    const scheduleOnly = manager.list({ triggerKind: 'schedule' })
    expect(scheduleOnly.runs).toHaveLength(1)
    expect(scheduleOnly.runs[0].engineId).toBe('personal')
  })

  it('validates ephemeral IPC payloads strictly with Zod', () => {
    expect(validateIpc(Schemas.ephemeralSubagentsList, undefined, 'ephemeralSubagentsList')).toBeUndefined()
    expect(
      validateIpc(
        Schemas.ephemeralSubagentsList,
        { engineId: 'work', triggerKind: 'file', limit: 10 },
        'ephemeralSubagentsList'
      )
    ).toEqual({ engineId: 'work', triggerKind: 'file', limit: 10 })

    expect(
      validateIpc(
        Schemas.ephemeralSubagentTrigger,
        {
          triggerKind: 'webhook',
          triggerSource: 'test-hook',
          instruction: 'Inspect event',
          engineId: 'personal',
          ttlMs: 5000
        },
        'ephemeralSubagentTrigger'
      )
    ).toMatchObject({ triggerKind: 'webhook', engineId: 'personal' })

    expect(() =>
      validateIpc(
        Schemas.ephemeralSubagentTrigger,
        {
          triggerKind: 'webhook',
          triggerSource: 'test-hook',
          instruction: 'Inspect event',
          unexpectedKey: 'nope'
        },
        'ephemeralSubagentTrigger'
      )
    ).toThrow(/Invalid ephemeralSubagentTrigger input/)
  })
})
