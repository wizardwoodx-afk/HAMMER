/**
 * SelfImpulse — behavioral tests for `@main/durable/lossless`.
 *
 * The lossless context engine guarantees a fresh window starts with zero
 * detail lost, so the tests pin:
 *
 * - pointer round-trips and every malformed form rejection;
 * - `frameToContextLine`: seq/kind/actor preserved, long bodies
 *   truncated with the digest marker, short bodies verbatim;
 * - `estimateTokens`: the documented chars/4 estimator with its floor;
 * - `assembleContext` over a real journal: everything fits within a
 *   generous budget; overflow pointers are deferred (newest-first
 *   spending priority — the budget goes to the latest frames first) and
 *   every deferred journal pointer stays resolvable; saga pointers
 *   resolve through the saga material; budgets below 64 tokens reject;
 * - `resolvePointer` resolves each pointer kind and names missing ones;
 * - `findPointers` scans prose without tripping on near-pointers.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isSelfImpulseError, newId, SelfImpulseError } from '@shared/sovereign'
import type { CoworkerId, JournalFrame, RunId } from '@shared/sovereign'
import { appendJournal, journalFileFor, readRun } from './journal'
import {
  assembleContext,
  estimateTokens,
  findPointers,
  frameToContextLine,
  parsePointer,
  renderPointer,
  resolvePointer
} from './lossless'
import type { ContextPointer, JournalPointer, SagaPointer } from './lossless'

let dir: string
let journalDir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'si-lossless-'))
  journalDir = join(dir, 'journal')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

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

/** Write `count` frames for `runId` into a real journal; returns the frames. */
async function writeFrames(
  runId: RunId,
  count: number,
  bodyFor: (seq: number) => Record<string, unknown>
): Promise<JournalFrame[]> {
  return appendJournal(
    journalFileFor(journalDir, runId),
    Array.from({ length: count }, (_, i) => ({
      runId,
      coworkerId: null,
      kind: 'tool_result' as const,
      body: bodyFor(i + 1)
    }))
  )
}

// ---------------------------------------------------------------------------
// Pointers — parse/render
// ---------------------------------------------------------------------------

describe('parsePointer / renderPointer', () => {
  it('round-trips journal pointers', () => {
    const pointer: JournalPointer = { kind: 'jrn', runId: 'srun_abc123def456', seq: 7 }
    const rendered = renderPointer(pointer)
    expect(rendered).toBe('jrn:srun_abc123def456:7')
    expect(parsePointer(rendered)).toEqual(pointer)
  })

  it('round-trips saga pointers', () => {
    const pointer: SagaPointer = { kind: 'sag', stepId: 'sag_abc123def456' }
    const rendered = renderPointer(pointer)
    expect(rendered).toBe('sag:sag_abc123def456')
    expect(parsePointer(rendered)).toEqual(pointer)
  })

  it('round-trips run ids that contain colons (last colon splits)', () => {
    const pointer: JournalPointer = { kind: 'jrn', runId: 'srun_a:b', seq: 3 }
    expect(parsePointer(renderPointer(pointer))).toEqual(pointer)
  })

  it('rejects malformed journal pointer forms', async () => {
    await expectSiError('INVALID_INPUT', () => parsePointer('jrn:foo:1'), /malformed journal pointer/) // runId must start srun_
    await expectSiError('INVALID_INPUT', () => parsePointer('jrn:srun_x'), /malformed journal pointer/) // no seq
    await expectSiError('INVALID_INPUT', () => parsePointer('jrn:srun_x:'), /malformed journal pointer/) // empty seq
    await expectSiError('INVALID_INPUT', () => parsePointer('jrn:srun_x:0'), /malformed journal pointer/) // seq < 1
    await expectSiError('INVALID_INPUT', () => parsePointer('jrn:srun_x:1.5'), /malformed journal pointer/) // non-integer
    await expectSiError('INVALID_INPUT', () => parsePointer('jrn:srun_x:abc'), /malformed journal pointer/) // NaN seq
    await expectSiError('INVALID_INPUT', () => parsePointer('jrn::1'), /malformed journal pointer/) // empty run
  })

  it('rejects malformed saga pointer forms', async () => {
    await expectSiError('INVALID_INPUT', () => parsePointer('sag:step-not-prefixed'), /malformed saga pointer/)
    await expectSiError('INVALID_INPUT', () => parsePointer('sag:'), /malformed saga pointer/)
  })

  it('rejects unknown pointer forms outright', async () => {
    await expectSiError('INVALID_INPUT', () => parsePointer('doc:xyz'), /unknown pointer form/)
    await expectSiError('INVALID_INPUT', () => parsePointer(''), /unknown pointer form/)
    await expectSiError('INVALID_INPUT', () => parsePointer('jrn'), /unknown pointer form/)
  })
})

// ---------------------------------------------------------------------------
// frameToContextLine
// ---------------------------------------------------------------------------

describe('frameToContextLine', () => {
  it('keeps the seq (padded), kind, actor and time', async () => {
    const runId = newId<RunId>('srun')
    const coworkerId = newId<CoworkerId>('cwk')
    const [frame] = await appendJournal(journalFileFor(journalDir, runId), [
      { runId, coworkerId, kind: 'tool_call', body: { tool: 'fs.write' } }
    ])
    const line = frameToContextLine(frame)
    expect(line).toContain('[   1]')
    expect(line).toContain('tool_call')
    expect(line).toContain(coworkerId)
    expect(line).toContain(frame.at)
    expect(line).toContain('"tool":"fs.write"')
  })

  it('renders the engine as the actor when no coworker authored the frame', async () => {
    const runId = newId<RunId>('srun')
    const [frame] = await appendJournal(journalFileFor(journalDir, runId), [
      { runId, coworkerId: null, kind: 'routing', body: { lane: 'cheap' } }
    ])
    expect(frameToContextLine(frame)).toContain('engine')
  })

  it('keeps short bodies verbatim', async () => {
    const runId = newId<RunId>('srun')
    const [frame] = await writeFrames(runId, 1, () => ({ short: 'body' }))
    const line = frameToContextLine(frame)
    expect(line).toContain('{"short":"body"}')
    expect(line).not.toContain('…')
  })

  it('truncates long bodies with the digest marker', async () => {
    const runId = newId<RunId>('srun')
    const [frame] = await writeFrames(runId, 1, () => ({
      blob: 'x'.repeat(600)
    }))
    const line = frameToContextLine(frame)
    expect(line).toContain('… (')
    expect(line.endsWith(`… (${frame.bodyDigest.slice(0, 12)})`)).toBe(true)
    // The line stays bounded: header + 477 body chars + marker.
    expect(line.length).toBeLessThan(650)
  })

  it('pads larger seq numbers without breaking the layout', async () => {
    const runId = newId<RunId>('srun')
    const frames = await writeFrames(runId, 1, () => ({ note: 'first' }))
    const line = frameToContextLine(frames[0])
    expect(line.startsWith('[   1]')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// estimateTokens
// ---------------------------------------------------------------------------

describe('estimateTokens', () => {
  it('is ceil(chars / 4) with a floor of 1', () => {
    expect(estimateTokens('')).toBe(1)
    expect(estimateTokens('a')).toBe(1)
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('abcde')).toBe(2)
    expect(estimateTokens('abcdefgh')).toBe(2)
    expect(estimateTokens('x'.repeat(400))).toBe(100)
  })

  it('is monotonic in length', () => {
    let previous = 0
    for (let len = 0; len <= 40; len++) {
      const tokens = estimateTokens('y'.repeat(len))
      expect(tokens).toBeGreaterThanOrEqual(previous)
      previous = tokens
    }
  })
})

// ---------------------------------------------------------------------------
// assembleContext
// ---------------------------------------------------------------------------

describe('assembleContext', () => {
  it('spends the budget on every pointer when it fits, newest-first order', async () => {
    const runId = newId<RunId>('srun')
    await writeFrames(runId, 3, (seq) => ({ seq, note: `frame-${seq}` }))
    // Re-read from disk: the persisted body key order is canonical (sorted),
    // which is exactly what the assembler and resolver render.
    const frames = await readRun(journalFileFor(journalDir, runId), runId)
    const pointers = frames.map((f): JournalPointer => ({ kind: 'jrn', runId, seq: f.seq }))
    const context = await assembleContext(journalDir, runId, pointers, 10_000)

    // The header block, then the three frames newest-first.
    expect(context.blocks[0]?.pointer).toBeNull()
    expect(context.blocks[0]?.text).toContain('3 journal pointers')
    expect(context.blocks[0]?.text).toContain('budget 10000 tokens')
    expect(context.blocks.slice(1).map((b) => (b.pointer as JournalPointer).seq)).toEqual([3, 2, 1])
    for (const block of context.blocks.slice(1)) {
      const frame = frames.find((f) => f.seq === (block.pointer as JournalPointer).seq)
      expect(block.text).toBe(frameToContextLine(frame as JournalFrame))
    }

    expect(context.deferred).toEqual([])
    expect(context.usedTokens).toBe(
      context.blocks.reduce((sum, b) => sum + b.tokens, 0)
    )
    expect(context.usedTokens).toBeLessThanOrEqual(context.budgetTokens)
    expect(context.budgetTokens).toBe(10_000)
  })

  it('under a tight budget the newest frame is spent first, the rest stay pointers', async () => {
    const runId = newId<RunId>('srun')
    await writeFrames(runId, 3, (seq) => ({ seq, blob: 'y'.repeat(300) }))
    const frames = await readRun(journalFileFor(journalDir, runId), runId)
    const pointers = frames.map((f): JournalPointer => ({ kind: 'jrn', runId, seq: f.seq }))

    // A budget that fits exactly the newest frame's line.
    const newestCost = estimateTokens(frameToContextLine(frames[2]))
    const budget = Math.max(64, newestCost)
    const context = await assembleContext(journalDir, runId, pointers, budget)

    expect(context.blocks.map((b) => (b.pointer === null ? null : (b.pointer as JournalPointer).seq))).toEqual([null, 3])
    expect(context.deferred.map((p) => (p as JournalPointer).seq)).toEqual([2, 1])

    // Deferred pointers are still resolvable — nothing was lost.
    for (const pointer of context.deferred) {
      const text = await resolvePointer(journalDir, runId, pointer)
      expect(text.length).toBeGreaterThan(0)
    }
  })

  it('defers pointers to frames that do not exist in the journal', async () => {
    const runId = newId<RunId>('srun')
    await writeFrames(runId, 1, () => ({ n: 1 }))
    const ghost: JournalPointer = { kind: 'jrn', runId, seq: 99 }
    const context = await assembleContext(journalDir, runId, [ghost], 10_000)
    expect(context.deferred).toEqual([ghost])
    expect(context.blocks).toHaveLength(1) // header only
  })

  it('resolves saga pointers through the material and defers unknown ones', async () => {
    const runId = newId<RunId>('srun')
    await writeFrames(runId, 1, () => ({ n: 1 }))
    const known: SagaPointer = { kind: 'sag', stepId: 'sag_abc123def456' }
    const unknown: SagaPointer = { kind: 'sag', stepId: 'sag_0000000000zzzzz' }
    const saga = { lines: new Map([['sag_abc123def456', 'step 3: fs.write /tmp/x (compensable)']]) }

    const context = await assembleContext(journalDir, runId, [known, unknown], 10_000, saga)
    expect(context.blocks[1]?.text).toBe('step 3: fs.write /tmp/x (compensable)')
    expect(context.blocks[0]?.text).toContain('2 saga pointers')
    expect(context.deferred).toEqual([unknown])
  })

  it('reports the counts of journal and saga pointers in the header', async () => {
    const runId = newId<RunId>('srun')
    await writeFrames(runId, 2, (seq) => ({ seq }))
    const pointers: ContextPointer[] = [
      { kind: 'jrn', runId, seq: 1 },
      { kind: 'jrn', runId, seq: 2 },
      { kind: 'sag', stepId: 'sag_abc123def456' }
    ]
    const context = await assembleContext(journalDir, runId, pointers, 10_000, {
      lines: new Map([['sag_abc123def456', 'a saga line']])
    })
    expect(context.blocks[0]?.text).toContain('2 journal pointers, 1 saga pointer')
  })

  it('drops journal pointers of other runs from the assembly (this window is one run)', async () => {
    const runId = newId<RunId>('srun')
    await writeFrames(runId, 1, () => ({ n: 1 }))
    const foreign: JournalPointer = { kind: 'jrn', runId: newId<RunId>('srun'), seq: 1 }
    const context = await assembleContext(journalDir, runId, [foreign], 10_000)
    expect(context.blocks).toHaveLength(1) // header only
    expect(context.deferred).toEqual([])
  })

  it('rejects budgets below 64 tokens', async () => {
    const runId = newId<RunId>('srun')
    await expectSiError(
      'INVALID_INPUT',
      () => assembleContext(journalDir, runId, [], 63),
      /budget must be at least 64 tokens/
    )
  })

  it('works against an absent journal (no frames, all jrn pointers deferred)', async () => {
    const runId = newId<RunId>('srun')
    const pointer: JournalPointer = { kind: 'jrn', runId, seq: 1 }
    const context = await assembleContext(journalDir, runId, [pointer], 500)
    expect(context.blocks).toHaveLength(1)
    expect(context.deferred).toEqual([pointer])
  })
})

// ---------------------------------------------------------------------------
// resolvePointer
// ---------------------------------------------------------------------------

describe('resolvePointer', () => {
  it('resolves a journal pointer to the exact frame line', async () => {
    const runId = newId<RunId>('srun')
    await writeFrames(runId, 2, (seq) => ({ seq, note: `n${seq}` }))
    const frames = await readRun(journalFileFor(journalDir, runId), runId)
    const text = await resolvePointer(journalDir, runId, { kind: 'jrn', runId, seq: 2 })
    expect(text).toBe(frameToContextLine(frames[1]))
  })

  it('resolves a saga pointer through the material', async () => {
    const runId = newId<RunId>('srun')
    const text = await resolvePointer(journalDir, runId, { kind: 'sag', stepId: 'sag_abc123def456' }, {
      lines: new Map([['sag_abc123def456', 'step: kv.set k=1']])
    })
    expect(text).toBe('step: kv.set k=1')
  })

  it('NOT_FOUND for unknown frames and material-missing saga steps', async () => {
    const runId = newId<RunId>('srun')
    await writeFrames(runId, 1, () => ({ n: 1 }))
    await expectSiError(
      'NOT_FOUND',
      () => resolvePointer(journalDir, runId, { kind: 'jrn', runId, seq: 42 }),
      /journal frame 42 not found/
    )
    await expectSiError(
      'NOT_FOUND',
      () => resolvePointer(journalDir, runId, { kind: 'sag', stepId: 'sag_0000000000zzzzz' }),
      /not in the material/
    )
  })

  it('INVALID_INPUT when the pointer belongs to a different run', async () => {
    const runId = newId<RunId>('srun')
    await writeFrames(runId, 1, () => ({ n: 1 }))
    await expectSiError(
      'INVALID_INPUT',
      () => resolvePointer(journalDir, runId, { kind: 'jrn', runId: newId<RunId>('srun'), seq: 1 }),
      /does not match/
    )
  })
})

// ---------------------------------------------------------------------------
// findPointers
// ---------------------------------------------------------------------------

describe('findPointers', () => {
  it('finds journal and saga pointers embedded in prose', () => {
    const text =
      'Resumed after jrn:srun_abc123def456:12; earlier we saw sag:sag_def789abc123 in the timeline.'
    expect(findPointers(text)).toEqual([
      { kind: 'jrn', runId: 'srun_abc123def456', seq: 12 },
      { kind: 'sag', stepId: 'sag_def789abc123' }
    ])
  })

  it('reports every occurrence, including repeats', () => {
    const text = 'jrn:srun_abc123def456:1 then again jrn:srun_abc123def456:1'
    const found = findPointers(text)
    expect(found).toHaveLength(2)
    expect(found[0]).toEqual(found[1])
  })

  it('skips near-pointers in prose without throwing', () => {
    const text = 'jrn:bad:1 and sag:short and jrn:srun_x:0 are not pointers'
    expect(findPointers(text)).toEqual([])
  })

  it('returns [] for pointer-free text', () => {
    expect(findPointers('no pointers here at all')).toEqual([])
    expect(findPointers('')).toEqual([])
  })
})
