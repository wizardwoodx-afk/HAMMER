import { describe, expect, it } from 'vitest'
import { checkSandboxPath, decodeLayered, normalizeSegments, resolveSandboxPath } from './pathSandbox'

const policy = { root: '/sandbox' }

function reasons(input: string, overrides: Record<string, unknown> = {}): readonly string[] {
  return checkSandboxPath(input, { ...policy, ...overrides }).reasons
}

describe('decodeLayered', () => {
  it('decodes until stable and reports pass count', () => {
    expect(decodeLayered('a%2fb')).toMatchObject({ decoded: 'a/b', passes: 1, failed: false })
    expect(decodeLayered('..%252fetc')).toMatchObject({ decoded: '../etc', passes: 2, failed: false })
    expect(decodeLayered('plain')).toMatchObject({ decoded: 'plain', passes: 0 })
  })

  it('reports malformed encodings rather than guessing', () => {
    expect(decodeLayered('%c0%af')).toMatchObject({ failed: true })
    // A literal percent sign is not an escape and is not suspicious.
    expect(decodeLayered('%zz')).toMatchObject({ failed: false })
    expect(decodeLayered('100%25 done')).toMatchObject({ decoded: '100% done', failed: false })
  })
})

describe('normalizeSegments', () => {
  it('resolves dot segments inside the base', () => {
    expect(normalizeSegments('a/./b/../c')).toMatchObject({ segments: ['a', 'c'], escaped: false, traversals: 1 })
  })

  it('flags escapes above the base', () => {
    expect(normalizeSegments('../../etc').escaped).toBe(true)
    expect(normalizeSegments('a/../../etc').escaped).toBe(true)
  })

  it('treats Windows dot/space variants as traversal, not names', () => {
    expect(normalizeSegments('.../x').traversals).toBe(1)
    expect(normalizeSegments('.. /x').traversals).toBe(1)
  })

  it('fails closed on segments that fold away entirely', () => {
    expect(normalizeSegments('a/ . /b').ambiguous).toBe(true)
  })
})

describe('checkSandboxPath', () => {
  it('normalizes ordinary relative paths under the root', () => {
    expect(checkSandboxPath('notes/2026/report.md', policy)).toEqual({
      allowed: true,
      reasons: [],
      normalized: '/sandbox/notes/2026/report.md'
    })
    expect(checkSandboxPath('./docs/../readme.md', policy).normalized).toBe('/sandbox/readme.md')
    expect(checkSandboxPath('a\\b\\c.txt', policy).normalized).toBe('/sandbox/a/b/c.txt')
    expect(checkSandboxPath('', policy).allowed).toBe(false)
  })

  it('rejects every traversal spelling, including layered encodings', () => {
    for (const input of [
      '../../etc/passwd',
      '..\\..\\windows\\system32',
      '%2e%2e%2fetc',
      '..%252f..%252fetc',
      'a/../../../b'
    ]) {
      expect(reasons(input), input).toContain('escapes-root')
    }
  })

  it('rejects NUL bytes, drive letters, UNC prefixes and absolute paths', () => {
    expect(reasons('a%00b')).toContain('nul-byte')
    expect(reasons('C:\\Windows\\System32')).toContain('drive-letter')
    expect(reasons('\\\\server\\share\\file')).toContain('unc-path')
    expect(reasons('/etc/passwd')).toContain('absolute-path')
  })

  it('allows absolute inputs only inside the root when configured', () => {
    const lenient = { rejectAbsolute: false }
    expect(checkSandboxPath('/sandbox/ok/file.txt', { ...policy, ...lenient }).normalized).toBe('/sandbox/ok/file.txt')
    expect(reasons('/etc/passwd', lenient)).toContain('escapes-root')
    // A UNC path stays refused even with absolute paths allowed.
    expect(reasons('\\\\server\\share', lenient)).toContain('unc-path')
  })

  it('rejects reserved device names and ambiguous segments', () => {
    expect(reasons('logs/CON.txt')).toContain('reserved-device')
    expect(reasons('nul')).toContain('reserved-device')
    expect(reasons('a/ . /b')).toContain('ambiguous-segment')
  })

  it('enforces an extension allowlist on the final segment', () => {
    const withExtensions = { allowedExtensions: ['txt', 'md'] }
    expect(reasons('payload.exe', withExtensions)).toContain('extension-not-allowed')
    expect(reasons('no-extension', withExtensions)).toContain('extension-not-allowed')
    expect(checkSandboxPath('notes.MD', { ...policy, ...withExtensions }).allowed).toBe(true)
  })

  it('resolves virtual symlinks and refuses escapes and loops', () => {
    const inside = { symlinks: { '/sandbox/link': '/sandbox/data' } }
    expect(checkSandboxPath('link/file.txt', { ...policy, ...inside }).normalized).toBe('/sandbox/data/file.txt')

    const relative = { symlinks: { '/sandbox/link': 'data/sub' } }
    expect(checkSandboxPath('link/x', { ...policy, ...relative }).normalized).toBe('/sandbox/data/sub/x')

    const escaping = { symlinks: { '/sandbox/link': '/etc' } }
    expect(reasons('link/passwd', escaping)).toContain('symlink-escape')

    const relativeEscape = { symlinks: { '/sandbox/link': '../../outside' } }
    expect(reasons('link/x', relativeEscape)).toContain('symlink-escape')

    const loop = { symlinks: { '/sandbox/a': '/sandbox/b', '/sandbox/b': '/sandbox/a' } }
    expect(reasons('a/x', loop)).toContain('symlink-loop')
  })

  it('rejects oversized and malformed inputs', () => {
    expect(reasons('a'.repeat(5000))).toContain('too-long')
    expect(reasons('%c0%af')).toContain('malformed-encoding')
    // Ordinary percent signs in file names are not an encoding attack.
    expect(checkSandboxPath('reports/100%25 done.txt', policy).normalized).toBe('/sandbox/reports/100% done.txt')
  })
})

describe('resolveSandboxPath', () => {
  it('returns the normalized path or throws the typed error', () => {
    expect(resolveSandboxPath('docs/a.txt', policy)).toBe('/sandbox/docs/a.txt')
    try {
      resolveSandboxPath('../escape', policy)
      expect.unreachable('should have thrown')
    } catch (e) {
      const error = e as { code?: string; details?: Record<string, unknown> }
      expect(error.code).toBe('CONFINEMENT_DENIED')
      expect(error.details?.['reasons']).toContain('escapes-root')
    }
  })

  it('refuses a malformed policy', () => {
    expect(() => checkSandboxPath('a', { root: '' })).toThrow(/root/)
    expect(() => checkSandboxPath(42 as never, policy)).toThrow(/string/)
  })
})
