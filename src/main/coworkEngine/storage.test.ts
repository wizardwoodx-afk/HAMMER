import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FileCoWorkStorage } from './storage'
import type { LedgerRecord } from './engine/events/ledger'
import type { RunRecord } from './engine/storage/ports'

const roots: string[] = []

async function storage(): Promise<{ root: string; store: FileCoWorkStorage }> {
  const root = await mkdtemp(join(tmpdir(), 'selfimpulse-cowork-store-'))
  roots.push(root)
  return { root, store: new FileCoWorkStorage(root) }
}

function run(runId: string): RunRecord {
  return {
    runId,
    goal: 'Write a note',
    workspaceRoot: '/co-work/task_1',
    principal: 'local:user',
    status: 'queued',
    mode: 'auto',
    configJson: '{}',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    endedAt: null,
    answer: null,
    failure: null,
    costUsd: 0,
    parentRunId: null
  }
}

function event(seq: number): LedgerRecord {
  return {
    id: `evt_${seq}`,
    seq,
    runId: 'run_1',
    type: 'run.started',
    at: '2026-01-01T00:00:00.000Z',
    prevHash: seq === 1 ? null : `hash_${seq - 1}`,
    hash: `hash_${seq}`,
    payload: { goal: 'Write a note' }
  }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('FileCoWorkStorage', () => {
  it('persists runs and updates their terminal fields', async () => {
    const { store } = await storage()
    await store.runs.upsert(run('run_1'))
    await store.runs.setStatus('run_1', 'completed', {
      endedAt: '2026-01-01T00:01:00.000Z',
      answer: 'Done',
      costUsd: 0.02
    })
    const record = await store.runs.get('run_1')
    expect(record?.status).toBe('completed')
    expect(record?.answer).toBe('Done')
    expect(record?.costUsd).toBe(0.02)
    expect(await store.runs.list({ workspaceRoot: '/co-work/task_1' })).toHaveLength(1)
    expect(await store.runs.list({ workspaceRoot: '/co-work/task_2' })).toHaveLength(0)
  })

  it('appends the event ledger in order and reads it back after reload', async () => {
    const { root, store } = await storage()
    const sink = store.events.sinkFor('run_1')
    await sink.write(event(1))
    await sink.write(event(2))
    expect(await sink.latestSeq()).toBe(2)
    expect(await store.events.headHash('run_1')).toBe('hash_2')

    const reloaded = new FileCoWorkStorage(root)
    const range = await reloaded.events.readRange('run_1', 1, 2)
    expect(range.map((entry) => entry.seq)).toEqual([1, 2])
    expect(range[1]?.prevHash).toBe('hash_1')
    const ledger = await readFile(join(root, 'events', 'run_1.ndjson'), 'utf8')
    expect(ledger.trim().split('\n')).toHaveLength(2)
  })

  it('keeps approval questions until they are answered', async () => {
    const { store } = await storage()
    await store.approvals.create({
      questionId: 'perm_1',
      runId: 'run_1',
      tool: 'fs.write',
      argsPreview: { path: 'note.md' },
      riskLevel: 'medium',
      consequence: 'Write a file',
      options: ['allow_once', 'deny'],
      argsJson: '{"path":"note.md"}'
    })
    expect(await store.approvals.pending('run_1')).toHaveLength(1)
    await store.approvals.resolve('perm_1', 'allow_once', '2026-01-01T00:01:00.000Z')
    expect(await store.approvals.pending('run_1')).toHaveLength(0)
    expect((await store.approvals.get('perm_1'))?.choice).toBe('allow_once')
  })

  it('writes artifact content outside the JSON index and reads it by ref', async () => {
    const { store } = await storage()
    const record = await store.artifacts.write('run_1', 's1/result', 'answer text')
    const read = await store.artifacts.read(record.ref)
    expect(read?.content).toBe('answer text')
    expect(record.bytes).toBe(Buffer.byteLength('answer text'))
    expect((await store.artifacts.listByRun('run_1'))[0]?.ref).toBe(record.ref)
  })

  it('totals budget entries per run and globally', async () => {
    const { store } = await storage()
    await store.budget.append({
      runId: 'run_1',
      at: '2026-01-01T00:00:01.000Z',
      task: 'plan',
      modelClass: 'big',
      model: 'fake',
      provider: 'zai',
      inputTokens: 10,
      cachedInputTokens: 2,
      outputTokens: 5,
      costUsd: 0.01
    })
    await store.budget.append({
      runId: 'run_2',
      at: '2026-01-01T00:00:02.000Z',
      task: 'reason',
      modelClass: 'small',
      model: 'fake',
      provider: 'zai',
      inputTokens: 4,
      cachedInputTokens: 0,
      outputTokens: 1,
      costUsd: 0.005
    })
    expect(await store.budget.totals('run_1')).toEqual({
      costUsd: 0.01,
      inputTokens: 10,
      outputTokens: 5,
      cachedInputTokens: 2
    })
    expect((await store.budget.totals()).costUsd).toBeCloseTo(0.015)
  })

  it('treats a never-written table as empty', async () => {
    const { store } = await storage()
    expect(await store.runs.list()).toEqual([])
    expect(await store.skills.list()).toEqual([])
  })

  it('refuses a corrupt table file and leaves it untouched instead of overwriting it with []', async () => {
    const { root, store } = await storage()
    const file = join(root, 'runs.json')
    const corrupt = '{"not":"a list"'
    await writeFile(file, corrupt, 'utf8')

    await expect(store.runs.list()).rejects.toThrow(/corrupt or unreadable/)
    await expect(store.runs.upsert(run('run_1'))).rejects.toThrow(/corrupt or unreadable/)
    expect(await readFile(file, 'utf8')).toBe(corrupt)
  })

  it('refuses a damaged event ledger instead of silently dropping the line', async () => {
    const { root } = await storage()
    await mkdir(join(root, 'events'), { recursive: true })
    await writeFile(
      join(root, 'events', 'run_1.ndjson'),
      `${JSON.stringify(event(1))}\nnot-json\n`,
      'utf8'
    )

    const store = new FileCoWorkStorage(root)
    await expect(store.events.readRange('run_1', 1, 10)).rejects.toThrow(/corrupt or unreadable/)
    const reloaded = new FileCoWorkStorage(root)
    await expect(reloaded.events.latestSeq('run_1')).rejects.toThrow(/corrupt or unreadable/)
  })
})
