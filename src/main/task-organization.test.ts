import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { ChatMessage, Task } from '@shared/types'

const mocks = vi.hoisted(() => {
  const paths = { root: '', tasks: '', workspaces: '', settingsFile: '', schedulesFile: '' }
  const safeStorage = {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn((value: string) => Buffer.from(`sealed:${value}`, 'utf8')),
    decryptString: vi.fn((buffer: Buffer) => buffer.toString('utf8').replace(/^sealed:/, ''))
  }
  return { paths, safeStorage }
})

vi.mock('electron', () => ({ app: { getPath: () => mocks.paths.root }, safeStorage: mocks.safeStorage }))
vi.mock('./paths', () => ({
  getPaths: () => mocks.paths,
  ensureTaskWorkspace: () => mocks.paths.workspaces,
  taskWorkspace: () => mocks.paths.workspaces
}))

import { Store } from './store'

/** Tasks are seeded on disk rather than through `createTask`, because that is
 *  the only way to give two rows an updatedAt the clock cannot tie. */
async function seedTask(id: string, at: string, patch: Partial<Task> = {}): Promise<Task> {
  const task: Task = {
    id,
    title: `Task ${id}`,
    objective: 'Write the report',
    mode: 'chat',
    status: 'done',
    permissionMode: 'manual',
    folders: [],
    messages: [],
    steps: [],
    plan: [],
    artifacts: [],
    createdAt: at,
    updatedAt: at,
    ...patch
  }
  await fs.writeFile(join(mocks.paths.tasks, `${id}.json`), JSON.stringify(task), 'utf8')
  return task
}

function turn(id: string, role: ChatMessage['role'], content: string, at: string): ChatMessage {
  return { id, role, content, createdAt: at }
}

async function openStore(): Promise<Store> {
  const store = new Store()
  await store.init()
  return store
}

const loaded = async (id: string): Promise<Task> =>
  JSON.parse(await fs.readFile(join(mocks.paths.tasks, `${id}.json`), 'utf8')) as Task

beforeEach(async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'selfimpulse-task-organization-'))
  mocks.paths.root = root
  mocks.paths.tasks = join(root, 'tasks')
  mocks.paths.workspaces = join(root, 'workspaces')
  mocks.paths.settingsFile = join(root, 'settings.json')
  mocks.paths.schedulesFile = join(root, 'schedules.json')
  await fs.mkdir(mocks.paths.tasks, { recursive: true })
  await fs.mkdir(mocks.paths.workspaces, { recursive: true })
})

afterEach(async () => {
  await fs.rm(mocks.paths.root, { recursive: true, force: true })
})

describe('pinned and archived on the rail', () => {
  it('holds a pinned task at the head, however stale it is', async () => {
    await seedTask('stale', '2026-01-01T00:00:00.000Z')
    await seedTask('fresh', '2026-02-01T00:00:00.000Z')
    const store = await openStore()
    expect(store.listTasks().map((task) => task.id)).toEqual(['fresh', 'stale'])

    await store.setPinned('stale', true)
    expect(store.listTasks().map((task) => task.id)).toEqual(['stale', 'fresh'])
    expect((await loaded('stale')).pinned).toBe(true)
  })

  it('pins without moving the task’s own clock', async () => {
    await seedTask('quiet', '2026-01-01T00:00:00.000Z')
    const store = await openStore()
    const task = await store.setPinned('quiet', true)
    expect(task?.updatedAt).toBe('2026-01-01T00:00:00.000Z')
    expect(store.listTasks()[0]?.pinned).toBe(true)

    await store.setPinned('quiet', false)
    expect((await loaded('quiet')).pinned).toBeUndefined()
  })

  it('takes an archived row out of the rail and leaves it on disk', async () => {
    await seedTask('keep', '2026-01-01T00:00:00.000Z')
    await seedTask('file', '2026-01-02T00:00:00.000Z')
    const store = await openStore()

    await store.setArchived('file', true)
    expect(store.listTasks().map((task) => task.id)).toEqual(['keep'])
    expect(store.listAllTasks().map((task) => task.id)).toContain('file')
    expect(store.getTask('file')?.archived).toBe(true)

    await store.setArchived('file', false)
    expect(store.listTasks().map((task) => task.id)).toContain('file')
  })

  it('refuses to archive work that still needs the person', async () => {
    await seedTask('working', '2026-01-01T00:00:00.000Z', { status: 'running' })
    await seedTask('waiting', '2026-01-02T00:00:00.000Z', { status: 'waiting' })
    const store = await openStore()

    await expect(store.setArchived('working', true)).rejects.toThrow(/before archiving/i)
    await expect(store.setArchived('waiting', true)).rejects.toThrow(/before archiving/i)
    expect(store.listTasks().map((task) => task.id)).toContain('working')
  })

  it('says nothing about a task that is not there', async () => {
    const store = await openStore()
    expect(await store.setPinned('absent', true)).toBeUndefined()
    expect(await store.setArchived('absent', true)).toBeUndefined()
    expect(await store.setLabels('absent', ['x'])).toBeUndefined()
    expect(await store.branchTask({ taskId: 'absent' })).toBeUndefined()
  })
})

describe('labels on the rail', () => {
  it('stores trimmed, deduplicated labels without moving the clock', async () => {
    await seedTask('tagged', '2026-01-01T00:00:00.000Z')
    const store = await openStore()
    const task = await store.setLabels('tagged', [' Research ', 'research', 'Deep work'])
    expect(task?.labels).toEqual(['Research', 'research', 'Deep work'])
    expect(task?.updatedAt).toBe('2026-01-01T00:00:00.000Z')
    expect(store.listTasks()[0]?.labels).toContain('Deep work')
  })

  it('keeps at most 20 labels and clears them when the list empties', async () => {
    await seedTask('many', '2026-01-01T00:00:00.000Z')
    const store = await openStore()
    const flood = Array.from({ length: 30 }, (_, index) => `label-${index}`)
    const task = await store.setLabels('many', flood)
    expect(task?.labels).toHaveLength(20)

    const cleared = await store.setLabels('many', [])
    expect(cleared?.labels).toBeUndefined()
    expect((await loaded('many')).labels).toBeUndefined()
  })
})

describe('branching a task server-side', () => {
  const transcript = [
    turn('m1', 'user', 'First question', '2026-01-01T00:00:00.000Z'),
    turn('m2', 'assistant', 'First answer', '2026-01-01T00:01:00.000Z'),
    turn('m3', 'user', 'Second question', '2026-01-01T00:02:00.000Z')
  ]

  it('copies the conversation up to and including the branch point', async () => {
    await seedTask('parent', '2026-01-01T00:03:00.000Z', {
      messages: transcript,
      engineSessionId: 'engine_1',
      folders: [],
      usage: { input: 1, output: 2, total: 3 }
    })
    const store = await openStore()

    const branch = await store.branchTask({ taskId: 'parent', fromMessageId: 'm2' })
    expect(branch?.messages.map((message) => message.id)).toEqual(['m1', 'm2'])
    expect(branch?.status).toBe('draft')
    expect(branch?.title).toBe('Task parent')
    /* The parent's run must not answer through the copy. */
    expect(branch?.engineSessionId).toBeUndefined()
    expect(branch?.usage).toBeUndefined()
    expect(branch?.id).not.toBe('parent')
    expect(store.getTask(branch!.id)).toBe(branch)
  })

  it('carries the whole conversation when no branch point is given', async () => {
    await seedTask('parent', '2026-01-01T00:03:00.000Z', { messages: transcript })
    const store = await openStore()
    const branch = await store.branchTask({ taskId: 'parent', title: '  Other direction  ' })
    expect(branch?.messages.map((message) => message.id)).toEqual(['m1', 'm2', 'm3'])
    expect(branch?.title).toBe('Other direction')
  })

  it('writes its own copies, so later edits to the parent cannot reach them', async () => {
    await seedTask('parent', '2026-01-01T00:03:00.000Z', { messages: transcript })
    const store = await openStore()
    const parent = store.getTask('parent')!
    const branch = (await store.branchTask({ taskId: 'parent' }))!

    expect(branch.messages[0]).not.toBe(parent.messages[0])
    parent.messages[0].content = 'Edited after the branch'
    await store.saveTask(parent)
    expect((await loaded(branch.id)).messages[0].content).toBe('First question')
  })

  it('refuses a branch point that is not in this task', async () => {
    await seedTask('parent', '2026-01-01T00:03:00.000Z', { messages: transcript })
    const store = await openStore()
    await expect(store.branchTask({ taskId: 'parent', fromMessageId: 'm9' })).rejects.toThrow(
      /Message not found/i
    )
  })
})
