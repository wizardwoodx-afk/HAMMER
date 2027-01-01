import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SubagentRun } from '@shared/types'
import {
  FileSubagentRunStore,
  MemorySubagentRunStore,
  parseStoredRun,
  runFileName
} from './runStore'

function makeRun(id: string, overrides: Partial<SubagentRun> = {}): SubagentRun {
  return {
    id,
    taskId: 'task-a',
    role: 'research',
    instruction: `instruction ${id}`,
    status: 'completed',
    startedAt: '2026-12-09T10:00:00.000Z',
    endedAt: '2026-12-09T10:01:00.000Z',
    result: { summary: `summary ${id}`, findings: ['one'] },
    ...overrides
  }
}

describe('parseStoredRun', () => {
  it('accepts a well-formed record and normalizes optional fields', () => {
    const run = makeRun('r1', {
      turns: [{ role: 'user', content: 'go', at: '2026-12-09T10:00:00.000Z' }],
      permissions: {
        permissionMode: 'manual',
        categories: ['read'],
        grantedTools: ['read_file'],
        inheritedGrants: [{ tool: 'read_file', folder: 'C:/work' }],
        folders: ['C:/work'],
        withheldCategories: ['shell']
      }
    })
    expect(parseStoredRun(JSON.parse(JSON.stringify(run)))).toEqual(run)
  })

  it('refuses records without a real run identity', () => {
    expect(parseStoredRun(undefined)).toBeUndefined()
    expect(parseStoredRun('not a run')).toBeUndefined()
    expect(parseStoredRun({ ...makeRun('r1'), id: '' })).toBeUndefined()
    expect(parseStoredRun({ ...makeRun('r1'), taskId: '' })).toBeUndefined()
    expect(parseStoredRun({ ...makeRun('r1'), role: 'planner' })).toBeUndefined()
    expect(parseStoredRun({ ...makeRun('r1'), status: 'queued' })).toBeUndefined()
    expect(parseStoredRun({ ...makeRun('r1'), startedAt: undefined })).toBeUndefined()
  })

  it('drops malformed turns and keeps only typed report fields', () => {
    const parsed = parseStoredRun({
      ...makeRun('r1'),
      result: { summary: 's', findings: ['ok', 42], artifacts: ['a', 7] },
      turns: [
        { role: 'user', content: 'keep', at: 't' },
        { role: 'system', content: 'drop', at: 't' },
        { role: 'assistant', content: 42, at: 't' }
      ],
      permissions: { permissionMode: 'root' }
    })
    expect(parsed?.result).toEqual({ summary: 's', findings: ['ok'], artifacts: ['a'] })
    expect(parsed?.turns).toEqual([{ role: 'user', content: 'keep', at: 't' }])
    expect(parsed?.permissions).toBeUndefined()
  })

  it('sanitizes ids before they become file names', () => {
    expect(runFileName('subagent_abc-123')).toBe('subagent_abc-123.json')
    expect(runFileName('../../evil id')).toBe('______evil_id.json')
  })
})

describe('FileSubagentRunStore', () => {
  let dir: string
  let store: FileSubagentRunStore

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'subagent-runs-'))
    store = new FileSubagentRunStore(dir)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('round-trips one run by id, including its own turns', async () => {
    const run = makeRun('r1', {
      turns: [
        { role: 'user', content: 'first', at: 't1' },
        { role: 'assistant', content: 'report', at: 't2' }
      ]
    })
    await store.save(run)
    await expect(store.load('r1')).resolves.toEqual(run)
    await expect(store.load('missing')).resolves.toBeUndefined()
  })

  it('lists runs by task in start order and filters by task', async () => {
    await store.save(makeRun('b', { taskId: 'task-b', startedAt: '2026-12-09T11:00:00.000Z' }))
    await store.save(makeRun('a1', { startedAt: '2026-12-09T09:00:00.000Z' }))
    await store.save(makeRun('a2', { startedAt: '2026-12-09T10:00:00.000Z' }))
    expect((await store.list()).map((run) => run.id)).toEqual(['a1', 'a2', 'b'])
    expect((await store.list('task-a')).map((run) => run.id)).toEqual(['a1', 'a2'])
    expect(await store.list('task-a')).not.toBe(await store.list('task-a'))
  })

  it('removes one run and every run of a task', async () => {
    await store.save(makeRun('a1'))
    await store.save(makeRun('a2'))
    await store.save(makeRun('b1', { taskId: 'task-b' }))
    await store.remove('a1')
    expect(await store.load('a1')).toBeUndefined()
    await store.removeForTask('task-a')
    expect(await store.list('task-a')).toEqual([])
    expect((await store.list('task-b')).map((run) => run.id)).toEqual(['b1'])
  })

  it('ignores a corrupt file instead of failing the whole listing', async () => {
    await store.save(makeRun('good'))
    writeFileSync(join(dir, 'broken.json'), '{ not json')
    expect((await store.list()).map((run) => run.id)).toEqual(['good'])
  })

  it('treats a missing directory as empty', async () => {
    const missing = new FileSubagentRunStore(join(dir, 'never-created'))
    await expect(missing.list()).resolves.toEqual([])
    await expect(missing.load('x')).resolves.toBeUndefined()
  })
})

describe('MemorySubagentRunStore', () => {
  it('holds the same contract without a disk and hands out copies', async () => {
    const store = new MemorySubagentRunStore()
    await store.save(makeRun('r1'))
    const loaded = await store.load('r1')
    expect(loaded?.instruction).toBe('instruction r1')
    loaded!.status = 'failed'
    expect((await store.load('r1'))?.status).toBe('completed')
    await store.remove('r1')
    expect(await store.load('r1')).toBeUndefined()
  })
})
