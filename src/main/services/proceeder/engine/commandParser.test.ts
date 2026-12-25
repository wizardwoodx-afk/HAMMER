import { describe, expect, it } from 'vitest'
import { ProceedError } from '@shared/proceeder/core'
import { CommandParser, parseCommandLine } from './commandParser'

describe('CommandParser incremental push', () => {
  it('buffers partial lines across chunks and emits only on completion', () => {
    const parser = new CommandParser()
    expect(parser.push('CL')).toEqual([])
    const first = parser.push('ICK 10 20\nTY')
    expect(first).toHaveLength(1)
    expect(first[0]?.command).toEqual({ kind: 'click', x: 10, y: 20, button: 'left', count: 1 })
    expect(first[0]?.raw).toBe('CLICK 10 20')
    const second = parser.push('PE "hello"\n')
    expect(second).toEqual([
      { command: { kind: 'type', text: 'hello' }, raw: 'TYPE "hello"' },
    ])
  })

  it('emits multiple completed lines from one chunk', () => {
    const parser = new CommandParser()
    const out = parser.push('MOVE 1 2\nSCREENSHOT\nDONE "all good"\n')
    expect(out.map((o) => o.command.kind)).toEqual(['move', 'screenshot', 'done'])
  })

  it('handles CRLF line endings', () => {
    const parser = new CommandParser()
    const out = parser.push('CLICK 3 4\r\nMOVE 5 6\r\n')
    expect(out).toHaveLength(2)
    expect(out[0]?.raw).toBe('CLICK 3 4')
  })

  it('ignores blank and comment lines', () => {
    const parser = new CommandParser()
    const out = parser.push('\n   \n# a comment\n  # indented comment\nMOVE 7 8\n')
    expect(out).toHaveLength(1)
    expect(out[0]?.command).toEqual({ kind: 'move', x: 7, y: 8 })
  })

  it('flush emits a final line without a trailing newline', () => {
    const parser = new CommandParser()
    expect(parser.push('MOVE 5 6')).toEqual([])
    expect(parser.flush()).toEqual([
      { command: { kind: 'move', x: 5, y: 6 }, raw: 'MOVE 5 6' },
    ])
    expect(parser.flush()).toEqual([])
  })

  it('flush throws a typed parse error on an unterminated TYPE quote', () => {
    const parser = new CommandParser()
    parser.push('TYPE "never closed')
    let caught: unknown
    try {
      parser.flush()
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(ProceedError)
    expect((caught as ProceedError).code).toBe('parse')
    expect((caught as ProceedError).message).toContain('TYPE "never closed')
  })

  it('returns valid lines before an invalid line in the same chunk, then throws on flush', () => {
    const parser = new CommandParser()
    const out = parser.push('CLICK 1 2\nBOGUS 9 9\n')
    expect(out).toHaveLength(1)
    expect(out[0]?.command.kind).toBe('click')
    expect(() => parser.flush()).toThrow(/unknown command/)
  })

  it('a completed line with an unterminated quote throws immediately', () => {
    const parser = new CommandParser()
    expect(() => parser.push('TYPE "oops\n')).toThrow(/unterminated/i)
  })
})

describe('CommandParser grammar', () => {
  it('parses CLICK defaults and explicit button/count forms', () => {
    expect(parseCommandLine('CLICK 100 200')?.command).toEqual({
      kind: 'click', x: 100, y: 200, button: 'left', count: 1,
    })
    expect(parseCommandLine('CLICK 100 200 right 2')?.command).toEqual({
      kind: 'click', x: 100, y: 200, button: 'right', count: 2,
    })
    expect(parseCommandLine('CLICK 100 200 3')?.command).toEqual({
      kind: 'click', x: 100, y: 200, button: 'left', count: 3,
    })
    expect(parseCommandLine('click 1 2 LEFT')?.command).toEqual({
      kind: 'click', x: 1, y: 2, button: 'left', count: 1,
    })
  })

  it('parses TYPE with \\" and \\\\ escapes', () => {
    expect(parseCommandLine('TYPE "say \\"hi\\" then \\\\ done"')?.command).toEqual({
      kind: 'type',
      text: 'say "hi" then \\ done',
    })
  })

  it('parses PRESS by splitting on +', () => {
    expect(parseCommandLine('PRESS ctrl+c')?.command).toEqual({
      kind: 'hotkey', keys: ['ctrl', 'c'],
    })
    expect(parseCommandLine('PRESS shift+Delete')?.command).toEqual({
      kind: 'hotkey', keys: ['shift', 'delete'],
    })
    expect(parseCommandLine('PRESS enter')?.command).toEqual({
      kind: 'hotkey', keys: ['enter'],
    })
  })

  it('parses SCROLL, DRAG, MOVE, FOCUS, SCREENSHOT, ASK and DONE', () => {
    expect(parseCommandLine('SCROLL down 5')?.command).toEqual({
      kind: 'scroll', direction: 'down', amount: 5,
    })
    expect(parseCommandLine('DRAG 1 2 300 400')?.command).toEqual({
      kind: 'drag', x1: 1, y1: 2, x2: 300, y2: 400,
    })
    expect(parseCommandLine('FOCUS "My Window"')?.command).toEqual({
      kind: 'focus', title: 'My Window',
    })
    expect(parseCommandLine('SCREENSHOT')?.command).toEqual({ kind: 'screenshot' })
    expect(parseCommandLine('ASK "is this saved?"')?.command).toEqual({
      kind: 'ask', question: 'is this saved?',
    })
    expect(parseCommandLine('DONE "finished the thing"')?.command).toEqual({
      kind: 'done', summary: 'finished the thing',
    })
  })

  it('accepts boundary values (coord 20000, count 3, scroll 100 and 0)', () => {
    expect(parseCommandLine('CLICK 20000 0 left 3')?.command).toMatchObject({ x: 20000, count: 3 })
    expect(parseCommandLine('SCROLL up 100')?.command).toMatchObject({ amount: 100 })
    expect(parseCommandLine('SCROLL up 0')?.command).toMatchObject({ amount: 0 })
  })
})

describe('CommandParser element refs (CLICK_REF / FILL_REF)', () => {
  it('parses CLICK_REF with a valid ref, verb case-insensitively', () => {
    expect(parseCommandLine('CLICK_REF e7')?.command).toEqual({ kind: 'clickRef', ref: 'e7' })
    expect(parseCommandLine('click_ref e0')?.command).toEqual({ kind: 'clickRef', ref: 'e0' })
    expect(parseCommandLine('CLICK_REF e9999')?.command).toEqual({ kind: 'clickRef', ref: 'e9999' })
    expect(parseCommandLine('CLICK_REF e1234')?.command).toEqual({ kind: 'clickRef', ref: 'e1234' })
  })

  it('parses FILL_REF with TYPE-style quoted escapes', () => {
    expect(parseCommandLine('FILL_REF e3 "hello world"')?.command).toEqual({
      kind: 'fillRef', ref: 'e3', text: 'hello world',
    })
    expect(parseCommandLine('FILL_REF e3 "say \\"hi\\" then \\\\ done\\nnext"')?.command).toEqual({
      kind: 'fillRef', ref: 'e3', text: 'say "hi" then \\ done\nnext',
    })
    expect(parseCommandLine('fill_ref e42 ""')?.command).toEqual({
      kind: 'fillRef', ref: 'e42', text: '',
    })
  })

  it('streams CLICK_REF / FILL_REF through the incremental parser', () => {
    const parser = new CommandParser()
    const out = parser.push('CLICK_REF e7\nFILL_REF e3 "x"\n')
    expect(out.map((o) => o.command)).toEqual([
      { kind: 'clickRef', ref: 'e7' },
      { kind: 'fillRef', ref: 'e3', text: 'x' },
    ])
  })

  const invalidRefs: Array<[string, RegExp]> = [
    ['CLICK_REF', /CLICK_REF requires exactly one element ref/],
    ['CLICK_REF e7 extra', /CLICK_REF requires exactly one element ref/],
    ['CLICK_REF x7', /element ref matching/],
    ['CLICK_REF E7', /element ref matching/],
    ['CLICK_REF e', /element ref matching/],
    ['CLICK_REF e12345', /element ref matching/],
    ['CLICK_REF 7', /element ref matching/],
    ['CLICK_REF e-1', /element ref matching/],
    ['FILL_REF', /element ref matching|requires an element ref/],
    ['FILL_REF x3 "text"', /element ref matching/],
    ['FILL_REF e12345 "text"', /element ref matching/],
    ['FILL_REF E3 "text"', /element ref matching/],
    ['FILL_REF e3', /requires a double-quoted string/],
    ['FILL_REF e3 not-quoted', /requires a double-quoted string/],
    ['FILL_REF e3 "unterminated', /unterminated quoted string/],
    ['FILL_REF e3 "ok" trailing', /trailing text/],
  ]

  it.each(invalidRefs)('rejects %s with a typed parse error carrying the raw line', (line, pattern) => {
    let caught: unknown
    try {
      parseCommandLine(line)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(ProceedError)
    const err = caught as ProceedError
    expect(err.code).toBe('parse')
    expect(err.message).toContain(line)
    expect(err.message).toMatch(pattern)
  })
})

describe('CommandParser validation', () => {
  const invalid: Array<[string, RegExp]> = [
    ['CLICK -1 5', /x .*out of bounds|out of bounds/],
    ['CLICK 20001 5', /out of bounds/],
    ['CLICK 5', /requires/],
    ['CLICK 5 5 middle', /unexpected CLICK argument/],
    ['CLICK 5 5 left 4', /count .*out of bounds 1\.\.3/],
    ['CLICK 5 5 left 0', /count .*out of bounds 1\.\.3/],
    ['CLICK 5.5 5', /must be an integer/],
    ['SCROLL sideways 3', /invalid SCROLL direction/],
    ['SCROLL down 101', /out of bounds 0\.\.100/],
    ['SCROLL down', /requires a direction and an amount/],
    ['DRAG 1 2 3', /requires x1 y1 x2 y2/],
    ['MOVE 1', /requires x and y/],
    ['TYPE not-quoted', /requires a double-quoted string/],
    ['TYPE "unterminated', /unterminated quoted string/],
    ['TYPE "ok" trailing', /trailing text/],
    ['PRESS', /requires at least one key/],
    ['PRESS ctrl+', /malformed key combination/],
    ['SCREENSHOT now', /takes no arguments/],
    ['TELEPORT 1 2', /unknown command/],
    ['FOCUS', /requires a double-quoted string/],
  ]

  it.each(invalid)('rejects %s with a typed parse error carrying the raw line', (line, pattern) => {
    let caught: unknown
    try {
      parseCommandLine(line)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(ProceedError)
    const err = caught as ProceedError
    expect(err.code).toBe('parse')
    expect(err.message).toContain(line)
    expect(err.message).toMatch(pattern)
  })

  it('parseCommandLine returns null for blank/comment lines', () => {
    expect(parseCommandLine('')).toBeNull()
    expect(parseCommandLine('   ')).toBeNull()
    expect(parseCommandLine('# hello')).toBeNull()
  })
})
