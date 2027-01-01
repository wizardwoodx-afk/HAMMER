/**
 * Proves the T1 tier of the risk table is wired to the app's own undo trail:
 * an agent turn that writes a file can be put back, not merely deleted from the
 * conversation.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { defineTool, type ToolContext } from './types'
import type { Task } from '@shared/types'

const store = vi.hoisted(() => `${process.env.TEMP || process.env.TMP || '/tmp'}/undo-tier-${process.pid}`)

vi.mock('../../paths', () => ({
  getPaths: () => ({ snapshots: store, root: store }),
  taskWorkspace: (id: string) => `${store}/ws/${id}`,
  ensureTaskWorkspace: (id: string) => `${store}/ws/${id}`
}))

import { list, revert } from '../../services/snapshots'

let workspace: string
let task: Task

function contextFor(file: string): ToolContext {
  return {
    task,
    workspace: file,
    roots: [workspace],
    allowShell: false,
    callId: 'call-1',
    addArtifact: async () => null,
    setBrowser: () => undefined,
    setPlan: () => undefined,
    toast: () => undefined
  }
}

const writer = defineTool({
  name: 'write_file',
  title: 'Write a file',
  description: 'test seam',
  schema: z.object({ path: z.string(), content: z.string() }),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args, ctx) => {
    const target = isAbsolute(args.path) ? args.path : join(ctx.workspace, args.path)
    await mkdir(target.split(/[\\/]/).slice(0, -1).join('/'), { recursive: true }).catch(() => undefined)
    await writeFile(target, args.content, 'utf8')
    return { content: `wrote ${target}` }
  }
})

const reader = defineTool({
  name: 'read_file',
  title: 'Read a file',
  description: 'test seam',
  schema: z.object({ path: z.string() }),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async (args) => ({ content: await readFile(args.path, 'utf8') })
})

const deleter = defineTool({
  name: 'delete_path',
  title: 'Delete a file',
  description: 'test seam',
  schema: z.object({ path: z.string() }),
  sideEffect: 'write',
  risk: 'high',
  approval: 'always',
  execute: async (args) => ({ content: `deleted ${args.path}` })
})

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'undo-workspace-'))
  await rm(store, { recursive: true, force: true }).catch(() => undefined)
  task = {
    id: 'task-undo-tier',
    title: 'undo tier',
    objective: '',
    mode: 'cowork',
    status: 'running',
    permissionMode: 'auto',
    folders: [],
    messages: [],
    steps: [],
    plan: [],
    artifacts: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  } as Task
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
  await rm(store, { recursive: true, force: true }).catch(() => undefined)
})

describe('T1 reversible writes capture an undo snapshot before they run', () => {
  it('saves the original, then writes', async () => {
    const target = join(workspace, 'notes.md')
    await writeFile(target, 'the version that was there first', 'utf8')

    const result = await writer.execute({ path: target, content: 'what the agent wanted' }, contextFor(workspace))
    expect(result.content).toContain('wrote')
    expect(await readFile(target, 'utf8')).toBe('what the agent wanted')

    const trail = await list(task.id)
    expect(trail.map((entry) => entry.path)).toContain(target)
    expect(trail.find((entry) => entry.path === target)?.before, 'the original was stored by content').toBeTruthy()
  })

  it('and undoing the turn really puts the file back', async () => {
    const target = join(workspace, 'notes.md')
    await writeFile(target, 'the version that was there first', 'utf8')
    await writer.execute({ path: target, content: 'what the agent wanted' }, contextFor(workspace))

    const outcome = await revert(task.id)
    expect(outcome.restored).toContain(target)
    expect(await readFile(target, 'utf8')).toBe('the version that was there first')
    expect(outcome.left).toEqual([])
  })

  it('records a created file as missing, so undo removes what the turn made', async () => {
    const target = join(workspace, 'brand-new.md')
    await writer.execute({ path: target, content: 'created by the agent' }, contextFor(workspace))
    expect(await readFile(target, 'utf8')).toBe('created by the agent')

    const outcome = await revert(task.id)
    expect(outcome.removed).toContain(target)
    await expect(readFile(target, 'utf8')).rejects.toThrow()
  })

  it('resolves a relative path against the workspace it was granted', async () => {
    const trail = await list(task.id)
    expect(trail).toEqual([])
    await writer.execute({ path: 'sub/relative.md', content: 'x' }, contextFor(workspace))
    const entries = await list(task.id)
    expect(entries.map((entry) => entry.path)).toContain(join(workspace, 'sub/relative.md'))
  })

  it('captures nothing for a T0 read', async () => {
    const target = join(workspace, 'notes.md')
    await writeFile(target, 'quiet content', 'utf8')
    await reader.execute({ path: target }, contextFor(workspace))
    expect(await list(task.id)).toEqual([])
  })

  it('captures nothing for a T3 delete, which is why a person is asked first', async () => {
    const target = join(workspace, 'notes.md')
    await writeFile(target, 'quiet content', 'utf8')
    await deleter.execute({ path: target }, contextFor(workspace))
    /* The tier table says T3 owes a preview and an approval, not a snapshot: the
     * app cannot promise a delete back. */
    expect(await list(task.id)).toEqual([])
  })
})
