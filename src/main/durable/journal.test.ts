/**
 * SelfImpulse — behavioral tests for `@main/durable/journal`.
 *
 * The journal is the crash-proof write-ahead log every sovereign run's
 * history lives in, so the tests here are adversarial against the disk:
 *
 * - CRC32 known-answer vectors (IEEE 802.3 reflected polynomial) verified
 *   against a naive bit-by-bit reference implementation computed in-test;
 * - encode/decode round-trips over single and multi-frame buffers;
 * - per-run chain verification: gaps, duplicates, out-of-order and
 *   interleaved runs;
 * - `JournalWriter` append semantics: gapless monotonic seq per run, two
 *   runs interleaving independently in one file, concurrent appends;
 * - torn-tail crash recovery: quarantine preserves the damaged bytes, the
 *   good prefix survives, and appends continue after the last good frame;
 * - bit rot (a flipped payload byte) is never silently repaired — the CRC
 *   mismatch surfaces with the exact offending frame seq;
 * - `readRun` serves only the requested run, in order, re-verifying every
 *   frame it serves; a stale or deleted seq-index self-heals;
 * - digest stability: the same body always digests to the same value.
 */

import { mkdtemp, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isSelfImpulseError, newId, SelfImpulseError } from '@shared/sovereign'
import type { CoworkerId, JournalFrame, RunId } from '@shared/sovereign'
import {
  appendJournal,
  computeBodyDigest,
  crc32,
  decodeFrames,
  encodeFrame,
  encodeFrames,
  FRAME_HEADER_BYTES,
  journalFileFor,
  journalIndexPath,
  JournalWriter,
  recoveryScan,
  readAllFrames,
  readRun,
  verifyChain
} from './journal'

let dir: string
let journalPath: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'si-journal-'))
  journalPath = journalFileFor(dir, newId<RunId>('srun'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** Require `fn` to fail with a `SelfImpulseError` carrying `code`. */
async function expectSiError(
  code: string,
  fn: () => unknown | Promise<unknown>,
  messagePattern?: RegExp
): Promise<SelfImpulseError> {
  let thrown: unknown = undefined
  try {
    await fn()
  } catch (e) {
    thrown = e
  }
  expect(thrown).toBeInstanceOf(SelfImpulseError)
  expect(isSelfImpulseError(thrown)).toBe(true)
  const error = thrown as SelfImpulseError
  expect(error.code).toBe(code)
  if (messagePattern !== undefined) expect(error.message).toMatch(messagePattern)
  return error
}

function entry(
  runId: RunId,
  body: Record<string, unknown>,
  kind: 'inference' | 'tool_call' | 'tool_result' | 'human_decision' = 'tool_call',
  coworkerId: CoworkerId | null = null
): { runId: RunId; coworkerId: CoworkerId | null; kind: typeof kind; body: Record<string, unknown> } {
  return { runId, coworkerId, kind, body }
}

/** Append n frames for `runId` in one writer session; returns the frames. */
async function appendFrames(
  path: string,
  runId: RunId,
  count: number,
  bodyFor: (seq: number) => Record<string, unknown>
): Promise<JournalFrame[]> {
  const writer = await JournalWriter.open(path)
  try {
    const entries = Array.from({ length: count }, (_, i) => entry(runId, bodyFor(i + 1)))
    return await writer.append(entries)
  } finally {
    await writer.close()
  }
}

// ---------------------------------------------------------------------------
// CRC32 — known-answer vectors against a naive reference
// ---------------------------------------------------------------------------

describe('crc32', () => {
  /**
   * The reference implementation: the textbook bit-by-bit CRC32 (IEEE
   * 802.3 reflected polynomial 0xEDB88320, init/xor 0xFFFFFFFF), computed
   * from first principles so the table-driven export is verified against
   * an independent derivation, not against itself.
   */
  function naiveCrc32(bytes: Uint8Array): number {
    let crc = 0xffffffff
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i]
      for (let bit = 0; bit < 8; bit++) {
        crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
      }
    }
    return (crc ^ 0xffffffff) >>> 0
  }

  /** The hand table: input → the well-known CRC32 check value. */
  const KNOWN_VECTORS: ReadonlyArray<{ text: string; expected: number }> = [
    { text: '', expected: 0x00000000 },
    { text: 'a', expected: 0xe8b7be43 },
    { text: 'abc', expected: 0x352441c2 },
    { text: '123456789', expected: 0xcbf43926 },
    { text: 'The quick brown fox jumps over the lazy dog', expected: 0x414fa339 },
    { text: 'message digest', expected: 0x20159d7f },
    { text: 'abcdefghijklmnopqrstuvwxyz', expected: 0x4c2750bd }
  ]

  it('matches the well-known check values (hand table)', () => {
    for (const { text, expected } of KNOWN_VECTORS) {
      expect(crc32(Buffer.from(text, 'utf8'))).toBe(expected)
    }
  })

  it('matches the naive bit-by-bit reference on every hand-table vector', () => {
    for (const { text } of KNOWN_VECTORS) {
      const bytes = Buffer.from(text, 'utf8')
      expect(crc32(bytes)).toBe(naiveCrc32(bytes))
    }
  })

  it('computes CRC over UTF-8 bytes, not UTF-16 code units', () => {
    const multiByte = 'héllo wörld — snowman ☃'
    const bytes = Buffer.from(multiByte, 'utf8')
    expect(crc32(bytes)).toBe(naiveCrc32(bytes))
    // A multi-byte character must not collapse to a one-byte CRC input.
    expect(crc32(Buffer.from('é', 'utf8'))).not.toBe(naiveCrc32(Buffer.from('e', 'utf8')))
  })

  it('returns an unsigned 32-bit integer (never negative)', () => {
    const value = crc32(Buffer.from('arbitrary payload that flips high bits', 'utf8'))
    expect(value).toBeGreaterThanOrEqual(0)
    expect(value).toBeLessThanOrEqual(0xffffffff)
    expect(Number.isInteger(value)).toBe(true)
  })

  it('distinguishes every single-bit-flip mutation of a payload', () => {
    const bytes = Buffer.from('SelfImpulse journal payload', 'utf8')
    const baseline = crc32(bytes)
    for (let i = 0; i < bytes.length; i++) {
      const mutated = Buffer.from(bytes)
      mutated[i] ^= 0x01
      expect(crc32(mutated)).not.toBe(baseline)
    }
  })
})

// ---------------------------------------------------------------------------
// Digests
// ---------------------------------------------------------------------------

describe('computeBodyDigest', () => {
  it('is deterministic for the same body', () => {
    const body = { note: 'hello', count: 3, nested: { ok: true } }
    expect(computeBodyDigest(body)).toBe(computeBodyDigest(body))
  })

  it('is invariant to argument key order (canonical JSON)', () => {
    const a = { count: 3, note: 'hello' }
    const b = { note: 'hello', count: 3 }
    expect(computeBodyDigest(a)).toBe(computeBodyDigest(b))
  })

  it('separates different bodies', () => {
    expect(computeBodyDigest({ a: 1 })).not.toBe(computeBodyDigest({ a: 2 }))
    expect(computeBodyDigest({ a: 1 })).not.toBe(computeBodyDigest({ a: 1, b: null }))
    expect(computeBodyDigest('one')).not.toBe(computeBodyDigest('two'))
  })

  it('produces exactly 64 lowercase hex characters', () => {
    const digest = computeBodyDigest({ deep: { deeper: { deepest: [1, 2, 3] } } })
    expect(digest).toMatch(/^[0-9a-f]{64}$/)
  })

  it('rejects non-JSON-safe bodies', async () => {
    await expectSiError('INVALID_INPUT', () => computeBodyDigest({ bad: Number.NaN }))
    await expectSiError('INVALID_INPUT', () => computeBodyDigest({ bad: () => 'function' }))
  })
})

// ---------------------------------------------------------------------------
// Encode / decode
// ---------------------------------------------------------------------------

describe('encodeFrame / decodeFrames', () => {
  it('round-trips a single frame byte-for-byte', async () => {
    const runId = newId<RunId>('srun')
    const [frame] = await appendFrames(journalPath, runId, 1, (seq) => ({ seq, note: `payload ${seq}` }))
    const decoded = decodeFrames(encodeFrame(frame))
    expect(decoded).toEqual([frame])
  })

  it('round-trips a multi-frame buffer (three frames, one read)', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 3, (seq) => ({ seq, items: [seq, seq * 2] }))
    const buffer = encodeFrames(frames)
    expect(buffer.length).toBeGreaterThan(FRAME_HEADER_BYTES * 3)
    expect(decodeFrames(buffer)).toEqual(frames)
  })

  it('round-trips interleaved frames of two runs in one buffer', async () => {
    const runA = newId<RunId>('srun')
    const runB = newId<RunId>('srun')
    const a = await appendFrames(journalPath, runA, 1, () => ({ who: 'a' }))
    const b = await appendFrames(journalPath, runB, 1, () => ({ who: 'b' }))
    const secondA = await appendFrames(journalPath, runA, 1, () => ({ who: 'a2' }))
    const decoded = decodeFrames(encodeFrames([...a, ...b, ...secondA]))
    expect(decoded).toEqual([...a, ...b, ...secondA])
  })

  it('refuses to encode a frame whose recorded crc32 disagrees with its payload', async () => {
    const runId = newId<RunId>('srun')
    const [frame] = await appendFrames(journalPath, runId, 1, () => ({ x: 1 }))
    const mangled: JournalFrame = { ...frame, crc32: (frame.crc32 + 1) >>> 0 }
    await expectSiError('INVALID_INPUT', () => encodeFrame(mangled), /crc32 does not match/)
  })

  it('rejects a torn tail: a buffer missing its last bytes', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 2, (seq) => ({ seq }))
    const buffer = encodeFrames(frames)
    for (const drop of [1, 3, FRAME_HEADER_BYTES - 1]) {
      const torn = buffer.subarray(0, buffer.length - drop)
      await expectSiError('STORAGE_CORRUPT', () => decodeFrames(torn), new RegExp(`torn frame at byte offset`))
    }
  })

  it('rejects a header-only fragment (fewer than 8 bytes) as torn', async () => {
    await expectSiError('STORAGE_CORRUPT', () => decodeFrames(Buffer.alloc(4, 0)), /torn frame/)
  })

  it('surfaces a flipped payload byte as a CRC32 mismatch naming the frame seq', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 1, () => ({ note: 'frame-one-payload' }))
    const buffer = encodeFrames(frames)
    const needle = buffer.indexOf(Buffer.from('frame-one-payload', 'utf8'))
    expect(needle).toBeGreaterThan(FRAME_HEADER_BYTES)
    buffer[needle] ^= 0x01 // still valid JSON, wrong bytes
    await expectSiError('STORAGE_CORRUPT', () => decodeFrames(buffer), /CRC32 mismatch for frame seq 1/)
  })

  it('rejects a zero-length frame payload', async () => {
    const bytes = Buffer.alloc(FRAME_HEADER_BYTES, 0)
    await expectSiError('STORAGE_CORRUPT', () => decodeFrames(bytes), /zero-length payload/)
  })

  it('rejects a frame header declaring an absurd payload length', async () => {
    const bytes = Buffer.alloc(FRAME_HEADER_BYTES, 0)
    bytes.writeUInt32BE(0xffffffff, 0)
    bytes.writeUInt32BE(0, 4)
    await expectSiError('STORAGE_CORRUPT', () => decodeFrames(bytes), /above the \d+ limit/)
  })

  it('decodes an empty buffer to zero frames', () => {
    expect(decodeFrames(Buffer.alloc(0))).toEqual([])
  })

  it('re-encodes decoded frames to the identical bytes (fixed-point)', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 2, (seq) => ({ seq, note: 'stable' }))
    const first = encodeFrames(frames)
    const again = encodeFrames(decodeFrames(first))
    expect(again.equals(first)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Chain verification
// ---------------------------------------------------------------------------

describe('verifyChain', () => {
  it('accepts a gapless single-run chain', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 4, (seq) => ({ seq }))
    expect(() => verifyChain(frames)).not.toThrow()
  })

  it('accepts interleaved runs, each gapless within itself', async () => {
    const runA = newId<RunId>('srun')
    const runB = newId<RunId>('srun')
    const a1 = (await appendFrames(journalPath, runA, 1, () => ({})))[0]
    const b1 = (await appendFrames(journalPath, runB, 1, () => ({})))[0]
    const a2 = (await appendFrames(journalPath, runA, 1, () => ({})))[0]
    const b2 = (await appendFrames(journalPath, runB, 1, () => ({})))[0]
    expect(() => verifyChain([a1, b1, a2, b2])).not.toThrow()
  })

  it('rejects a gap: seq jumps ahead within one run', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 3, (seq) => ({ seq }))
    await expectSiError(
      'STORAGE_CORRUPT',
      () => verifyChain([frames[0], frames[2]]),
      /seq 3 where 2 was expected/
    )
  })

  it('rejects a duplicate frame (seq repeated)', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 2, (seq) => ({ seq }))
    await expectSiError(
      'STORAGE_CORRUPT',
      () => verifyChain([frames[0], frames[0]]),
      /seq 1 where 2 was expected/
    )
  })

  it('rejects out-of-order seqs within one run', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 2, (seq) => ({ seq }))
    await expectSiError(
      'STORAGE_CORRUPT',
      () => verifyChain([frames[1], frames[0]]),
      /seq 2 where 1 was expected/
    )
  })

  it('rejects a chain that does not start at seq 1', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 2, (seq) => ({ seq }))
    await expectSiError(
      'STORAGE_CORRUPT',
      () => verifyChain([frames[1]]),
      /seq 2 where 1 was expected/
    )
  })

  it('accepts an empty frame list', () => {
    expect(() => verifyChain([])).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// JournalWriter
// ---------------------------------------------------------------------------

describe('JournalWriter', () => {
  it('assigns gapless monotonic seq per run across batches', async () => {
    const runId = newId<RunId>('srun')
    const writer = await JournalWriter.open(journalPath)
    try {
      const first = await writer.append([entry(runId, { n: 1 })])
      const second = await writer.append([entry(runId, { n: 2 }), entry(runId, { n: 3 })])
      const third = await writer.append([entry(runId, { n: 4 })])
      expect([...first, ...second, ...third].map((f) => f.seq)).toEqual([1, 2, 3, 4])
      expect(writer.frameCount).toBe(4)
      expect(writer.byteLength).toBeGreaterThan(FRAME_HEADER_BYTES * 4)
    } finally {
      await writer.close()
    }
  })

  it('lets two runs interleave independently in one journal file', async () => {
    const runA = newId<RunId>('srun')
    const runB = newId<RunId>('srun')
    const writer = await JournalWriter.open(journalPath)
    try {
      const a1 = await writer.appendOne(entry(runA, { step: 'a1' }))
      const b1 = await writer.appendOne(entry(runB, { step: 'b1' }))
      const a2 = await writer.appendOne(entry(runA, { step: 'a2' }))
      const b2 = await writer.appendOne(entry(runB, { step: 'b2' }))
      expect(a1.seq).toBe(1)
      expect(a2.seq).toBe(2)
      expect(b1.seq).toBe(1)
      expect(b2.seq).toBe(2)
    } finally {
      await writer.close()
    }
    const runAFrames = await readRun(journalPath, runA)
    const runBFrames = await readRun(journalPath, runB)
    expect(runAFrames.map((f) => f.seq)).toEqual([1, 2])
    expect(runAFrames.every((f) => f.runId === runA)).toBe(true)
    expect(runBFrames.map((f) => f.seq)).toEqual([1, 2])
    expect(runBFrames.every((f) => f.runId === runB)).toBe(true)
  })

  it('serializes concurrent append calls: every frame lands with a unique seq', async () => {
    const runA = newId<RunId>('srun')
    const runB = newId<RunId>('srun')
    const writer = await JournalWriter.open(journalPath)
    try {
      const pending = [
        writer.appendOne(entry(runA, { n: 'a1' })),
        writer.appendOne(entry(runA, { n: 'a2' })),
        writer.appendOne(entry(runB, { n: 'b1' }))
      ]
      const settled = await Promise.all(pending)
      const seqsA = settled.filter((f) => f.runId === runA).map((f) => f.seq).sort((x, y) => x - y)
      expect(seqsA).toEqual([1, 2])
      expect(settled.find((f) => f.runId === runB)?.seq).toBe(1)
      expect(writer.frameCount).toBe(3)
    } finally {
      await writer.close()
    }
  })

  it('an empty batch appends nothing and returns []', async () => {
    const writer = await JournalWriter.open(journalPath)
    try {
      expect(await writer.append([])).toEqual([])
      expect(writer.frameCount).toBe(0)
      expect(writer.byteLength).toBe(0)
    } finally {
      await writer.close()
    }
  })

  it('stamps the frame with the run, kind, actor and body digest', async () => {
    const runId = newId<RunId>('srun')
    const coworkerId = newId<CoworkerId>('cwk')
    const body = { tool: 'fs.write', bytes: 42 }
    const writer = await JournalWriter.open(journalPath)
    try {
      const frame = await writer.appendOne({ runId, coworkerId, kind: 'tool_call', body })
      expect(frame.runId).toBe(runId)
      expect(frame.coworkerId).toBe(coworkerId)
      expect(frame.kind).toBe('tool_call')
      expect(frame.at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
      expect(frame.bodyDigest).toBe(computeBodyDigest(body))
      expect(frame.body).toEqual(body)
    } finally {
      await writer.close()
    }
  })

  it('validates entries before anything touches disk', async () => {
    const writer = await JournalWriter.open(journalPath)
    try {
      await expectSiError('INVALID_INPUT', () => writer.appendOne(entry('not-a-run' as RunId, {})))
      await expectSiError(
        'INVALID_INPUT',
        () => writer.appendOne({ runId: newId<RunId>('srun'), coworkerId: 'coworker' as CoworkerId, kind: 'tool_call', body: {} })
      )
      await expectSiError(
        'INVALID_INPUT',
        () => writer.appendOne({ runId: newId<RunId>('srun'), coworkerId: null, kind: 'not-a-kind' as 'tool_call', body: {} })
      )
      await expectSiError(
        'INVALID_INPUT',
        () => writer.appendOne({ runId: newId<RunId>('srun'), coworkerId: null, kind: 'tool_call', body: { bad: Number.NaN } })
      )
      expect(writer.frameCount).toBe(0)
    } finally {
      await writer.close()
    }
  })

  it('rejects appends after close, and close is idempotent', async () => {
    const runId = newId<RunId>('srun')
    const writer = await JournalWriter.open(journalPath)
    await writer.appendOne(entry(runId, {}))
    await writer.close()
    await writer.close()
    await expectSiError('INVALID_INPUT', () => writer.appendOne(entry(runId, {})), /is closed/)
  })

  it('continues a previous run through the one-shot appendJournal helper', async () => {
    const runId = newId<RunId>('srun')
    const first = await appendJournal(journalPath, [entry(runId, { n: 1 })])
    const second = await appendJournal(journalPath, [entry(runId, { n: 2 }), entry(runId, { n: 3 })])
    expect(first.map((f) => f.seq)).toEqual([1])
    expect(second.map((f) => f.seq)).toEqual([2, 3])
  })
})

// ---------------------------------------------------------------------------
// Torn-tail recovery
// ---------------------------------------------------------------------------

describe('recoveryScan — torn tail', () => {
  it('quarantines the damaged tail, keeps the good prefix, and appends continue', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 3, (seq) => ({ seq, note: `note-${seq}` }))
    const goodBytes = encodeFrames(frames.slice(0, 2)).length
    const fullBytes = encodeFrames(frames).length
    expect((await stat(journalPath)).size).toBe(fullBytes)

    // Simulate the crash: the last frame was only partially written.
    await truncate(journalPath, fullBytes - 7)

    const report = await recoveryScan(journalPath)
    expect(report.frames.map((f) => f.seq)).toEqual([1, 2])
    expect(report.frames[1].body).toEqual({ seq: 2, note: 'note-2' })
    expect(report.tornTail).not.toBeNull()
    expect(report.tornTail?.fromOffset).toBe(goodBytes)
    expect(report.tornTail?.byteCount).toBe(fullBytes - 7 - goodBytes)

    // Evidence preserved: the quarantine file holds exactly the removed bytes.
    const quarantined = await readFile(report.tornTail?.quarantinedTo ?? '')
    expect(quarantined.length).toBe(report.tornTail?.byteCount)

    // The journal itself is truncated back to the last good frame.
    expect((await stat(journalPath)).size).toBe(goodBytes)
    expect(report.fileBytes).toBe(goodBytes)
    expect(report.runCount).toBe(1)
    expect(report.index.runs[runId]?.count).toBe(2)

    // Recovery: a fresh writer continues appends past the last good frame.
    const continued = await appendJournal(journalPath, [entry(runId, { seq: 3, note: 'note-3-retry' })])
    expect(continued[0].seq).toBe(3)
    const afterRecovery = await readRun(journalPath, runId)
    expect(afterRecovery.map((f) => f.seq)).toEqual([1, 2, 3])
    expect(afterRecovery[2].body).toEqual({ seq: 3, note: 'note-3-retry' })
  })

  it('treats a partially written header (fewer than 8 tail bytes) as torn', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 2, (seq) => ({ seq }))
    const full = encodeFrames(frames).length
    await truncate(journalPath, full - 5)
    const report = await recoveryScan(journalPath)
    expect(report.tornTail).not.toBeNull()
    expect(report.frames.map((f) => f.seq)).toEqual([1])
  })

  it('returns an empty report for a missing file', async () => {
    const report = await recoveryScan(join(dir, 'missing.wal'))
    expect(report.frames).toEqual([])
    expect(report.fileBytes).toBe(0)
    expect(report.runCount).toBe(0)
    expect(report.tornTail).toBeNull()
    expect(report.indexPersisted).toBe(false)
  })

  it('reports no torn tail for an intact file', async () => {
    const runId = newId<RunId>('srun')
    await appendFrames(journalPath, runId, 2, (seq) => ({ seq }))
    const report = await recoveryScan(journalPath)
    expect(report.tornTail).toBeNull()
    expect(report.frames.map((f) => f.seq)).toEqual([1, 2])
  })
})

// ---------------------------------------------------------------------------
// Bit rot — CRC mismatch must surface, never silently repair
// ---------------------------------------------------------------------------

describe('recoveryScan and readRun — bit rot', () => {
  it('rejects a flipped payload byte with STORAGE_CORRUPT naming the frame seq', async () => {
    const runId = newId<RunId>('srun')
    await appendFrames(journalPath, runId, 2, (seq) => ({ seq, note: `distinct-note-${seq}` }))
    const bytes = await readFile(journalPath)
    const needle = bytes.indexOf(Buffer.from('distinct-note-1', 'utf8'))
    expect(needle).toBeGreaterThan(0)
    bytes[needle] ^= 0x01
    await writeFile(journalPath, bytes)

    const error = await expectSiError('STORAGE_CORRUPT', () => recoveryScan(journalPath), /CRC32 mismatch for frame seq 1/)
    expect(error.details).toMatchObject({ seq: 1 })
  })

  it('readRun re-verifies frames it serves and rejects bit rot even with a fresh index', async () => {
    const runId = newId<RunId>('srun')
    await appendFrames(journalPath, runId, 2, (seq) => ({ seq, note: `rot-note-${seq}` }))
    const bytes = await readFile(journalPath)
    const needle = bytes.indexOf(Buffer.from('rot-note-2', 'utf8'))
    expect(needle).toBeGreaterThan(0)
    bytes[needle] ^= 0x01
    await writeFile(journalPath, bytes)
    // The byte flip does not change the file size, so the seq-index is still
    // "fresh" — the positioned read must still catch the corruption.
    await expectSiError('STORAGE_CORRUPT', () => readRun(journalPath, runId), /CRC32 mismatch for frame seq 2/)
  })
})

// ---------------------------------------------------------------------------
// readRun
// ---------------------------------------------------------------------------

describe('readRun', () => {
  it('returns only the requested run, in seq order', async () => {
    const runA = newId<RunId>('srun')
    const runB = newId<RunId>('srun')
    const writer = await JournalWriter.open(journalPath)
    try {
      await writer.append([entry(runA, { n: 'a-1' }), entry(runB, { n: 'b-1' }), entry(runA, { n: 'a-2' })])
    } finally {
      await writer.close()
    }
    const aFrames = await readRun(journalPath, runA)
    expect(aFrames.map((f) => [f.seq, f.body])).toEqual([
      [1, { n: 'a-1' }],
      [2, { n: 'a-2' }]
    ])
    expect(aFrames.every((f) => f.runId === runA)).toBe(true)
  })

  it('returns [] for a run absent from the journal and for a missing journal', async () => {
    const runId = newId<RunId>('srun')
    const other = newId<RunId>('srun')
    await appendFrames(journalPath, runId, 1, () => ({}))
    expect(await readRun(journalPath, other)).toEqual([])
    expect(await readRun(join(dir, 'absent.wal'), runId)).toEqual([])
  })

  it('rejects a non-srun runId', async () => {
    await expectSiError('INVALID_INPUT', () => readRun(journalPath, 'nope'))
  })

  it('rebuilds transparently when the seq-index is deleted', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 3, (seq) => ({ seq }))
    await rm(journalIndexPath(journalPath), { force: true })
    const rebuilt = await readRun(journalPath, runId)
    expect(rebuilt).toEqual(frames)
  })

  it('rebuilds transparently when the seq-index is corrupt garbage', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 2, (seq) => ({ seq }))
    await writeFile(journalIndexPath(journalPath), 'this is not json at all')
    const rebuilt = await readRun(journalPath, runId)
    expect(rebuilt).toEqual(frames)
  })

  it('readAllFrames returns every frame of every run', async () => {
    const runA = newId<RunId>('srun')
    const runB = newId<RunId>('srun')
    await appendFrames(journalPath, runA, 2, (seq) => ({ seq }))
    await appendFrames(journalPath, runB, 1, () => ({}))
    const all = await readAllFrames(journalPath)
    expect(all).toHaveLength(3)
    expect(all.filter((f) => f.runId === runA)).toHaveLength(2)
    expect(all.filter((f) => f.runId === runB)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Chain breaks on disk (crafted files)
// ---------------------------------------------------------------------------

describe('recoveryScan — chain breaks on disk', () => {
  it('rejects a journal missing its middle frame (gap)', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 3, (seq) => ({ seq }))
    await writeFile(
      journalPath,
      Buffer.concat([encodeFrame(frames[0]), encodeFrame(frames[2])])
    )
    await expectSiError('STORAGE_CORRUPT', () => recoveryScan(journalPath), /seq 3 where 2 was expected/)
  })

  it('rejects a duplicated frame on disk', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 2, (seq) => ({ seq }))
    await writeFile(journalPath, Buffer.concat([encodeFrame(frames[0]), encodeFrame(frames[0])]))
    await expectSiError('STORAGE_CORRUPT', () => recoveryScan(journalPath), /seq 1 where 2 was expected/)
  })

  it('rejects frames written out of order', async () => {
    const runId = newId<RunId>('srun')
    const frames = await appendFrames(journalPath, runId, 2, (seq) => ({ seq }))
    await writeFile(journalPath, Buffer.concat([encodeFrame(frames[1]), encodeFrame(frames[0])]))
    await expectSiError('STORAGE_CORRUPT', () => recoveryScan(journalPath), /seq 2 where 1 was expected/)
  })
})

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

describe('journal paths', () => {
  it('journalFileFor nests the run WAL inside the directory', () => {
    expect(journalFileFor('/store/journal', 'srun_abc123def456' as RunId)).toBe(join('/store/journal', 'srun_abc123def456.wal'))
  })

  it('journalIndexPath appends the sidecar suffix', () => {
    expect(journalIndexPath(join('/store/journal', 'run.wal'))).toBe(join('/store/journal', 'run.wal.idx.json'))
  })
})
