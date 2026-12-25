import { describe, expect, it } from 'vitest'
import { editDistance, parseArgs, suggestOption, type ArgSpec } from './args'

const SPEC: ArgSpec = {
  positionals: [
    { name: 'command', description: 'command to run' },
    { name: 'target', description: 'target', required: false },
    { name: 'rest', description: 'remaining values', variadic: true, required: false }
  ],
  flags: [
    { name: 'json', kind: 'boolean', description: 'machine output' },
    { name: 'kind', kind: 'string', short: 'k', description: 'kind' },
    { name: 'limit', kind: 'number', short: 'l', description: 'limit', default: 50 },
    { name: 'note', kind: 'string', description: 'note' }
  ]
}

describe('parseArgs: positionals', () => {
  it('collects positionals in order and maps them by declared name', () => {
    const parsed = parseArgs(['show', 'alpha'], SPEC)
    expect(parsed.errors).toEqual([])
    expect(parsed.positionals).toEqual(['show', 'alpha'])
    expect(parsed.named.command).toBe('show')
    expect(parsed.named.target).toBe('alpha')
    expect(parsed.named.rest).toEqual([])
  })

  it('reports a missing required positional', () => {
    const parsed = parseArgs([], SPEC)
    expect(parsed.errors).toEqual(['missing argument <command>'])
  })

  it('treats an optional positional as absent without complaint', () => {
    const parsed = parseArgs(['list'], SPEC)
    expect(parsed.errors).toEqual([])
    expect(parsed.named.target).toBeUndefined()
  })

  it('gathers the remaining tokens into the variadic positional', () => {
    const parsed = parseArgs(['run', 'alpha', 'one', 'two', 'three'], SPEC)
    expect(parsed.errors).toEqual([])
    expect(parsed.named.command).toBe('run')
    expect(parsed.named.target).toBe('alpha')
    expect(parsed.named.rest).toEqual(['one', 'two', 'three'])
  })

  it('exposes bare positionals when the spec declares none', () => {
    const parsed = parseArgs(['a', 'b'], {})
    expect(parsed.errors).toEqual([])
    expect(parsed.positionals).toEqual(['a', 'b'])
    expect(parsed.named.arg0).toBe('a')
    expect(parsed.named.arg1).toBe('b')
  })

  it('reports extra positionals against a closed spec', () => {
    const parsed = parseArgs(['one', 'two', 'three'], {
      positionals: [{ name: 'only', description: 'one value' }]
    })
    expect(parsed.errors).toEqual(['unexpected arguments: "two", "three"'])
  })
})

describe('parseArgs: flags', () => {
  it('parses --flag value and --flag=value', () => {
    expect(parseArgs(['list', '--kind', 'worker'], SPEC).flags.kind).toBe('worker')
    expect(parseArgs(['list', '--kind=worker'], SPEC).flags.kind).toBe('worker')
  })

  it('parses short -f value and -f=value forms', () => {
    expect(parseArgs(['-k', 'worker'], SPEC).flags.kind).toBe('worker')
    expect(parseArgs(['-k=worker'], SPEC).flags.kind).toBe('worker')
  })

  it('defaults booleans to false and flips them on presence or inline value', () => {
    expect(parseArgs(['list'], SPEC).flags.json).toBe(false)
    expect(parseArgs(['list', '--json'], SPEC).flags.json).toBe(true)
    expect(parseArgs(['list', '--json=false'], SPEC).flags.json).toBe(false)
    expect(parseArgs(['list', '--json=yes'], SPEC).flags.json).toBe(true)
  })

  it('applies declared defaults and lets supplied values win', () => {
    expect(parseArgs(['list'], SPEC).flags.limit).toBe(50)
    expect(parseArgs(['list', '--limit', '10'], SPEC).flags.limit).toBe(10)
    expect(parseArgs(['list', '-l=7'], SPEC).flags.limit).toBe(7)
  })

  it('rejects a malformed number with a clear message', () => {
    const parsed = parseArgs(['list', '--limit', 'ten'], SPEC)
    expect(parsed.errors).toEqual(['option --limit expects a number, got "ten"'])
  })

  it('rejects a value-taking flag that has no value', () => {
    expect(parseArgs(['list', '--kind'], SPEC).errors).toEqual([
      'option --kind requires a string value'
    ])
  })

  it('rejects an invalid boolean inline value', () => {
    expect(parseArgs(['list', '--json=maybe'], SPEC).errors).toEqual([
      'option --json expects true or false, got "maybe"'
    ])
  })
})

describe('parseArgs: terminator and unknown options', () => {
  it('keeps flag-looking tokens as positionals after --', () => {
    const parsed = parseArgs(['--', '--not-a-flag'], SPEC)
    expect(parsed.errors).toEqual([])
    expect(parsed.positionals).toEqual(['--not-a-flag'])
    expect(parsed.named.command).toBe('--not-a-flag')
  })

  it('stops option parsing at -- but keeps earlier positionals', () => {
    const parsed = parseArgs(['run', 'x', '--', 'goal', '--json'], SPEC)
    expect(parsed.flags.json).toBe(false)
    expect(parsed.named.rest).toEqual(['goal', '--json'])
  })

  it('reports an unknown option with a near-miss suggestion', () => {
    const parsed = parseArgs(['list', '--kinds'], SPEC)
    expect(parsed.errors).toEqual(['unknown option "--kinds" (did you mean "--kind"?)'])
  })

  it('ignores unknown options when strict is off', () => {
    const parsed = parseArgs(['list', '--whatever', 'x'], { ...SPEC, strict: false })
    expect(parsed.errors).toEqual([])
    expect(parsed.positionals).toEqual(['list', 'x'])
  })
})

describe('suggestion helpers', () => {
  it('computes classic edit distances', () => {
    expect(editDistance('', '')).toBe(0)
    expect(editDistance('kind', 'kind')).toBe(0)
    expect(editDistance('kind', 'kinds')).toBe(1)
    expect(editDistance('kind', 'mind')).toBe(1)
    expect(editDistance('json', '--json')).toBe(2)
  })

  it('suggests a unique prefix', () => {
    expect(suggestOption('--lim', SPEC.flags ?? [])).toBe(' (did you mean "--limit"?)')
  })

  it('returns an empty suggestion when nothing is close', () => {
    expect(suggestOption('--zzzzzz', SPEC.flags ?? [])).toBe('')
  })
})
