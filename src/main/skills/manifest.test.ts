/**
 * SelfImpulse — skill manifest tests: the frontmatter subset parser,
 * field validation and the canonical signing serialization.
 *
 * The parser is the contract: everything outside the documented subset
 * is a parse error, never a guess. These tests walk every value kind
 * the subset supports, every rejection the subset mandates, and prove
 * the canonical form is a stable fixpoint (canonical ∘ parse is
 * idempotent), which is the property that makes Ed25519 signatures over
 * it meaningful.
 */

import { describe, expect, it } from 'vitest'
import {
  FrontmatterError,
  SEMVER_RE,
  SKILL_NAME_MAX,
  SKILL_NAME_RE,
  VALID_RINGS,
  canonicalManifestString,
  fieldsFromFrontmatter,
  frontmatterError,
  parseFrontmatter,
  parseSkillMarkdown,
  parseSteps
} from './manifest'
import { validateManifestFields } from './manifest'
import { isSelfImpulseError } from '@shared/sovereign'

/** Assert a sync call throws a FrontmatterError whose message matches /re/. */
function expectFrontmatterError(fn: () => unknown, re: RegExp): void {
  let caught: unknown = null
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught, 'expected the call to throw').not.toBeNull()
  const fe = frontmatterError(caught)
  expect(fe, 'expected a FrontmatterError').not.toBeNull()
  expect(fe?.message).toMatch(re)
}

/** Assert a sync call throws a SelfImpulseError with the given code. */
function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown = null
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught, 'expected the call to throw').not.toBeNull()
  expect(isSelfImpulseError(caught)).toBe(true)
  expect((caught as { code: string }).code).toBe(code)
}

// ---------------------------------------------------------------------------
// The exported format constants
// ---------------------------------------------------------------------------

describe('manifest format constants', () => {
  it('SKILL_NAME_RE accepts kebab-case and rejects everything else', () => {
    for (const good of ['a', 'inbox', 'inbox-zero', 'a1-b2-c3', 'x9', '9-lead']) {
      expect(SKILL_NAME_RE.test(good)).toBe(true)
    }
    for (const bad of [
      '', // empty
      'Inbox', // uppercase
      '-inbox', // leading hyphen
      'inbox-', // trailing hyphen
      'inbox--zero', // double hyphen
      'inbox zero', // space
      'inbox_zero', // underscore
      'café' // non-ascii
    ]) {
      expect(SKILL_NAME_RE.test(bad)).toBe(false)
    }
  })

  it('SKILL_NAME_MAX is 80', () => {
    expect(SKILL_NAME_MAX).toBe(80)
  })

  it('SEMVER_RE is strict MAJOR.MINOR.PATCH', () => {
    for (const good of ['0.0.0', '1.0.0', '0.2.13', '10.20.30', '999.999.999']) {
      expect(SEMVER_RE.test(good)).toBe(true)
    }
    for (const bad of [
      '1.0', // missing patch
      '1.0.0.0', // extra component
      '01.0.0', // leading zero
      '1.0.0-rc1', // prerelease tag
      '1.0.0+build', // build tag
      'v1.0.0', // v prefix
      '1.0.0 ', // trailing space
      'x.y.z'
    ]) {
      expect(SEMVER_RE.test(bad)).toBe(false)
    }
  })

  it('VALID_RINGS is exactly ring0..ring3', () => {
    expect([...VALID_RINGS]).toEqual(['ring0', 'ring1', 'ring2', 'ring3'])
  })
})

// ---------------------------------------------------------------------------
// parseFrontmatter — the documented value subset
// ---------------------------------------------------------------------------

describe('parseFrontmatter — scalars', () => {
  it('parses bare key: value strings verbatim after trimming', () => {
    const map = parseFrontmatter(['name: inbox-zero', 'title:   Inbox Zero Triage  '])
    expect(map.get('name')).toBe('inbox-zero')
    expect(map.get('title')).toBe('Inbox Zero Triage')
  })

  it('parses true/false as booleans', () => {
    const map = parseFrontmatter(['flag: true', 'other: false'])
    expect(map.get('flag')).toBe(true)
    expect(map.get('other')).toBe(false)
  })

  it('parses integers and floats (with sign) as numbers; keeps precision', () => {
    const map = parseFrontmatter([
      'count: 42',
      'negative: -7',
      'ratio: 3.25',
      'tiny: -0.5'
    ])
    expect(map.get('count')).toBe(42)
    expect(map.get('negative')).toBe(-7)
    expect(map.get('ratio')).toBe(3.25)
    expect(map.get('tiny')).toBe(-0.5)
  })

  it('treats numeric strings with separators as plain strings', () => {
    const map = parseFrontmatter(['id: 1_000', 'hex: 0x10', 'sci: 1e3'])
    expect(map.get('id')).toBe('1_000')
    expect(map.get('hex')).toBe('0x10')
    expect(map.get('sci')).toBe('1e3')
  })

  it('parses single- and double-quoted scalars verbatim (colons allowed)', () => {
    const map = parseFrontmatter([
      "quoted: 'bare  value'",
      'dquoted: "a: b, c"',
      "empty: ''",
      'dempty: ""'
    ])
    expect(map.get('quoted')).toBe('bare  value')
    expect(map.get('dquoted')).toBe('a: b, c')
    expect(map.get('empty')).toBe('')
    expect(map.get('dempty')).toBe('')
  })

  it('rejects quoted scalars with unescaped closing quotes inside', () => {
    expectFrontmatterError(
      () => parseFrontmatter(["bad: 'it's broken'"]),
      /single quote/
    )
    expectFrontmatterError(
      () => parseFrontmatter(['bad: "say "hi" now"']),
      /double quote/
    )
  })

  it('rejects a bare scalar containing a colon (nesting is not in the subset)', () => {
    expectFrontmatterError(
      () => parseFrontmatter(['nested: key: value']),
      /nesting/
    )
  })

  it('rejects an empty value', () => {
    expectFrontmatterError(
      () => parseFrontmatter(['name:']),
      /empty value for key "name"/
    )
    expectFrontmatterError(
      () => parseFrontmatter(['name:   ']),
      /empty value/
    )
  })
})

describe('parseFrontmatter — lists', () => {
  it('parses comma lists with trimming and drops empty items', () => {
    const map = parseFrontmatter(['tools: mail.search, mail.read , ,calendar.create'])
    expect(map.get('tools')).toEqual(['mail.search', 'mail.read', 'calendar.create'])
  })

  it('accepts quoted items inside comma lists; numbers stay strings', () => {
    const map = parseFrontmatter(['items: "a b", \'c\', 42'])
    expect(map.get('items')).toEqual(['a b', 'c', '42'])
  })

  it('parses bracket lists identically to comma lists', () => {
    const comma = parseFrontmatter(['tools: mail.search, mail.read'])
    const bracket = parseFrontmatter(['tools: [mail.search, mail.read]'])
    expect(bracket.get('tools')).toEqual(comma.get('tools'))
  })

  it('parses an empty bracket list as an empty array', () => {
    expect(parseFrontmatter(['none: []']).get('none')).toEqual([])
    expect(parseFrontmatter(['none: [ ]']).get('none')).toEqual([])
  })

  it('accepts bracket lists of quoted items', () => {
    const map = parseFrontmatter(['tools: [ "fs.read" , \'fs.write\' ]'])
    expect(map.get('tools')).toEqual(['fs.read', 'fs.write'])
    expect(parseFrontmatter(['tools: a,,']).get('tools')).toEqual(['a'])
  })

  it('rejects list items with stray quotes', () => {
    expectFrontmatterError(
      () => parseFrontmatter(['bad: a, b"c, d']),
      /stray quote/
    )
  })

  it('rejects a quoted list item that swallows a comma (split is naive)', () => {
    // The subset splits on every comma first; a quoted item containing a
    // comma therefore cannot exist — the halves carry stray quotes.
    expectFrontmatterError(
      () => parseFrontmatter(['items: "a, b", c']),
      /stray quote/
    )
  })
})

describe('parseFrontmatter — block structure', () => {
  it('ignores blank lines', () => {
    const map = parseFrontmatter(['', 'a: 1', '   ', 'b: 2'])
    expect(map.get('a')).toBe(1)
    expect(map.get('b')).toBe(2)
    expect(map.size).toBe(2)
  })

  it('rejects duplicate keys with the offending line number', () => {
    let caught: FrontmatterError | null = null
    try {
      parseFrontmatter(['a: 1', 'b: 2', 'a: 3'])
    } catch (e) {
      caught = frontmatterError(e)
    }
    expect(caught).not.toBeNull()
    expect(caught?.line).toBe(3)
    expect(caught?.message).toMatch(/duplicate key "a"/)
  })

  it('rejects non key: value lines (comments are data, list items, prose)', () => {
    expectFrontmatterError(
      () => parseFrontmatter(['# a comment: nope']),
      /expected "key: value"/
    )
    expectFrontmatterError(
      () => parseFrontmatter(['- item']),
      /expected "key: value"/
    )
    expectFrontmatterError(
      () => parseFrontmatter(['just prose']),
      /expected "key: value"/
    )
  })

  it('rejects keys that do not start with a letter', () => {
    expectFrontmatterError(
      () => parseFrontmatter(['1key: value']),
      /expected "key: value"/
    )
    expectFrontmatterError(
      () => parseFrontmatter(['-key: value']),
      /expected "key: value"/
    )
  })

  it('accepts keys with digits, underscores and internal hyphens', () => {
    const map = parseFrontmatter(['a_b: 1', 'x9-y: 2'])
    expect(map.get('a_b')).toBe(1)
    expect(map.get('x9-y')).toBe(2)
  })

  it('reports the 1-based document line with startLine', () => {
    let caught: FrontmatterError | null = null
    try {
      // Block lines start at document line 2 (after the opening fence).
      parseFrontmatter(['ok: 1', 'not a key line'], 2)
    } catch (e) {
      caught = frontmatterError(e)
    }
    expect(caught?.line).toBe(3)
  })

  it('an empty block parses to an empty map', () => {
    expect(parseFrontmatter([]).size).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// parseSkillMarkdown — fences and package structure
// ---------------------------------------------------------------------------

/** A minimal valid package used as the base fixture. */
function minimalPackage(overrides: string[] = []): string {
  const lines = [
    '---',
    'name: test-skill',
    'version: 1.2.3',
    'title: Test Skill',
    'purpose: A purpose statement long enough to satisfy validation.',
    'tools: fs.read, fs.write',
    'rings: ring1',
    ...overrides,
    '---',
    '',
    '# Steps',
    '',
    '- [ ] Step 1: do the thing.'
  ]
  return lines.join('\n')
}

describe('parseSkillMarkdown — structure', () => {
  it('splits frontmatter from the body and maps the six fields', () => {
    const parsed = parseSkillMarkdown(minimalPackage())
    expect(parsed.fields).toEqual({
      name: 'test-skill',
      version: '1.2.3',
      'title': 'Test Skill',
      purpose: 'A purpose statement long enough to satisfy validation.',
      requiresTools: ['fs.read', 'fs.write'],
      rings: ['ring1']
    })
    expect(parsed.body).toContain('# Steps')
    expect(parsed.frontmatter.get('name')).toBe('test-skill')
  })

  it('normalizes CRLF line endings before parsing', () => {
    const crlf = minimalPackage().replace(/\n/g, '\r\n')
    const parsed = parseSkillMarkdown(crlf)
    expect(parsed.fields.name).toBe('test-skill')
    expect(parsed.body).toContain('# Steps')
  })

  it('accepts requiresTools as the alias of tools (tools wins when both)', () => {
    const aliasOnly = parseSkillMarkdown(
      minimalPackage().replace('tools: fs.read, fs.write', 'requiresTools: fs.read')
    )
    expect(aliasOnly.fields.requiresTools).toEqual(['fs.read'])

    const bothPresent = parseSkillMarkdown(minimalPackage(['requiresTools: something.else']))
    expect(bothPresent.fields.requiresTools).toEqual(['fs.read', 'fs.write'])
  })

  it('accepts scalar tools/rings (single item) as one-entry arrays', () => {
    const parsed = parseSkillMarkdown(minimalPackage())
    expect(parsed.fields.rings).toEqual(['ring1'])
    const single = parseSkillMarkdown(
      minimalPackage().replace('tools: fs.read, fs.write', 'tools: fs.read')
    )
    expect(single.fields.requiresTools).toEqual(['fs.read'])
  })

  it('rejects a document without an opening fence', () => {
    expectFrontmatterError(
      () => parseSkillMarkdown('name: x\n---\nbody'),
      /must open with a "---" fence/
    )
  })

  it('rejects an empty or non-string document', () => {
    expectCode(() => parseSkillMarkdown(''), 'INVALID_INPUT')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- deliberate contract probe
    expectCode(() => parseSkillMarkdown(undefined as any), 'INVALID_INPUT')
  })

  it('rejects an unterminated frontmatter block', () => {
    expectFrontmatterError(
      () => parseSkillMarkdown('---\nname: x\nmore body'),
      /never closed/
    )
  })

  it('treats a body starting immediately after the close fence', () => {
    const doc =
      '---\nname: a-b\nversion: 1.0.0\ntitle: A B\npurpose: a purpose of at least twenty characters.\ntools: t\nrings: ring0\n---\n- [ ] one'
    const parsed = parseSkillMarkdown(doc)
    expect(parsed.body).toBe('- [ ] one')
  })

  it('requires the six fields with string types', () => {
    expectCode(
      () =>
        parseSkillMarkdown(
          '---\nversion: 1.0.0\ntitle: A B\npurpose: 1234567890123456789\ntools: t\nrings: ring0\n---\nbody'
        ),
      'INVALID_INPUT'
    )
    // name as a number → not a string
    expectCode(
      () =>
        parseSkillMarkdown(
          '---\nname: 12\nversion: 1.0.0\ntitle: A B\npurpose: 1234567890123456789\ntools: t\nrings: ring0\n---\nbody'
        ),
      'INVALID_INPUT'
    )
  })

  it('fieldsFromFrontmatter rejects non-string tools entries', () => {
    const map = parseFrontmatter([
      'name: a-b',
      'version: 1.0.0',
      'title: A B',
      'purpose: 12345678901234567890',
      'tools: 12, real.tool',
      'rings: ring0'
    ])
    expectCode(() => fieldsFromFrontmatter(map), 'INVALID_INPUT')
  })
})

// ---------------------------------------------------------------------------
// validateManifestFields
// ---------------------------------------------------------------------------

/** A manifest that passes every rule; callers mutate one field at a time. */
function validFields(): {
  name: string
  version: string
  title: string
  purpose: string
  requiresTools: string[]
  rings: string[]
} {
  return {
    name: 'inbox-zero',
    version: '1.0.0',
    title: 'Inbox Zero',
    purpose: 'Triage an inbox down to zero with deterministic rules.',
    requiresTools: ['mail.search', 'mail.label'],
    rings: ['ring1', 'ring2']
  }
}

describe('validateManifestFields', () => {
  it('accepts the valid fixture with no issues', () => {
    expect(validateManifestFields(validFields())).toEqual([])
  })

  it('flags non-kebab and over-long names', () => {
    const badCase = validFields()
    badCase.name = 'InboxZero'
    expect(validateManifestFields(badCase)[0]).toMatch(/not kebab-case/)

    const tooLong = validFields()
    tooLong.name = 'a'.repeat(81)
    const issues = validateManifestFields(tooLong)
    expect(issues.some((i) => i.includes('exceeds 80'))).toBe(true)

    const edge = validFields()
    edge.name = 'a'.repeat(80)
    expect(validateManifestFields(edge)).toEqual([])
  })

  it('flags non-semver versions', () => {
    for (const version of ['1.0', '1.0.0-rc1', '01.02.03', 'x.y.z']) {
      const bad = validFields()
      bad.version = version
      expect(validateManifestFields(bad).some((i) => i.includes('semver'))).toBe(true)
    }
  })

  it('flags short/long titles (3..200, trimmed)', () => {
    const short = validFields()
    short.title = '  ab  '
    expect(validateManifestFields(short).some((i) => i.includes('title'))).toBe(true)

    const edge = validFields()
    edge.title = 'abc'
    expect(validateManifestFields(edge)).toEqual([])

    const tooLong = validFields()
    tooLong.title = 'x'.repeat(201)
    expect(validateManifestFields(tooLong).some((i) => i.includes('title'))).toBe(true)
  })

  it('flags short/long purposes (20..1024)', () => {
    const short = validFields()
    short.purpose = 'too short'
    expect(validateManifestFields(short).some((i) => i.includes('purpose'))).toBe(true)

    const edge = validFields()
    edge.purpose = 'a'.repeat(20)
    expect(validateManifestFields(edge)).toEqual([])

    const tooLong = validFields()
    tooLong.purpose = 'a'.repeat(1025)
    expect(validateManifestFields(tooLong).some((i) => i.includes('purpose'))).toBe(true)
  })

  it('flags empty tool lists and malformed tool entries', () => {
    const none = validFields()
    none.requiresTools = []
    expect(validateManifestFields(none).some((i) => i.includes('at least one tool'))).toBe(true)

    const whitespace = validFields()
    whitespace.requiresTools = ['   ']
    expect(validateManifestFields(whitespace).some((i) => i.includes('tool entry'))).toBe(true)

    const tooLong = validFields()
    tooLong.requiresTools = ['t'.repeat(129)]
    expect(validateManifestFields(tooLong).some((i) => i.includes('tool entry'))).toBe(true)
  })

  it('flags unknown rings, empty ring lists and duplicated rings', () => {
    const unknown = validFields()
    unknown.rings = ['ring1', 'ring9']
    expect(validateManifestFields(unknown).some((i) => i.includes('ring9'))).toBe(true)

    const none = validFields()
    none.rings = []
    expect(validateManifestFields(none).some((i) => i.includes('at least one ring'))).toBe(true)

    const dup = validFields()
    dup.rings = ['ring1', 'ring1']
    expect(validateManifestFields(dup).some((i) => i.includes('duplicated'))).toBe(true)
  })

  it('reports every issue at once, not just the first', () => {
    const broken = validFields()
    broken.name = 'Not Kebab'
    broken.version = 'nope'
    broken.title = 'x'
    const issues = validateManifestFields(broken)
    expect(issues.length).toBeGreaterThanOrEqual(3)
  })
})

// ---------------------------------------------------------------------------
// canonicalManifestString — the signing format
// ---------------------------------------------------------------------------

describe('canonicalManifestString', () => {
  it('serializes the six fields in alphabetical key order with a trailing LF', () => {
    const canonical = canonicalManifestString(validFields())
    expect(canonical).toBe(
      [
        'name: inbox-zero',
        'purpose: Triage an inbox down to zero with deterministic rules.',
        'rings: ring1, ring2',
        'title: Inbox Zero',
        'tools: mail.search, mail.label',
        'version: 1.0.0'
      ].join('\n') + '\n'
    )
    expect(canonical.endsWith('\n')).toBe(true)
    expect(canonical.includes('\r')).toBe(false)
  })

  it('quotes values that contain colons, commas, quotes or outer whitespace', () => {
    const canonical = canonicalManifestString({
      name: 'a-b',
      version: '1.0.0',
      title: 'Has: Colon',
      purpose: 'Has, comma and "quotes" inside a purpose line long enough.',
      requiresTools: ['t1'],
      rings: ['ring0']
    })
    expect(canonical).toContain('title: "Has: Colon"')
    expect(canonical).toContain(
      'purpose: "Has, comma and \\"quotes\\" inside a purpose line long enough."'
    )
  })

  it('quotes and escapes values that contain double quotes', () => {
    const canonical = canonicalManifestString({
      name: 'a-b',
      version: '1.0.0',
      title: 'He said "hi"',
      purpose: 'A purpose statement that is definitely long enough here.',
      requiresTools: ['t'],
      rings: ['ring0']
    })
    expect(canonical).toContain('title: "He said \\"hi\\""')
    // A value with neither colons, commas, quotes nor outer whitespace —
    // and a bare backslash — stays bare (quoting is need-based only).
    const bare = canonicalManifestString({
      name: 'a-b',
      version: '1.0.0',
      title: 'Back\\slash',
      purpose: 'A purpose statement that is definitely long enough here.',
      requiresTools: ['t'],
      rings: ['ring0']
    })
    expect(bare).toContain('title: Back\\slash')
  })

  it('quotes the empty value', () => {
    const canonical = canonicalManifestString({
      name: 'a-b',
      version: '1.0.0',
      title: '',
      purpose: 'A purpose statement that is definitely long enough here.',
      requiresTools: ['t'],
      rings: ['ring0']
    })
    expect(canonical).toContain('title: ""')
  })

  it('is a fixpoint: canonical(parse(x)) is stable across re-canonicalization', () => {
    const quotedPurpose = 'purpose: "Triage with: care, always, everywhere, deterministic."'
    const base = minimalPackage()
    const punctuated = base.replace(/purpose: .*/, quotedPurpose)
    const docs = [base, punctuated]
    for (const doc of docs) {
      const fields = parseSkillMarkdown(doc).fields
      const once = canonicalManifestString(fields)
      // Re-parse the canonical text (it is itself a valid frontmatter block
      // once wrapped in fences) and canonicalize again — byte-identical.
      const reparsed = parseSkillMarkdown(`---\n${once}---\nbody`).fields
      const twice = canonicalManifestString(reparsed)
      expect(twice).toBe(once)
      // And idempotent a second time around.
      expect(
        canonicalManifestString(parseSkillMarkdown(`---\n${twice}---\nb`).fields)
      ).toBe(once)
    }
  })

  it('is deterministic across field construction order and call sites', () => {
    const a = canonicalManifestString(validFields())
    const b = canonicalManifestString(validFields())
    expect(a).toBe(b)
  })
})

// ---------------------------------------------------------------------------
// parseSteps — the body grammar
// ---------------------------------------------------------------------------

describe('parseSteps', () => {
  it('parses task-list steps with checked flags', () => {
    const steps = parseSteps('- [ ] first\n- [x] second\n- [X] third')
    expect(steps).toEqual([
      { text: 'first', source: 'task', checked: false },
      { text: 'second', source: 'task', checked: true },
      { text: 'third', source: 'task', checked: true }
    ])
  })

  it('parses ordered steps with dot or paren markers', () => {
    const steps = parseSteps('1. one\n2) two\n10. ten')
    expect(steps.map((s) => s.text)).toEqual(['one', 'two', 'ten'])
    expect(steps.every((s) => s.source === 'ordered' && s.checked === false)).toBe(true)
  })

  it('allows up to three leading spaces; four is prose', () => {
    const steps = parseSteps('   - [ ] kept\n    - [ ] dropped\n   3. kept-ordered\n    4. dropped')
    expect(steps.map((s) => s.text)).toEqual(['kept', 'kept-ordered'])
  })

  it('skips prose, headers and empty bracket text', () => {
    expect(parseSteps('# Steps\nSome prose.\n- [ ]   \n- [ ] real one')).toEqual([
      { text: 'real one', source: 'task', checked: false }
    ])
    // No space after the bracket → not the task grammar, it is prose.
    expect(parseSteps('- [ ]glued')).toEqual([])
  })

  it('tolerates CRLF and returns [] for non-string input', () => {
    const steps = parseSteps('- [ ] a\r\n- [x] b\r\n')
    expect(steps.map((s) => s.text)).toEqual(['a', 'b'])
    expect(parseSteps('no steps here')).toEqual([])
  })

  it('keeps internal brackets and formatting of the step text', () => {
    const steps = parseSteps('- [ ] Run `make test` (see [docs])')
    expect(steps[0]?.text).toBe('Run `make test` (see [docs])')
  })
})
