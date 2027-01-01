/**
 * Identifier validation regressions.
 *
 * `isId` is the shared "is this a well-formed id" check at many trust
 * boundaries, and ids are used as file names (journal/graph/saga stores) and
 * map keys. A suffix carrying path syntax turned every such consumer into a
 * traversal sink, so the charset is pinned here: separators, dots, colons and
 * whitespace never pass, generated ids always do.
 */
import { describe, expect, it } from 'vitest'
import { idPrefix, isId, newId } from './ids'

describe('isId', () => {
  it('accepts ids that newId generates', () => {
    const id = newId('srun')
    expect(isId(id, 'srun')).toBe(true)
    expect(idPrefix(id)).toBe('srun')
  })

  it('accepts historical lowercase alphanumeric ids', () => {
    expect(isId('srun_abc123def456', 'srun')).toBe(true)
    expect(isId('cwk_00000000010', 'cwk')).toBe(true)
  })

  it('rejects ids carrying path syntax, so an id can never name a path outside its store', () => {
    for (const hostile of [
      'srun_..',
      'srun_../../secrets',
      'srun_a/../../b',
      'srun_a\\..\\b',
      'srun_a b',
      'srun_.hidden',
      'srun_a:b',
      'srun_a\u0000b'
    ]) {
      expect(isId(hostile, 'srun'), hostile).toBe(false)
    }
  })

  it('rejects the wrong prefix, short suffixes and non-strings', () => {
    expect(isId('cwk_abc123def456', 'srun')).toBe(false)
    expect(isId('srun_short', 'srun')).toBe(false)
    expect(isId(`srun_${'a'.repeat(24)}`, 'run')).toBe(false)
    expect(isId(null, 'srun')).toBe(false)
    expect(isId(42, 'srun')).toBe(false)
    expect(isId('srun_', 'srun')).toBe(false)
  })
})
