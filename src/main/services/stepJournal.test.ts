/**
 * Durable Step Journal contract: begin/complete chaining, idempotency
 * replay (a completed key returns 'skipped' without re-appending),
 * fail path, hash-chain verification and tamper detection at the right
 * seq, result truncation, prune re-chaining, and stable key/input
 * hashing. Tmp-dir backed; no profile touched.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  StepJournal,
  hashStepInput,
  stepIdempotencyKey,
  type StepRecord
} from './stepJournal'

function makeJournal(opts?: { maxResultBytes?: number }): {
  journal: StepJournal
  dir: string
  fileFor: (taskId: string) => string
} {
  const dir = mkdtempSync(join(tmpdir(), 'si-step-journal-'))
  return {
    journal: new StepJournal({ rootDir: dir, ...opts }),
    dir,
    fileFor: (taskId) => join(dir, 'step-journal', `${taskId}.jsonl`)
  }
}

describe('begin / complete / lookup replay', () => {
  it('chains started then completed, and a replayed key returns skipped without re-appending', async () => {
    const { journal } = makeJournal()
    const key = stepIdempotencyKey(['task-1', 'search', 'hello'])

    const started = await journal.begin('task-1', 'run-1', 'step-1', 'tool', 'search', {
      idempotencyKey: key,
      input: { q: 'hello' }
    })
    expect(started).toMatchObject({
      seq: 1,
      status: 'started',
      kind: 'tool',
      name: 'search',
      prevHash: '',
      inputHash: hashStepInput({ q: 'hello' })
    })
    expect(started.hash).toMatch(/^[0-9a-f]{64}$/)

    const completed = await journal.complete('task-1', 'run-1', 'step-1', { answer: 42 })
    expect(completed).toMatchObject({
      seq: 2,
      status: 'completed',
      kind: 'tool',
      name: 'search',
      idempotencyKey: key,
      prevHash: started.hash,
      result: { answer: 42 }
    })
    expect(completed.endedAt).toBeTruthy()

    const found = await journal.lookup('task-1', key)
    expect(found?.hash).toBe(completed.hash)
    expect(found?.status).toBe('completed')

    // Replay: same key in a later run — no new line, status flipped to skipped.
    const replay = await journal.begin('task-1', 'run-2', 'step-1', 'tool', 'search', {
      idempotencyKey: key
    })
    expect(replay.status).toBe('skipped')
    expect(replay.hash).toBe(completed.hash)
    expect(replay.seq).toBe(completed.seq)

    const listed = await journal.list('task-1')
    expect(listed).toHaveLength(2)
    // The stored completed record is untouched by the replay view.
    expect(listed[1]?.status).toBe('completed')
    await expect(journal.verifyChain('task-1')).resolves.toEqual({ ok: true, count: 2 })
  })

  it('lookup misses unknown keys and non-completed records', async () => {
    const { journal } = makeJournal()
    const key = stepIdempotencyKey(['x'])
    await journal.begin('task-2', 'run-1', 'step-1', 'model', 'think', { idempotencyKey: key })
    await expect(journal.lookup('task-2', key)).resolves.toBeNull()
    await expect(journal.lookup('task-2', 'nope')).resolves.toBeNull()
    await expect(journal.lookup('missing-task', key)).resolves.toBeNull()
    await expect(journal.list('missing-task')).resolves.toEqual([])
  })
})

describe('fail path', () => {
  it('appends a failed record inheriting the started record, and lookup stays completed-only', async () => {
    const { journal } = makeJournal()
    const key = stepIdempotencyKey(['task-3', 'boom'])
    await journal.begin('task-3', 'run-1', 'step-1', 'tool', 'explode', { idempotencyKey: key })
    const failed = await journal.fail('task-3', 'run-1', 'step-1', new Error('kaboom'))
    expect(failed).toMatchObject({
      seq: 2,
      status: 'failed',
      kind: 'tool',
      name: 'explode',
      idempotencyKey: key,
      error: 'kaboom'
    })
    expect(failed.endedAt).toBeTruthy()
    await expect(journal.lookup('task-3', key)).resolves.toBeNull()

    // A failed key does not block a retry: begin appends a fresh started record.
    const retry = await journal.begin('task-3', 'run-2', 'step-1', 'tool', 'explode', {
      idempotencyKey: key
    })
    expect(retry.status).toBe('started')
    expect(retry.seq).toBe(3)
    await expect(journal.verifyChain('task-3')).resolves.toEqual({ ok: true, count: 3 })
  })

  it('complete/fail for an unknown stepId still append, with startedAt === endedAt', async () => {
    const { journal } = makeJournal()
    const done = await journal.complete('task-4', 'run-1', 'ghost', { v: 1 })
    expect(done).toMatchObject({ seq: 1, status: 'completed', kind: 'note', name: 'ghost' })
    expect(done.startedAt).toBe(done.endedAt)

    const failed = await journal.fail('task-4', 'run-1', 'ghost-2', 'nope')
    expect(failed).toMatchObject({ seq: 2, status: 'failed', error: 'nope' })
    expect(failed.startedAt).toBe(failed.endedAt)
  })
})

describe('hash chain', () => {
  it('verifies a clean chain and pinpoints a tampered line at its seq', async () => {
    const { journal, fileFor } = makeJournal()
    await journal.begin('task-5', 'run-1', 'step-1', 'tool', 'search')
    await journal.complete('task-5', 'run-1', 'step-1', { answer: 42 })
    await journal.begin('task-5', 'run-1', 'step-2', 'note', 'later')
    await expect(journal.verifyChain('task-5')).resolves.toEqual({ ok: true, count: 3 })

    // Tamper line 2 without fixing its hash.
    const file = fileFor('task-5')
    const lines = readFileSync(file, 'utf8').trim().split('\n')
    const tampered = JSON.parse(lines[1]!) as StepRecord
    tampered.result = { answer: 999 }
    lines[1] = JSON.stringify(tampered)
    writeFileSync(file, `${lines.join('\n')}\n`)

    await expect(journal.verifyChain('task-5')).resolves.toEqual({
      ok: false,
      brokenAt: 2,
      count: 3
    })
  })

  it('reports an empty chain for a missing file', async () => {
    const { journal } = makeJournal()
    await expect(journal.verifyChain('nope')).resolves.toEqual({ ok: true, count: 0 })
  })
})

describe('result bounding', () => {
  it('truncates results over maxResultBytes to a 2000-char preview', async () => {
    const { journal } = makeJournal({ maxResultBytes: 64 })
    await journal.begin('task-6', 'run-1', 'step-1', 'tool', 'big')
    const completed = await journal.complete('task-6', 'run-1', 'step-1', {
      data: 'x'.repeat(5000)
    })
    const result = completed.result as { truncated: boolean; preview: string }
    expect(result.truncated).toBe(true)
    expect(result.preview).toHaveLength(2000)
    expect(result.preview.startsWith('{"data":"xxx')).toBe(true)

    // Small results pass through untouched, on disk as well as in hand.
    await journal.begin('task-6', 'run-1', 'step-2', 'tool', 'small')
    const small = await journal.complete('task-6', 'run-1', 'step-2', { ok: true })
    expect(small.result).toEqual({ ok: true })
    const listed = await journal.list('task-6')
    expect((listed[1]?.result as { truncated?: boolean }).truncated).toBe(true)
  })
})

describe('prune', () => {
  it('removes older terminal records, keeps started ones, and re-chains validly', async () => {
    const { journal } = makeJournal()
    await journal.begin('task-7', 'run-1', 'old', 'tool', 'old-step')
    await journal.complete('task-7', 'run-1', 'old', { done: true })
    await journal.begin('task-7', 'run-1', 'open', 'tool', 'still-running')

    // A cutoff in the far future is older than nothing: the completed
    // record goes, the still-started one stays regardless of age.
    const removed = await journal.prune('task-7', '2999-01-01T00:00:00.000Z')
    expect(removed).toBe(1)

    const listed = await journal.list('task-7')
    expect(listed.map((r) => r.stepId)).toEqual(['old', 'open'])
    expect(listed.map((r) => r.seq)).toEqual([1, 2])
    expect(listed.map((r) => r.status)).toEqual(['started', 'started'])
    await expect(journal.verifyChain('task-7')).resolves.toEqual({ ok: true, count: 2 })

    // Nothing left to remove: a short cutoff removes 0 and changes nothing.
    await expect(journal.prune('task-7', '1970-01-01T00:00:00.000Z')).resolves.toBe(0)
    await expect(journal.verifyChain('task-7')).resolves.toEqual({ ok: true, count: 2 })
  })
})

describe('findCompletedByKey replay lookup', () => {
  const dispatchKey = (taskId: string, tool: string, args: unknown) =>
    stepIdempotencyKey([taskId, tool, hashStepInput(args)])

  it('returns the completed record, including its stored result, only once completed', async () => {
    const { journal } = makeJournal()
    const args = { path: 'a.txt', content: 'hello' }
    const key = dispatchKey('task-replay', 'write_file', args)

    await journal.begin('task-replay', 'run-1', 'step-1', 'tool', 'write_file', {
      idempotencyKey: key,
      input: args
    })
    // Started (pending) records do not short-circuit a retry.
    await expect(journal.findCompletedByKey('task-replay', key)).resolves.toBeNull()

    const completed = await journal.complete('task-replay', 'run-1', 'step-1', {
      isError: false,
      content: 'written'
    })
    const found = await journal.findCompletedByKey('task-replay', key)
    expect(found?.hash).toBe(completed.hash)
    expect(found?.status).toBe('completed')
    expect(found?.result).toEqual({ isError: false, content: 'written' })

    // The key is scoped to this task's journal, and unknown keys miss.
    await expect(journal.findCompletedByKey('other-task', key)).resolves.toBeNull()
    await expect(journal.findCompletedByKey('task-replay', 'nope')).resolves.toBeNull()
    await expect(journal.findCompletedByKey('missing-task', key)).resolves.toBeNull()
  })

  it('does not return failed records', async () => {
    const { journal } = makeJournal()
    const key = dispatchKey('task-replay-fail', 'send_message', { to: 'a@b.c' })
    await journal.begin('task-replay-fail', 'run-1', 'step-1', 'tool', 'send_message', {
      idempotencyKey: key
    })
    await journal.fail('task-replay-fail', 'run-1', 'step-1', new Error('boom'))
    await expect(journal.findCompletedByKey('task-replay-fail', key)).resolves.toBeNull()
  })

  it('dispatch keys are stable for identical sealed args and sensitive to any change', () => {
    const args = { b: 2, a: { d: 4, c: 3 } }
    const sameArgsDifferentOrder = { a: { c: 3, d: 4 }, b: 2 }
    // Identical (taskId, tool, canonical args) -> identical key.
    expect(dispatchKey('task-1', 'write_file', args)).toBe(
      dispatchKey('task-1', 'write_file', sameArgsDifferentOrder)
    )
    // Different args -> different key.
    expect(dispatchKey('task-1', 'write_file', args)).not.toBe(
      dispatchKey('task-1', 'write_file', { ...args, b: 3 })
    )
    // Different tool or task -> different key.
    expect(dispatchKey('task-1', 'write_file', args)).not.toBe(
      dispatchKey('task-1', 'read_file', args)
    )
    expect(dispatchKey('task-1', 'write_file', args)).not.toBe(
      dispatchKey('task-2', 'write_file', args)
    )
  })
})

describe('idempotency keys and input hashing', () => {
  it('stepIdempotencyKey is sha256 of parts joined with newline, and stable', () => {
    const expected = createHash('sha256').update('task-1\nsearch\nhello', 'utf8').digest('hex')
    expect(stepIdempotencyKey(['task-1', 'search', 'hello'])).toBe(expected)
    expect(stepIdempotencyKey(['task-1', 'search', 'hello'])).toBe(
      stepIdempotencyKey(['task-1', 'search', 'hello'])
    )
    expect(stepIdempotencyKey(['a', 'b'])).not.toBe(stepIdempotencyKey(['b', 'a']))
  })

  it('hashStepInput is key-order stable and circular-safe', () => {
    expect(hashStepInput({ b: 1, a: { d: 4, c: 3 } })).toBe(hashStepInput({ a: { c: 3, d: 4 }, b: 1 }))
    const circular: Record<string, unknown> = { a: 1 }
    circular.self = circular
    expect(() => hashStepInput(circular)).not.toThrow()
    expect(hashStepInput(circular)).toMatch(/^[0-9a-f]{64}$/)
    expect(hashStepInput(circular)).toBe(hashStepInput(circular))
  })
})

describe('taskId sanitization', () => {
  it('strips path separators so the journal cannot escape its directory', async () => {
    const { journal, dir } = makeJournal()
    await journal.begin('../evil', 'run-1', 'step-1', 'note', 'n')
    expect(existsSync(join(dir, 'evil.jsonl'))).toBe(false)
    const journalFiles = readdirSync(join(dir, 'step-journal'))
    expect(journalFiles).toHaveLength(1)
    expect(journalFiles[0]).toContain('evil.jsonl')
    const listed = await journal.list('../evil')
    expect(listed).toHaveLength(1)
    expect(listed[0]?.taskId).toBe('../evil')
  })
})

describe('exportVerified', () => {
  it('returns the newest records with a whole-chain verdict', async () => {
    const { journal } = makeJournal()
    for (let i = 1; i <= 4; i += 1) {
      await journal.begin('task-x', 'run-1', `step-${i}`, 'tool', `tool-${i}`)
      await journal.complete('task-x', 'run-1', `step-${i}`, { ok: i })
    }
    const exported = await journal.exportVerified('task-x', 3)
    expect(exported.taskId).toBe('task-x')
    expect(exported.count).toBe(8)
    expect(exported.verified).toBe(true)
    expect(exported.records).toHaveLength(3)
    expect(exported.records[exported.records.length - 1]?.name).toBe('tool-4')
  })

  it('still reports a break even when the export window excludes the broken record', async () => {
    const { journal, fileFor } = makeJournal()
    await journal.begin('task-y', 'run-1', 'step-1', 'tool', 'first')
    await journal.begin('task-y', 'run-1', 'step-2', 'tool', 'second')
    await journal.begin('task-y', 'run-1', 'step-3', 'note', 'third')
    // Tamper with the FIRST record after the fact.
    const raw = readFileSync(fileFor('task-y'), 'utf8').trim().split('\n')
    const first = JSON.parse(raw[0] as string) as Record<string, unknown>
    first.name = 'tampered'
    raw[0] = JSON.stringify(first)
    writeFileSync(fileFor('task-y'), `${raw.join('\n')}\n`, 'utf8')

    const exported = await journal.exportVerified('task-y', 1)
    expect(exported.verified).toBe(false)
    expect(exported.brokenAt).toBeDefined()
    expect(exported.records).toHaveLength(1)
  })

  it('clamps the limit and handles unknown tasks', async () => {
    const { journal } = makeJournal()
    const exported = await journal.exportVerified('no-such-task', 0)
    expect(exported.count).toBe(0)
    expect(exported.records).toEqual([])
    expect(exported.verified).toBe(true)
  })

  it('reports a torn final line instead of throwing, while appends still refuse', async () => {
    const { journal, fileFor } = makeJournal()
    await journal.begin('task-torn', 'run-1', 'step-1', 'tool', 'search')
    await journal.complete('task-torn', 'run-1', 'step-1', { ok: true })
    // Simulate a crash-torn final line: partial JSON, no newline.
    const { appendFileSync } = await import('node:fs')
    appendFileSync(fileFor('task-torn'), '{"seq":3,"taskId":"task-torn","ste')

    const exported = await journal.exportVerified('task-torn', 10)
    expect(exported.verified).toBe(false)
    expect(exported.brokenAt).toBeDefined()
    expect(exported.count).toBe(3)
    expect(exported.records).toHaveLength(2)
    expect(exported.records[1]?.status).toBe('completed')

    // The append path still refuses loudly rather than extending a broken chain.
    await expect(journal.begin('task-torn', 'run-1', 'step-2', 'tool', 'more')).rejects.toThrow(
      /corrupt line/
    )
  })

  it('does not retain a settled per-file chain', async () => {
    const { journal } = makeJournal()
    await journal.begin('task-leak', 'run-1', 'step-1', 'note', 'n')
    await new Promise((resolve) => setImmediate(resolve))
    const chains = (journal as unknown as { chains: Map<string, unknown> }).chains
    expect(chains.size).toBe(0)
  })
})

describe('append-only writes', () => {
  it('never rewrites earlier lines: each append only grows the file', async () => {
    const { journal, fileFor } = makeJournal()
    await journal.begin('task-a', 'run-1', 'step-1', 'tool', 'first')
    const afterFirst = readFileSync(fileFor('task-a'), 'utf8')
    await journal.complete('task-a', 'run-1', 'step-1', { ok: true })
    await journal.begin('task-a', 'run-1', 'step-2', 'tool', 'second')
    const afterThird = readFileSync(fileFor('task-a'), 'utf8')
    // The first line is byte-identical: the file is appended to, not rebuilt.
    expect(afterThird.startsWith(afterFirst)).toBe(true)
    expect(afterThird.split('\n').filter(Boolean)).toHaveLength(3)
    await expect(journal.verifyChain('task-a')).resolves.toEqual({ ok: true, count: 3 })
  })

  it('re-reads when another instance appended, instead of extending a stale chain', async () => {
    const { journal, dir } = makeJournal()
    await journal.begin('task-b', 'run-1', 'step-1', 'tool', 'first')
    // A second instance over the same root (a restart in another window).
    const second = new StepJournal({ rootDir: dir })
    const fromSecond = await second.begin('task-b', 'run-2', 'step-2', 'tool', 'second')
    expect(fromSecond.seq).toBe(2)
    expect(fromSecond.prevHash).toMatch(/^[0-9a-f]{64}$/)
    // The first instance's next append links onto the second's record.
    const fromFirst = await journal.begin('task-b', 'run-1', 'step-3', 'tool', 'third')
    expect(fromFirst.seq).toBe(3)
    expect(fromFirst.prevHash).toBe(fromSecond.hash)
    await expect(journal.verifyChain('task-b')).resolves.toEqual({ ok: true, count: 3 })
  })

  it('prunes terminal records past maxRecordsPerTask and keeps the chain valid', async () => {
    const { journal } = makeJournal({ maxRecordsPerTask: 6 })
    for (let i = 1; i <= 5; i += 1) {
      await journal.begin('task-c', 'run-1', `step-${i}`, 'tool', `tool-${i}`)
      await journal.complete('task-c', 'run-1', `step-${i}`, { ok: i })
    }
    const listed = await journal.list('task-c')
    // Over the cap, pruned down to half: the oldest terminal records are gone.
    expect(listed.length).toBeLessThanOrEqual(6)
    expect(listed[listed.length - 1]?.stepId).toBe('step-5')
    await expect(journal.verifyChain('task-c')).resolves.toEqual({
      ok: true,
      count: listed.length
    })
    // The survivors were re-sealed, so appends keep linking correctly.
    const next = await journal.begin('task-c', 'run-1', 'step-6', 'tool', 'tool-6')
    expect(next.seq).toBe(listed.length + 1)
  })

  it('removeTask deletes exactly that journal and is idempotent', async () => {
    const { journal, fileFor } = makeJournal()
    await journal.begin('task-gone', 'run-1', 'step-1', 'note', 'n')
    await journal.begin('task-kept', 'run-1', 'step-1', 'note', 'n')
    await expect(journal.removeTask('task-gone')).resolves.toBe(true)
    expect(existsSync(fileFor('task-gone'))).toBe(false)
    expect(existsSync(fileFor('task-kept'))).toBe(true)
    await expect(journal.removeTask('task-gone')).resolves.toBe(true)
    await expect(journal.list('task-gone')).resolves.toEqual([])
  })
})
