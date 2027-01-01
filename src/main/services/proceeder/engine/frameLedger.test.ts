import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProceedError, type ScreenFrame } from '@shared/proceeder/core'
import { FrameDiffer } from './frameDiffer'
import {
  FRAME_LEDGER_GENESIS_HASH,
  FileFrameLedgerSink,
  FrameLedger,
  MemoryFrameLedgerSink,
  recordFrame
} from './frameLedger'

function frame(id = 'f1', fill = 3, takenAt = 1000): ScreenFrame {
  const png = new Uint8Array(2048).fill(fill)
  // Deliberately wrong stored hash: recordFrame must recompute via FrameDiffer.hashFrame.
  return { id, width: 800, height: 600, png, hash: 'bogus-stored-hash', takenAt }
}

describe('FrameLedger append/verify (memory sink)', () => {
  it('appends seq/prev/hash-linked entries that verify', async () => {
    const sink = new MemoryFrameLedgerSink()
    let tick = 1000
    const ledger = new FrameLedger({ sink, now: () => tick++ })
    const first = await ledger.append({
      frameHash: 'aa'.repeat(32),
      width: 800,
      height: 600,
      bytes: 2048,
      destination: 'openai:gpt-5',
      decision: 'capture',
      titlePresent: true
    })
    const second = await ledger.append({
      frameHash: '',
      width: 0,
      height: 0,
      bytes: 0,
      destination: 'local-only',
      decision: 'exclude',
      titlePresent: false
    })

    expect(first.seq).toBe(1)
    expect(first.at).toBe(1000)
    expect(first.prev).toBe(FRAME_LEDGER_GENESIS_HASH)
    expect(first.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(second.seq).toBe(2)
    expect(second.prev).toBe(first.hash)
    expect(ledger.length).toBe(2)
    expect(ledger.verify()).toBe(true)
    expect(sink.lines).toHaveLength(2)
    expect(JSON.parse(sink.lines[0] as string)).toMatchObject({ seq: 1, decision: 'capture' })
  })

  it('empty ledger verifies', () => {
    expect(new FrameLedger().verify()).toBe(true)
    expect(new FrameLedger().entries()).toEqual([])
  })

  it('a concurrent reload cannot clobber an append (chain stays valid)', async () => {
    const sink = new MemoryFrameLedgerSink()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const originalRead = sink.readLines.bind(sink)
    let firstRead = true
    sink.readLines = async () => {
      if (!firstRead) return originalRead()
      firstRead = false
      const linesBefore = await originalRead()
      await gate
      return linesBefore
    }

    const ledger = new FrameLedger({ sink })
    const loading = ledger.load()
    const appending = ledger.append({
      frameHash: 'aa'.repeat(32),
      width: 1,
      height: 1,
      bytes: 1,
      destination: 'local-only',
      decision: 'capture',
      titlePresent: false
    })
    release()
    await loading
    await appending

    expect(ledger.length).toBe(1)
    expect(ledger.entries()[0]?.seq).toBe(1)
    expect(ledger.verify()).toBe(true)
    expect(sink.lines).toHaveLength(1)
  })

  it('detects tampering with a persisted line after reload', async () => {
    const sink = new MemoryFrameLedgerSink()
    const ledger = new FrameLedger({ sink })
    await ledger.append({
      frameHash: 'aa'.repeat(32),
      width: 800,
      height: 600,
      bytes: 2048,
      destination: 'local-only',
      decision: 'capture',
      titlePresent: false
    })
    await ledger.append({
      frameHash: 'bb'.repeat(32),
      width: 800,
      height: 600,
      bytes: 2048,
      destination: 'openai:gpt-5',
      decision: 'capture',
      titlePresent: true
    })
    expect(ledger.verify()).toBe(true)

    // Tamper: rewrite the destination but keep the stored hash.
    const tampered = JSON.parse(sink.lines[0] as string) as Record<string, unknown>
    tampered.destination = 'openai:gpt-5'
    sink.lines[0] = JSON.stringify(tampered)

    const reloaded = new FrameLedger({ sink })
    await reloaded.load()
    expect(reloaded.verify()).toBe(false)
  })

  it('detects a dropped entry after reload', async () => {
    const sink = new MemoryFrameLedgerSink()
    const ledger = new FrameLedger({ sink })
    await ledger.append({
      frameHash: 'aa'.repeat(32),
      width: 1,
      height: 1,
      bytes: 1,
      destination: 'local-only',
      decision: 'capture',
      titlePresent: false
    })
    await ledger.append({
      frameHash: 'bb'.repeat(32),
      width: 1,
      height: 1,
      bytes: 1,
      destination: 'local-only',
      decision: 'capture',
      titlePresent: false
    })
    sink.lines.splice(0, 1)

    const reloaded = new FrameLedger({ sink })
    await reloaded.load()
    expect(reloaded.verify()).toBe(false)
  })

  it('entries() returns copies that cannot mutate the chain', async () => {
    const ledger = new FrameLedger()
    await ledger.append({
      frameHash: 'aa'.repeat(32),
      width: 1,
      height: 1,
      bytes: 1,
      destination: 'local-only',
      decision: 'capture',
      titlePresent: false
    })
    const copy = ledger.entries()
    ;(copy[0] as { destination?: string }).destination = 'mutated'
    expect(ledger.entries()[0]?.destination).toBe('local-only')
    expect(ledger.verify()).toBe(true)
  })

  it('continues the chain after reload from a shared sink', async () => {
    const sink = new MemoryFrameLedgerSink()
    const ledger = new FrameLedger({ sink })
    await ledger.append({
      frameHash: 'aa'.repeat(32),
      width: 1,
      height: 1,
      bytes: 1,
      destination: 'local-only',
      decision: 'capture',
      titlePresent: false
    })

    const reloaded = new FrameLedger({ sink })
    const loaded = await reloaded.load()
    const third = await reloaded.append({
      frameHash: 'cc'.repeat(32),
      width: 1,
      height: 1,
      bytes: 1,
      destination: 'local-only',
      decision: 'capture',
      titlePresent: false
    })
    expect(third.seq).toBe(2)
    expect(third.prev).toBe(loaded[0]?.hash)
    expect(reloaded.verify()).toBe(true)
  })

  it('throws a typed error on a malformed persisted line', async () => {
    const sink = new MemoryFrameLedgerSink()
    sink.lines.push('not json')
    const ledger = new FrameLedger({ sink })
    await expect(ledger.load()).rejects.toMatchObject({ code: 'frame-ledger' })
    await expect(ledger.load()).rejects.toBeInstanceOf(ProceedError)
  })
})

describe('FrameLedger.recordFrame', () => {
  it('hashes the frame via FrameDiffer.hashFrame (never trusts frame.hash) and stores no title/bytes', async () => {
    const sink = new MemoryFrameLedgerSink()
    const ledger = new FrameLedger({ sink })
    const f = frame()
    const entry = await ledger.recordFrame(f, { destination: 'demo:scripted', titlePresent: true })

    expect(entry.frameHash).toBe(FrameDiffer.hashFrame(f.png, f.width, f.height))
    expect(entry.frameHash).not.toBe('bogus-stored-hash')
    expect(entry).toMatchObject({
      width: 800,
      height: 600,
      bytes: 2048,
      destination: 'demo:scripted',
      decision: 'capture',
      titlePresent: true,
      frameId: 'f1'
    })
    expect(ledger.verify()).toBe(true)

    const line = sink.lines[0] as string
    const parsed = JSON.parse(line) as Record<string, unknown>
    expect(parsed).not.toHaveProperty('png')
    expect(parsed).not.toHaveProperty('title')
    expect(line).not.toContain('bogus-stored-hash')
  })

  it('defaults destination to local-only and decision to capture', async () => {
    const ledger = new FrameLedger()
    const entry = await ledger.recordFrame(frame('f2', 7))
    expect(entry.destination).toBe('local-only')
    expect(entry.decision).toBe('capture')
    expect(entry.titlePresent).toBe(false)
  })

  it('free recordFrame(ledger, frame, opts) helper delegates to the method', async () => {
    const ledger = new FrameLedger()
    const entry = await recordFrame(ledger, frame('f3', 9), {
      destination: 'local:llama3.1',
      maskCount: 2
    })
    expect(entry).toMatchObject({ destination: 'local:llama3.1', frameId: 'f3', maskCount: 2 })
    expect(ledger.length).toBe(1)
    expect(ledger.verify()).toBe(true)
  })
})

describe('FileFrameLedgerSink', () => {
  it('round-trips through disk and continues the chain after reload', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'proceeder-frame-ledger-'))
    const path = join(dir, 'nested', 'frames.jsonl')
    try {
      const ledger = new FrameLedger({ sink: new FileFrameLedgerSink(path) })
      await ledger.append({
        frameHash: 'aa'.repeat(32),
        width: 800,
        height: 600,
        bytes: 2048,
        destination: 'local-only',
        decision: 'capture',
        titlePresent: false
      })
      await ledger.recordFrame(frame('f-disk', 5), { destination: 'openai:gpt-5', titlePresent: true })
      expect(ledger.verify()).toBe(true)

      const reloaded = new FrameLedger({ sink: new FileFrameLedgerSink(path) })
      const loaded = await reloaded.load()
      expect(loaded).toHaveLength(2)
      expect(reloaded.verify()).toBe(true)
      expect(loaded[1]?.frameId).toBe('f-disk')

      const third = await reloaded.append({
        frameHash: 'dd'.repeat(32),
        width: 1,
        height: 1,
        bytes: 1,
        destination: 'local-only',
        decision: 'capture',
        titlePresent: false
      })
      expect(third.seq).toBe(3)
      expect(third.prev).toBe(loaded[1]?.hash)
      expect(reloaded.verify()).toBe(true)
      expect(await reloaded.verifyFromSink()).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('readLines on a missing file returns []', async () => {
    const sink = new FileFrameLedgerSink(join(tmpdir(), 'proceeder-definitely-missing-frames-xyz.jsonl'))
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
    const ledger = new FrameLedger({ sink: flaky, now: () => 1000 })
    await ledger.append({ frameHash: 'aa', destination: 'local-only', decision: 'capture', titlePresent: false }).catch(() => undefined)
    expect(ledger.length).toBe(0)
    const second = await ledger.append({ frameHash: 'bb', destination: 'local-only', decision: 'capture', titlePresent: false })
    expect(second.seq).toBe(1)
    expect(second.prev).toBe(FRAME_LEDGER_GENESIS_HASH)
    expect(await ledger.verifyFromSink()).toBe(true)
  })
})
