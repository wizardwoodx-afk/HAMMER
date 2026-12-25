// ============================================================================
// Unified diff tests
// ----------------------------------------------------------------------------
// hunk headers with context lines, pure insertions, patch round-trips (including
// trailing-newline preservation and fuzz relocation), precise patch errors, and
// word-level segmentation.
// ============================================================================

import { describe, expect, it } from 'vitest'
import { applyUnifiedPatch, diffLines, splitDiffLines, stats, wordDiff } from './index'
import type { DiffHunk } from '../shared/apiContracts'

describe('splitDiffLines', () => {
  it('normalizes LF/CRLF/CR and ignores a single trailing newline', () => {
    expect(splitDiffLines('')).toEqual([])
    expect(splitDiffLines('alpha\nbeta\n')).toEqual(['alpha', 'beta'])
    expect(splitDiffLines('alpha\r\nbeta\r\n')).toEqual(['alpha', 'beta'])
    expect(splitDiffLines('alpha\rbeta')).toEqual(['alpha', 'beta'])
    expect(splitDiffLines('alpha\n\nbeta')).toEqual(['alpha', '', 'beta'])
  })
})

describe('diffLines', () => {
  it('produces an empty preview for identical input', () => {
    expect(diffLines('alpha\nbeta\n', 'alpha\nbeta\n', { path: 'same.txt' })).toEqual({
      path: 'same.txt',
      hunks: [],
      additions: 0,
      deletions: 0,
      format: 'unified',
    })
  })

  it('emits one hunk with a unified header and context lines for a replacement', () => {
    const preview = diffLines('alpha\nbeta\ngamma\n', 'alpha\nBETA\ngamma\n', { path: 'note.txt' })

    expect(preview.path).toBe('note.txt')
    expect(preview.format).toBe('unified')
    expect(preview.additions).toBe(1)
    expect(preview.deletions).toBe(1)
    expect(stats(preview)).toEqual({ additions: 1, deletions: 1 })
    expect(preview.hunks).toHaveLength(1)

    const hunk = preview.hunks[0]
    expect(hunk.header).toBe('@@ -1,3 +1,3 @@')
    expect(hunk.oldStart).toBe(1)
    expect(hunk.oldLines).toBe(3)
    expect(hunk.newStart).toBe(1)
    expect(hunk.newLines).toBe(3)
    expect(hunk.lines.map((line) => line.type)).toEqual(['context', 'del', 'add', 'context'])
    expect(hunk.lines.map((line) => line.text)).toEqual(['alpha', 'beta', 'BETA', 'gamma'])
    expect(hunk.lines[0]).toMatchObject({ oldNumber: 1, newNumber: 1 })
    expect(hunk.lines[1]).toMatchObject({ oldNumber: 2, newNumber: null })
    expect(hunk.lines[2]).toMatchObject({ oldNumber: null, newNumber: 2 })
    expect(hunk.lines[3]).toMatchObject({ oldNumber: 3, newNumber: 3 })
  })

  it('numbers a pure insertion against the new side and keeps only the requested context', () => {
    const preview = diffLines('one\nthree\n', 'one\ntwo\nthree\n', { context: 1 })

    expect(preview.additions).toBe(1)
    expect(preview.deletions).toBe(0)
    expect(preview.hunks).toHaveLength(1)

    const hunk = preview.hunks[0]
    expect(hunk.header).toBe('@@ -1,2 +1,3 @@')
    expect(hunk.lines.map((line) => line.type)).toEqual(['context', 'add', 'context'])
    expect(hunk.lines.map((line) => line.text)).toEqual(['one', 'two', 'three'])
    expect(hunk.lines[1]?.oldNumber).toBeNull()
    expect(hunk.lines[1]?.newNumber).toBe(2)
  })

  it('anchors a leading insertion at old line 0 (GNU convention)', () => {
    const preview = diffLines('a\n', 'insert\na\n', { context: 0 })

    expect(preview.hunks).toHaveLength(1)
    const hunk = preview.hunks[0]
    expect(hunk.header).toBe('@@ -0,0 +1 @@')
    expect(hunk.oldStart).toBe(0)
    expect(hunk.oldLines).toBe(0)
    expect(hunk.newStart).toBe(1)
    expect(hunk.newLines).toBe(1)
    expect(hunk.lines).toEqual([{ type: 'add', text: 'insert', oldNumber: null, newNumber: 1 }])
  })

  it('uses the default path label when none is supplied', () => {
    expect(diffLines('a\n', 'b\n').path).toBe('(untitled)')
  })
})

describe('applyUnifiedPatch', () => {
  it('reconstructs the new text from generated hunks', () => {
    const before = 'alpha\nbeta\ngamma\n'
    const after = 'alpha\nBETA\ngamma\n'
    const preview = diffLines(before, after)

    const applied = applyUnifiedPatch(before, preview.hunks)
    expect(applied.ok).toBe(true)
    if (applied.ok) expect(applied.value).toBe(after)
  })

  it('preserves the absence of a trailing newline', () => {
    const before = 'alpha\nbeta\ngamma'
    const after = 'alpha\nBETA\ngamma'
    const preview = diffLines(before, after)

    const applied = applyUnifiedPatch(before, preview.hunks)
    expect(applied.ok).toBe(true)
    if (applied.ok) expect(applied.value).toBe(after)
  })

  it('applies a leading pure-insertion hunk at its declared anchor', () => {
    const before = 'a\n'
    const after = 'insert\na\n'
    const preview = diffLines(before, after, { context: 0 })

    const applied = applyUnifiedPatch(before, preview.hunks)
    expect(applied.ok).toBe(true)
    if (applied.ok) expect(applied.value).toBe(after)
  })

  it('relocates a drifted hunk within the fuzz window', () => {
    const before = 'alpha\nbeta\ngamma\n'
    const after = 'alpha\nBETA\ngamma\n'
    const hunk = diffLines(before, after, { context: 1 }).hunks[0]
    const drifted = 'keep\nalpha\nbeta\ngamma\n'

    const applied = applyUnifiedPatch(drifted, [hunk])
    expect(applied.ok).toBe(true)
    if (applied.ok) expect(applied.value).toBe('keep\nalpha\nBETA\ngamma\n')
  })

  it('returns INVALID_INPUT with hunk details when the original does not match', () => {
    const hunk = diffLines('alpha\nbeta\ngamma\n', 'alpha\nBETA\ngamma\n').hunks[0]

    const applied = applyUnifiedPatch('totally\ndifferent\ntext\n', [hunk])
    expect(applied.ok).toBe(false)
    if (!applied.ok) {
      expect(applied.error.code).toBe('INVALID_INPUT')
      expect(applied.error.message).toContain('does not match the original text')
      expect(applied.error.details).toEqual({ hunk: 1, header: hunk.header })
    }
  })

  it('rejects overlapping hunks even when supplied out of order', () => {
    const contextHunk = (oldStart: number, texts: string[]): DiffHunk => ({
      oldStart,
      oldLines: texts.length,
      newStart: oldStart,
      newLines: texts.length,
      header: `@@ -${oldStart},${texts.length} +${oldStart},${texts.length} @@`,
      lines: texts.map((text, index) => ({
        type: 'context',
        text,
        oldNumber: oldStart + index,
        newNumber: oldStart + index,
      })),
    })
    const first = contextHunk(1, ['a', 'b', 'c'])
    const second = contextHunk(2, ['b', 'c'])

    const applied = applyUnifiedPatch('a\nb\nc\nd\ne\n', [second, first])
    expect(applied.ok).toBe(false)
    if (!applied.ok) {
      expect(applied.error.code).toBe('INVALID_INPUT')
      expect(applied.error.message).toContain('overlaps or reorders')
    }
  })
})

describe('wordDiff', () => {
  it('reconstructs the new line and flags only the changed token', () => {
    const segments = wordDiff('the quick brown fox', 'the slow brown fox')

    expect(segments.map((segment) => segment.text).join('')).toBe('the slow brown fox')
    expect(segments.filter((segment) => segment.changed).map((segment) => segment.text).join('')).toBe('slow')
  })

  it('returns no segments for two empty lines', () => {
    expect(wordDiff('', '')).toEqual([])
  })
})
