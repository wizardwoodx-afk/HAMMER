/**
 * Strict line grammar: every documented form is accepted with the exact
 * typed shape, and anything else is rejected with EMBODIED_LINE_INVALID -
 * unknown verbs, uppercase verbs, missing/extra arguments, out-of-range
 * integers, unknown press keys, over-long chords, bad escapes, unterminated
 * strings, control characters and over-long lines.
 */
import { describe, expect, it } from 'vitest'
import { MAX_CHORD_KEYS, parseCommandBatch, parseCommandLine } from './grammar'
import { EmbodiedError } from './contracts'

function reject(raw: string): EmbodiedError {
  try {
    parseCommandLine(raw)
  } catch (e) {
    expect(e).toBeInstanceOf(EmbodiedError)
    const err = e as EmbodiedError
    expect(err.code).toBe('EMBODIED_LINE_INVALID')
    return err
  }
  throw new Error(`expected "${raw}" to be rejected`)
}

describe('parseCommandLine - accepted forms', () => {
  it('parses click by element ref and by coordinates', () => {
    expect(parseCommandLine('click #12')).toMatchObject({ name: 'click', args: [12], elementRef: 12 })
    expect(parseCommandLine('click 100 250')).toMatchObject({ name: 'click', args: [100, 250], elementRef: null })
  })

  it('parses type with and without a ref, including the empty clearing string', () => {
    expect(parseCommandLine('type #3 "hello"')).toMatchObject({ name: 'type', args: [3, 'hello'], elementRef: 3 })
    expect(parseCommandLine('type "hello"')).toMatchObject({ name: 'type', args: ['hello'], elementRef: null })
    expect(parseCommandLine('type ""')).toMatchObject({ name: 'type', args: [''], elementRef: null })
  })

  it('unescapes only \\" and \\\\ inside strings', () => {
    expect(parseCommandLine('type "say \\"hi\\" \\\\ done"').args).toEqual(['say "hi" \\ done'])
  })

  it('parses and normalizes press chords', () => {
    expect(parseCommandLine('press cmd+shift+a').args).toEqual(['cmd', 'shift', 'a'])
    expect(parseCommandLine('press ENTER').args).toEqual(['enter'])
    expect(parseCommandLine('press CMD+Q').args).toEqual(['cmd', 'q'])
  })

  it('parses focus, move, signed scroll and wait', () => {
    expect(parseCommandLine('focus #0')).toMatchObject({ name: 'focus', elementRef: 0 })
    expect(parseCommandLine('move 5 6').args).toEqual([5, 6])
    expect(parseCommandLine('scroll -3').args).toEqual([-3])
    expect(parseCommandLine('scroll 3').args).toEqual([3])
    expect(parseCommandLine('wait 0').args).toEqual([0])
    expect(parseCommandLine('wait 60000').args).toEqual([60000])
  })

  it('parses every quoted-argument command', () => {
    for (const verb of ['open', 'say', 'note', 'task', 'done', 'point', 'circle', 'highlight', 'answer']) {
      const parsed = parseCommandLine(`${verb} "some text"`)
      expect(parsed.name).toBe(verb)
      expect(parsed.args).toEqual(['some text'])
    }
  })

  it('tolerates leading and trailing spaces', () => {
    expect(parseCommandLine('  click #1  ')).toMatchObject({ name: 'click', elementRef: 1 })
  })
})

describe('parseCommandLine - rejections', () => {
  it('rejects empty lines', () => {
    expect(reject('').details).toMatchObject({ position: 1 })
    reject('   ')
  })

  it('rejects unknown verbs and uppercase verbs', () => {
    reject('bogus "x"')
    reject('CLICK 1 2')
    reject('Click 1 2')
  })

  it('rejects malformed click forms', () => {
    reject('click')
    reject('click #')
    reject('click #-1')
    reject('click 1')
    reject('click 1 2 3')
    reject('click 1000001 0')
  })

  it('rejects malformed type forms', () => {
    reject('type')
    reject('type hello')
    reject('type "unterminated')
    reject('type "bad \\n escape"')
    reject('type "dangling \\')
    reject('type "ctrl \u0007 char"')
  })

  it('rejects empty strings for non-type quoted commands', () => {
    reject('say ""')
    reject('done ""')
  })

  it('rejects out-of-range scroll and wait', () => {
    reject('scroll 1000001')
    reject('wait 60001')
    reject('wait -1')
  })

  it('rejects unknown press keys and over-long chords', () => {
    reject('press')
    reject('press nope')
    const tooMany = ['a', 'b', 'c', 'd', 'e'].slice(0, MAX_CHORD_KEYS + 1).join('+')
    reject(`press ${tooMany}`)
  })

  it('rejects over-long lines before parsing', () => {
    const raw = 'say "' + 'a'.repeat(2048) + '"'
    const err = reject(raw)
    expect(err.details).toMatchObject({ position: 2049 })
  })

  it('rejects trailing garbage after a complete command', () => {
    reject('focus #1 extra')
    reject('move 1 2 3')
  })
})

describe('parseCommandBatch', () => {
  it('parses multiple lines, skipping blanks and tolerating CRLF', () => {
    const batch = parseCommandBatch('click 1 2\r\n\nclick #3\n')
    expect(batch.map((c) => c.name)).toEqual(['click', 'click'])
    expect(batch[1]?.elementRef).toBe(3)
  })

  it('aborts on the first invalid line and reports its 1-based number', () => {
    try {
      parseCommandBatch('click 1 2\nbogus\nclick 3 4')
      throw new Error('expected the batch to abort')
    } catch (e) {
      const err = e as EmbodiedError
      expect(err.code).toBe('EMBODIED_LINE_INVALID')
      expect(err.details).toMatchObject({ lineNumber: 2 })
    }
  })

  it('rejects an empty batch and an over-long batch', () => {
    expect(() => parseCommandBatch('\n  \n')).toThrowError(/no command lines/)
    const many = Array.from({ length: 65 }, () => 'click 1 2').join('\n')
    expect(() => parseCommandBatch(many)).toThrowError(/batch exceeds/)
  })
})
