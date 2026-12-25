/**
 * The other half of the T1 promise: when a reversible change cannot be
 * snapshotted, the app says so instead of quietly losing the undo.
 *
 * The snapshot module is mocked here so the failure is the one under test
 * rather than a machine-dependent accident.
 */
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

const guardResult = vi.hoisted(() => ({ guarded: false, reason: 'the original could not be stored (disk full)' }))

vi.mock('../../services/snapshots', () => ({
  guard: vi.fn(async () => guardResult)
}))

vi.mock('../../paths', () => ({
  getPaths: () => ({ snapshots: '/tmp/undo-log', root: '/tmp/undo-log' })
}))

import { defineTool, type ToolContext } from './types'
import type { Task } from '@shared/types'

const writer = defineTool({
  name: 'write_file',
  title: 'Write a file',
  description: 'test seam',
  schema: z.object({ path: z.string(), content: z.string() }),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => ({ content: `wrote ${args.path}` })
})

function context(): ToolContext {
  return {
    task: { id: 'task-undo-log', mode: 'cowork', permissionMode: 'auto', messages: [] } as unknown as Task,
    workspace: 'C:/workspace',
    roots: ['C:/workspace'],
    allowShell: false,
    callId: 'call-1',
    addArtifact: async () => null,
    setBrowser: () => undefined,
    setPlan: () => undefined,
    toast: () => undefined
  }
}

describe('a reversible change that cannot be snapshotted', () => {
  it('says out loud that the change cannot be put back, and still writes', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const result = await writer.execute(
      { path: 'C:/workspace/notes.md', content: 'x' },
      context()
    )
    const lines = warn.mock.calls.map((call) => String(call[0]))
    warn.mockRestore()
    expect(result.content).toContain('wrote')
    expect(lines.some((line) => line.includes('[undo]') && line.includes('the original could not be stored'))).toBe(
      true
    )
  })
})
