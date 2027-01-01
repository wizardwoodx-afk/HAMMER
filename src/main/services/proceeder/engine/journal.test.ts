import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  FileJournalSink,
  JOURNAL_GENESIS_HASH,
  MemoryJournalSink,
  ProceedJournal,
  redactSecrets,
} from './journal'

describe('redactSecrets', () => {
  it('redacts sk- tokens', () => {
    const out = redactSecrets('key is sk-proj-abcdefgh12345678 ok')
    expect(out).not.toContain('sk-proj')
    expect(out).toContain('***')
  })

  it('redacts password=/secret: assignments entirely', () => {
    expect(redactSecrets('password=hunter2')).toBe('***')
    expect(redactSecrets('the password = hunter2 now')).toBe('the *** now')
    expect(redactSecrets('api_key: abc123')).toBe('***')
    expect(redactSecrets('token=zzz999')).toBe('***')
  })

  it('redacts Bearer tokens, JWTs, card numbers and long tokens', () => {
    expect(redactSecrets('Authorization: Bearer abc.def.ghi')).not.toContain('abc.def.ghi')
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart'
    expect(redactSecrets(`jwt ${jwt} end`)).not.toContain('eyJhbGci')
    expect(redactSecrets('card 4111 1111 1111 1111 done')).not.toContain('4111')
    const longToken = 'Ab3' + 'x9'.repeat(20)
    const out = redactSecrets(`t ${longToken} t`)
    expect(out).not.toContain(longToken)
    expect(out).toContain('***')
  })

  it('leaves ordinary text unchanged', () => {
    expect(redactSecrets('click the save button at noon')).toBe('click the save button at noon')
    expect(redactSecrets('')).toBe('')
  })
})

describe('ProceedJournal hash chain (memory sink)', () => {
  it('appends seq/prev/hash-linked entries that verify', async () => {
    const sink = new MemoryJournalSink()
    let tick = 1000
    const journal = new ProceedJournal({ sink, now: () => tick++ })
    const first = await journal.append({ kind: 'run-start', task: 'do thing' })
    const second = await journal.append({ kind: 'step', label: 'click', outcome: 'done' })

    expect(first.seq).toBe(1)
    expect(first.at).toBe(1000)
    expect(first.prev).toBe(JOURNAL_GENESIS_HASH)
    expect(first.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(second.seq).toBe(2)
    expect(second.prev).toBe(first.hash)
    expect(journal.length).toBe(2)
    expect(journal.verify()).toBe(true)
    expect(sink.lines).toHaveLength(2)
    expect(JSON.parse(sink.lines[0] as string)).toMatchObject({ seq: 1, kind: 'run-start' })
  })

  it('empty journal verifies', () => {
    expect(new ProceedJournal().verify()).toBe(true)
    expect(new ProceedJournal().entries()).toEqual([])
  })

  it('detects tampering with a persisted line after reload', async () => {
    const sink = new MemoryJournalSink()
    const journal = new ProceedJournal({ sink })
    await journal.append({ kind: 'step', label: 'click', outcome: 'done' })
    await journal.append({ kind: 'step', label: 'type', outcome: 'done' })
    expect(journal.verify()).toBe(true)

    // Tamper: rewrite the first line's label but keep the stored hash.
    const tampered = JSON.parse(sink.lines[0] as string) as Record<string, unknown>
    tampered.label = 'type'
    sink.lines[0] = JSON.stringify(tampered)

    const reloaded = new ProceedJournal({ sink })
    await reloaded.load()
    expect(reloaded.verify()).toBe(false)
  })

  it('detects a broken prev link / dropped entry after reload', async () => {
    const sink = new MemoryJournalSink()
    const journal = new ProceedJournal({ sink })
    await journal.append({ kind: 'a' })
    await journal.append({ kind: 'b' })
    sink.lines.splice(0, 1) // drop the first entry entirely

    const reloaded = new ProceedJournal({ sink })
    await reloaded.load()
    expect(reloaded.verify()).toBe(false)
  })

  it('entries() returns copies that cannot mutate the chain', async () => {
    const journal = new ProceedJournal()
    await journal.append({ kind: 'x', label: 'original' })
    const copy = journal.entries()
    ;(copy[0] as { label?: string }).label = 'mutated'
    expect(journal.entries()[0]?.label).toBe('original')
    expect(journal.verify()).toBe(true)
  })

  it('works without a sink (in-memory only)', async () => {
    const journal = new ProceedJournal()
    await journal.append({ kind: 'run-start' })
    await journal.append({ kind: 'run-end', ok: true })
    expect(journal.length).toBe(2)
    expect(journal.verify()).toBe(true)
  })

  it('a concurrent reload cannot clobber an append (chain stays valid)', async () => {
    const sink = new MemoryJournalSink()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const originalRead = sink.readLines.bind(sink)
    let firstRead = true
    sink.readLines = async () => {
      if (!firstRead) return originalRead()
      firstRead = false
      // Snapshot what is on disk now, then return it only after the gate -
      // exactly what a slow reload does while an append lands.
      const linesBefore = await originalRead()
      await gate
      return linesBefore
    }

    const journal = new ProceedJournal({ sink })
    const loading = journal.load()
    const appending = journal.append({ kind: 'a' })
    release()
    await loading
    await appending

    expect(journal.length).toBe(1)
    expect(journal.entries()[0]?.seq).toBe(1)
    expect(journal.verify()).toBe(true)
    expect(sink.lines).toHaveLength(1)
  })
})

describe('FileJournalSink', () => {
  it('round-trips through disk and continues the chain after reload', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'proceeder-journal-'))
    const path = join(dir, 'nested', 'journal.jsonl')
    try {
      const journal = new ProceedJournal({ sink: new FileJournalSink(path) })
      await journal.append({ kind: 'run-start', task: 'first' })
      await journal.append({ kind: 'run-end', ok: true })
      expect(journal.verify()).toBe(true)

      const reloaded = new ProceedJournal({ sink: new FileJournalSink(path) })
      const loaded = await reloaded.load()
      expect(loaded).toHaveLength(2)
      expect(reloaded.verify()).toBe(true)

      const third = await reloaded.append({ kind: 'run-start', task: 'second run' })
      expect(third.seq).toBe(3)
      expect(third.prev).toBe(loaded[1]?.hash)
      expect(reloaded.verify()).toBe(true)
      expect(await reloaded.verifyFromSink()).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('readLines on a missing file returns []', async () => {
    const sink = new FileJournalSink(join(tmpdir(), 'proceeder-definitely-missing-xyz.jsonl'))
    expect(await sink.readLines()).toEqual([])
  })
})

describe('failed persistence never forks the chain', () => {
  it('does not advance the in-memory chain when the sink append fails', async () => {
    const lines: string[] = []
    let failures = 1
    const flaky = {
      appendLine: async (line: string) => {
        if (failures > 0) {
          failures -= 1
          throw new Error('disk full')
        }
        lines.push(line)
      },
      readLines: async () => [...lines]
    }
    const journal = new ProceedJournal({ sink: flaky, now: () => 1000 })
    await journal.append({ kind: 'run-start', task: 'first' }).catch(() => undefined)
    expect(journal.length).toBe(0)
    const second = await journal.append({ kind: 'step', label: 'after-failure' })
    // The retried append reuses seq 1: the failed entry was never persisted,
    // so linking after it would leave a permanent gap in the file chain.
    expect(second.seq).toBe(1)
    expect(second.prev).toBe(JOURNAL_GENESIS_HASH)
    expect(await journal.verifyFromSink()).toBe(true)
  })
})
