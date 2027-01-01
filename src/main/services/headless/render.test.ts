import { describe, expect, it } from 'vitest'
import {
  clip,
  createRenderer,
  errorBlock,
  heading,
  kv,
  padEnd,
  renderJson,
  status,
  table,
  wrapText
} from './render'

describe('text utilities', () => {
  it('pads text to the requested column width', () => {
    expect(padEnd('ab', 5)).toBe('ab   ')
    expect(padEnd('abcdef', 3)).toBe('abcdef')
  })

  it('clips long text with an ellipsis and leaves short text intact', () => {
    expect(clip('abcdef', 4)).toBe('abc\u2026')
    expect(clip('ab', 4)).toBe('ab')
    expect(clip('abcdef', 1)).toBe('a')
  })

  it('wraps on word boundaries and preserves blank lines', () => {
    const wrapped = wrapText('alpha beta gamma delta epsilon', 18)
    for (const line of wrapped.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(18)
    }
    expect(wrapped).toContain('alpha beta gamma')
    expect(wrapText('one\n\ntwo', 40)).toBe('one\n\ntwo')
  })
})

describe('heading', () => {
  it('underlines a title at level one', () => {
    expect(heading('Title')).toBe('Title\n=====')
  })

  it('uses a lighter rule at level two', () => {
    expect(heading('Section', 2)).toBe('Section\n-------')
  })
})

describe('kv', () => {
  it('aligns values at the widest key', () => {
    const block = kv([
      { key: 'engine', value: 'headless v1.0.0' },
      { key: 'mode', value: 'cli' }
    ])
    expect(block.split('\n')).toEqual([
      'engine: headless v1.0.0',
      'mode:   cli'
    ])
  })

  it('indents the whole block and returns empty for no entries', () => {
    expect(kv([{ key: 'a', value: '1' }], 2)).toBe('  a: 1')
    expect(kv([])).toBe('')
  })
})

describe('table', () => {
  const columns = [
    { key: 'name', header: 'NAME' },
    { key: 'state', header: 'STATE' },
    { key: 'cost', header: 'COST', align: 'right' as const }
  ]

  it('renders a header and left/right aligned data rows', () => {
    const rendered = table({
      columns,
      rows: [
        { name: 'Atlas', state: 'idle', cost: '1.5' },
        { name: 'Forge', state: 'working', cost: '22.25' }
      ]
    })
    const lines = rendered.split('\n')
    expect(lines[0]).toBe('NAME   STATE    COST')
    expect(lines[1]).toBe('Atlas  idle       1.5')
    expect(lines[2]).toBe('Forge  working  22.25')
  })

  it('shows an empty hint when there are no rows', () => {
    const rendered = table({ columns, rows: [], emptyHint: 'nothing here' })
    expect(rendered.split('\n')).toEqual(['NAME  STATE  COST', 'nothing here'])
  })

  it('shrinks and truncates columns to fit a small budget', () => {
    const rendered = table({
      columns: [{ key: 'a', header: 'A' }, { key: 'b', header: 'B' }],
      rows: [{ a: 'x'.repeat(30), b: 'y'.repeat(30) }],
      maxWidth: 24
    })
    const lines = rendered.split('\n')
    expect(lines.every((line) => line.length <= 24)).toBe(true)
    expect(lines[1]).toContain('\u2026')
  })

  it('respects an explicitly fixed column width', () => {
    const rendered = table({
      columns: [{ key: 'id', header: 'ID', width: 6 }, { key: 'label', header: 'LABEL' }],
      rows: [{ id: 'agt_123456789', label: 'short' }]
    })
    expect(rendered.split('\n')[1].slice(0, 6)).toBe('agt_1\u2026')
  })

  it('renders nothing when there are no columns', () => {
    expect(table({ columns: [], rows: [] })).toBe('')
  })
})

describe('status and error blocks', () => {
  it('aligns status tags across different kinds', () => {
    expect(status('ok', 'done')).toBe('[ok]   done')
    expect(status('fail', 'bad')).toBe('[fail] bad')
    expect(status('ok', 'x').indexOf('x')).toBe(status('warn', 'x').indexOf('x'))
  })

  it('formats an error title with indented detail lines', () => {
    expect(errorBlock('bad thing', ['first', 'second'])).toBe(
      'Error: bad thing\n  first\n  second'
    )
    expect(errorBlock('bad thing')).toBe('Error: bad thing')
  })
})

describe('renderer binding and json', () => {
  it('binds the width for wrapping and tables', () => {
    const renderer = createRenderer({ width: 20 })
    expect(renderer.width).toBe(20)
    expect(renderer.wrap('alpha beta gamma delta')).toBe('alpha beta gamma\ndelta')
    const rendered = renderer.table({
      columns: [{ key: 'a', header: 'A' }, { key: 'b', header: 'B' }],
      rows: [{ a: 'x'.repeat(30), b: 'y'.repeat(30) }]
    })
    expect(rendered.split('\n').every((line) => line.length <= 20)).toBe(true)
  })

  it('emits stable, newline-terminated JSON', () => {
    expect(renderJson({ ok: true, items: [1, 2] })).toBe(
      `${JSON.stringify({ ok: true, items: [1, 2] }, null, 2)}\n`
    )
  })
})
