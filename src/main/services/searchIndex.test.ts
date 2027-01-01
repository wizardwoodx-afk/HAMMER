/**
 * Session Search Index contract: trigram Dice scoring with exact-match
 * bonuses and the short-query substring fallback, snippet windowing,
 * upsert dedupe, idempotent removal, atomic persistence round-trip across
 * instances, lazy rebuild from the task store (titles + user/assistant
 * texts only, capped per session), corrupt-file quarantine + rebuild, and
 * empty-query behavior. Tmp-dir backed; no profile touched.
 */
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ChatMessage, Task, TaskSummary } from '@shared/types'
import {
  attachSessionIndexRefresh,
  SessionSearchIndex,
  SessionSearchIndexError,
  type SessionTaskSource
} from './searchIndex'
import type { TaskChange } from '../store'

const EMPTY_SOURCE: SessionTaskSource = {
  listTasks: () => [],
  getTask: () => undefined
}

function makeDir(): string {
  return mkdtempSync(join(tmpdir(), 'si-search-index-'))
}

function makeIndex(dir = makeDir(), taskSource: SessionTaskSource = EMPTY_SOURCE): SessionSearchIndex {
  return new SessionSearchIndex({ rootDir: dir, taskSource })
}

function message(role: ChatMessage['role'], content: string, extra?: Partial<ChatMessage>): ChatMessage {
  return { id: `${role}-${content.length}`, role, content, createdAt: '2026-01-01T00:00:00.000Z', ...extra }
}

function makeTask(id: string, title: string, messages: ChatMessage[]): Task {
  return { id, title, messages } as unknown as Task
}

function sourceFrom(tasks: Task[]): SessionTaskSource {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  return {
    listTasks: () =>
      tasks.map(
        (task) => ({ id: task.id, title: task.title } as unknown as TaskSummary)
      ),
    getTask: (id) => byId.get(id)
  }
}

describe('trigram scoring', () => {
  it('ranks exact title hits above exact body hits above trigram overlap', async () => {
    const index = makeIndex()
    await index.indexSession({
      sessionId: 's-fuzzy',
      title: 'Letter',
      texts: ['bud get together sometime']
    })
    await index.indexSession({
      sessionId: 's-body',
      title: 'Notes',
      texts: ['the budget details are inside']
    })
    await index.indexSession({
      sessionId: 's-title',
      title: 'Quarterly budget review',
      texts: ['nothing relevant here']
    })

    const hits = await index.search('budget', 10)
    expect(hits.map((hit) => hit.sessionId)).toEqual(['s-title', 's-body', 's-fuzzy'])
    expect(hits[0]?.matchedField).toBe('title')
    expect(hits[1]?.matchedField).toBe('body')
    expect(hits[2]?.matchedField).toBe('body')
    expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score)
    expect(hits[1]!.score).toBeGreaterThan(hits[2]!.score)
    // The fuzzy hit carries Dice overlap only — no exact-substring bonus.
    expect(hits[2]!.score).toBeLessThan(0.25)
  })

  it('finds nothing for a query with no trigram overlap', async () => {
    const index = makeIndex()
    await index.indexSession({ sessionId: 's1', title: 'Alpha', texts: ['quiet river stones'] })
    expect(await index.search('zebra', 10)).toEqual([])
  })

  it('breaks score ties by sessionId ascending', async () => {
    const index = makeIndex()
    await index.indexSession({ sessionId: 'b-session', title: 'Same', texts: ['identical body'] })
    await index.indexSession({ sessionId: 'a-session', title: 'Same', texts: ['identical body'] })
    const hits = await index.search('identical', 10)
    expect(hits.map((hit) => hit.sessionId)).toEqual(['a-session', 'b-session'])
    expect(hits[0]?.score).toBe(hits[1]?.score)
  })

  it('falls back to substring scoring for queries shorter than three characters', async () => {
    const index = makeIndex()
    await index.indexSession({ sessionId: 's-body', title: 'Notes', texts: ['he said so'] })
    await index.indexSession({ sessionId: 's-title', title: 'AI roadmap', texts: ['plain text'] })
    const hits = await index.search('ai', 10)
    expect(hits.map((hit) => hit.sessionId)).toEqual(['s-title', 's-body'])
    expect(hits[0]).toMatchObject({ score: 1, matchedField: 'title' })
    expect(hits[1]).toMatchObject({ score: 0.7, matchedField: 'body' })
  })

  it('respects the limit', async () => {
    const index = makeIndex()
    for (const id of ['s1', 's2', 's3']) {
      await index.indexSession({ sessionId: id, title: 'Apple', texts: ['apple'] })
    }
    expect(await index.search('apple', 2)).toHaveLength(2)
    expect(await index.search('apple', 0)).toEqual([])
  })
})

describe('snippets', () => {
  it('windows around the match with ellipses and the 200-char cap', async () => {
    const index = makeIndex()
    const long = `${'alpha '.repeat(30)}needle phrase here${' omega'.repeat(30)}`
    await index.indexSession({ sessionId: 's1', title: 'Long', texts: [long] })
    const hits = await index.search('needle phrase', 5)
    expect(hits).toHaveLength(1)
    expect(hits[0]?.snippet).toContain('needle phrase')
    expect(hits[0]?.snippet.startsWith('…')).toBe(true)
    expect(hits[0]?.snippet.endsWith('…')).toBe(true)
    expect(hits[0]?.snippet.length).toBeLessThanOrEqual(200)
  })

  it('uses the start of the body for a title-only match', async () => {
    const index = makeIndex()
    await index.indexSession({ sessionId: 's1', title: 'Zebra facts', texts: ['first body words'] })
    const hits = await index.search('zebra', 5)
    expect(hits[0]?.matchedField).toBe('title')
    expect(hits[0]?.snippet).toContain('first body words')
  })
})

describe('indexing, dedupe and removal', () => {
  it('upserts: re-indexing a session replaces its old terms and stays one hit', async () => {
    const index = makeIndex()
    await index.indexSession({ sessionId: 's1', title: 'Fruit', texts: ['apple orchard'] })
    expect(await index.search('apple', 10)).toHaveLength(1)

    await index.indexSession({ sessionId: 's1', title: 'Fruit', texts: ['banana grove', 'banana again'] })
    expect(await index.search('apple', 10)).toEqual([])
    const banana = await index.search('banana', 10)
    expect(banana).toHaveLength(1)
    expect(banana[0]?.sessionId).toBe('s1')
  })

  it('removeSession drops the hit and is idempotent', async () => {
    const index = makeIndex()
    await index.indexSession({ sessionId: 's1', title: 'Apple', texts: ['apple'] })
    await index.indexSession({ sessionId: 's2', title: 'Apple', texts: ['apple'] })
    await index.removeSession('s1')
    expect((await index.search('apple', 10)).map((hit) => hit.sessionId)).toEqual(['s2'])
    await expect(index.removeSession('s1')).resolves.toBeUndefined()
    await expect(index.removeSession('never-indexed')).resolves.toBeUndefined()
    expect((await index.search('apple', 10)).map((hit) => hit.sessionId)).toEqual(['s2'])
  })

  it('caps texts per session: later texts beyond the cap are not indexed', async () => {
    const index = makeIndex()
    const texts = ['common ground', ...Array.from({ length: 203 }, (_, i) => `filler ${i}`), 'zebraunique']
    await index.indexSession({ sessionId: 's1', title: 'Cap', texts })
    expect(await index.search('common', 10)).toHaveLength(1)
    expect(await index.search('zebraunique', 10)).toEqual([])
  })
})

describe('persistence', () => {
  it('round-trips across instances on the same root', async () => {
    const dir = makeDir()
    const first = makeIndex(dir)
    await first.indexSession({
      sessionId: 's1',
      title: 'Persisted',
      texts: ['searchable transcript words']
    })

    const envelope = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as {
      version: number
      count: number
      sessions: Array<{ sessionId: string }>
    }
    expect(envelope.version).toBe(1)
    expect(envelope.count).toBe(1)
    expect(envelope.sessions.map((session) => session.sessionId)).toEqual(['s1'])

    const second = makeIndex(dir)
    const hits = await second.search('searchable', 10)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ sessionId: 's1', title: 'Persisted', matchedField: 'body' })
  })

  it('quarantines a corrupt index file and rebuilds from the task store', async () => {
    const dir = makeDir()
    writeFileSync(join(dir, 'index.json'), 'this is not json')
    const task = makeTask('t1', 'Alpha', [message('user', 'zebra stripes in the wild')])
    const index = makeIndex(dir, sourceFrom([task]))

    const hits = await index.search('zebra', 10)
    expect(hits.map((hit) => hit.sessionId)).toEqual(['t1'])
    expect(readdirSync(dir).some((name) => name.startsWith('index.json.corrupt-'))).toBe(true)
    // The rebuild persisted a fresh, valid envelope.
    const envelope = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as { count: number }
    expect(envelope.count).toBe(1)
  })
})

describe('lazy rebuild from the task store', () => {
  it('indexes titles plus user/assistant texts only, and persists the rebuild', async () => {
    const dir = makeDir()
    const task = makeTask('t1', 'Safari planning', [
      message('user', 'hello zebra world'),
      message('assistant', 'an assistant reply about zebras'),
      // Rare-letter tokens: zero trigram overlap with the indexed texts, so
      // a hit could only mean the excluded role leaked into the index.
      message('system', 'zxqvkj'),
      message('tool', 'qwkjzx'),
      message('user', 'vjqxzk', { hidden: true })
    ])
    const index = makeIndex(dir, sourceFrom([task]))

    expect((await index.search('zebra', 10)).map((hit) => hit.sessionId)).toEqual(['t1'])
    expect((await index.search('safari', 10))[0]?.matchedField).toBe('title')
    expect(await index.search('zxqvkj', 10)).toEqual([])
    expect(await index.search('qwkjzx', 10)).toEqual([])
    expect(await index.search('vjqxzk', 10)).toEqual([])

    // The rebuild was persisted: a fresh instance over an empty store finds it.
    const second = makeIndex(dir)
    expect((await second.search('zebra', 10)).map((hit) => hit.sessionId)).toEqual(['t1'])
  })
})

describe('empty query and validation', () => {
  it('returns no hits for an empty or blank query', async () => {
    const index = makeIndex()
    await index.indexSession({ sessionId: 's1', title: 'Alpha', texts: ['bravo'] })
    expect(await index.search('', 10)).toEqual([])
    expect(await index.search('   ', 10)).toEqual([])
  })

  it('rejects invalid limits and malformed index input', async () => {
    const index = makeIndex()
    await expect(index.search('alpha', 1.5)).rejects.toBeInstanceOf(SessionSearchIndexError)
    await expect(index.search('alpha', -1)).rejects.toBeInstanceOf(SessionSearchIndexError)
    await expect(
      index.indexSession({ sessionId: 's1', title: 'Alpha', texts: ['ok', 42 as unknown as string] })
    ).rejects.toBeInstanceOf(SessionSearchIndexError)
    await expect(
      index.indexSession({ sessionId: '', title: 'Alpha', texts: [] })
    ).rejects.toBeInstanceOf(SessionSearchIndexError)
  })
})

describe('task-change refresh wiring', () => {
  async function until(check: () => Promise<boolean>): Promise<void> {
    for (let i = 0; i < 200; i += 1) {
      if (await check()) return
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error('condition not reached')
  }

  it('upserts saved sessions, drops deleted ones and coalesces a burst', async () => {
    const dir = makeDir()
    const tasks = new Map<string, Task>()
    const source: SessionTaskSource = {
      listTasks: () => [],
      getTask: (id) => tasks.get(id)
    }
    const index = new SessionSearchIndex({ rootDir: dir, taskSource: source })
    let listener: ((change: TaskChange) => void) | null = null
    const detach = attachSessionIndexRefresh({
      index,
      source,
      subscribe: (l) => {
        listener = l
        return () => {
          listener = null
        }
      },
      debounceMs: 5
    })

    tasks.set('t1', makeTask('t1', 'Alpha', [message('user', 'zebra stripes in the wild')]))
    // A streaming turn saves t1 many times; one debounced flush handles them.
    listener!({ type: 'saved', taskId: 't1' })
    listener!({ type: 'saved', taskId: 't1' })
    // A save for a task that no longer exists must not resurrect an entry.
    listener!({ type: 'saved', taskId: 't2' })
    await until(async () => (await index.search('zebra', 10)).length === 1)
    expect((await index.search('zebra', 10)).map((hit) => hit.sessionId)).toEqual(['t1'])

    tasks.delete('t1')
    listener!({ type: 'deleted', taskId: 't1' })
    await until(async () => (await index.search('zebra', 10)).length === 0)

    detach()
    expect(listener).toBeNull()
  })
})
