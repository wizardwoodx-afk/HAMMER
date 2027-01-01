/**
 * SelfImpulse — tests for the sandbox capability grant algebra
 * (@main/sandbox/capabilities).
 *
 * The algebra is pure, so these tests are exhaustive decision tables over
 * the four capability families:
 *
 * - filesystem containment (segmental roots, ro/rw modes, parent-dir and
 *   sibling-prefix escapes, `..` traversal in both separator shapes,
 *   absolute-vs-relative requests);
 * - network domains (exact, subdomain, nested subdomain, evil twin, empty
 *   and malformed requests, the air-gapped case);
 * - secret handles (exact-only matching);
 * - CPU / memory quotas (boundary equality, breaches, malformed numbers);
 * - `mergeGrants` (the union) and `attenuateGrants` (the intersection);
 * - `normalizeGrants` canonicalization and every `CAPABILITY_INVALID`
 *   rejection for malformed grant *sets*;
 * - the exported predicates (`isPathWithin`, `domainCovers`,
 *   `hasTraversalSegment`, `isValidDomain`) directly.
 *
 * The unknown-request-kind case asserts the documented total-decision
 * contract: a malformed request is a denial, never a crash.
 */

import { describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import {
  attenuateGrants,
  checkCapability,
  domainCovers,
  hasTraversalSegment,
  isPathWithin,
  isValidDomain,
  mergeGrants,
  normalizeGrants
} from './capabilities'
import type { CapabilityRequest } from './capabilities'
import type { CapabilityGrants } from '@shared/sovereign'
import { SelfImpulseError } from '@shared/sovereign'

/** A baseline grant set used by the decision tables. */
function grants(overrides: Partial<CapabilityGrants> = {}): CapabilityGrants {
  return {
    fsPaths: [{ path: '/work', mode: 'ro' }],
    netDomains: ['example.com'],
    secretHandles: ['vault/github'],
    cpuSeconds: 5,
    memoryMb: 256,
    timeoutMs: 10_000,
    ...overrides
  }
}

/** Asserts a denial with a reason matching `pattern`. */
function expectDeny(
  g: CapabilityGrants,
  request: CapabilityRequest,
  pattern?: RegExp
): void {
  const decision = checkCapability(g, request)
  expect(decision.allowed).toBe(false)
  if (pattern !== undefined) expect(decision.reason).toMatch(pattern)
}

/** Asserts an allowance. */
function expectAllow(g: CapabilityGrants, request: CapabilityRequest): void {
  const decision = checkCapability(g, request)
  expect(decision.allowed).toBe(true)
}

// ---------------------------------------------------------------------------
// normalizeGrants
// ---------------------------------------------------------------------------

describe('normalizeGrants', () => {
  it('canonicalizes paths, dedupes, and lets rw win over ro for the same root', () => {
    const normalized = normalizeGrants(
      grants({
        fsPaths: [
          { path: '/b/x', mode: 'ro' },
          { path: '/a', mode: 'ro' },
          { path: '/b/x', mode: 'rw' },
          { path: '/a/./sub', mode: 'rw' }
        ]
      })
    )
    expect(normalized.fsPaths).toEqual([
      // Roots normalize through `path.resolve`, which is platform-native.
      { path: resolve('/a').toLowerCase(), mode: 'ro' },
      { path: resolve('/a/sub').toLowerCase(), mode: 'rw' },
      { path: resolve('/b/x').toLowerCase(), mode: 'rw' }
    ])
  })

  it('lower-cases and dedupes domains, trims handles and sorts them', () => {
    const normalized = normalizeGrants(
      grants({
        netDomains: ['EXAMPLE.com', 'example.com', ' other.org '],
        secretHandles: ['zeta', '  alpha ', 'zeta']
      })
    )
    expect(normalized.netDomains).toEqual(['example.com', 'other.org'])
    expect(normalized.secretHandles).toEqual(['alpha', 'zeta'])
  })

  it('rejects relative roots', () => {
    expect(() => normalizeGrants(grants({ fsPaths: [{ path: 'work/x', mode: 'ro' }] }))).toThrow(
      /must be absolute/
    )
  })

  it('rejects empty and non-string roots', () => {
    expect(() => normalizeGrants(grants({ fsPaths: [{ path: '', mode: 'ro' }] }))).toThrow(/non-empty string/)
    expect(() =>
      normalizeGrants(grants({ fsPaths: [{ path: null, mode: 'ro' } as unknown as { path: string; mode: 'ro' }] }))
    ).toThrow(/non-empty string/)
  })

  it('rejects traversal inside a grant root', () => {
    expect(() => normalizeGrants(grants({ fsPaths: [{ path: '/work/../etc', mode: 'ro' }] }))).toThrow(
      /must not contain '\.\.' segments/
    )
  })

  it('rejects invalid grant modes', () => {
    expect(() =>
      normalizeGrants(grants({ fsPaths: [{ path: '/work', mode: 'wl' as unknown as 'ro' }] }))
    ).toThrow(/mode must be 'ro' or 'rw', got 'wl'/)
  })

  it('rejects malformed domain grants', () => {
    expect(() => normalizeGrants(grants({ netDomains: ['bad domain'] }))).toThrow(/not a valid domain name/)
    expect(() => normalizeGrants(grants({ netDomains: ['https://x.io'] }))).toThrow(/not a valid domain name/)
    expect(() => normalizeGrants(grants({ netDomains: [''] }))).toThrow(/not a valid domain name/)
  })

  it('rejects malformed handles', () => {
    expect(() => normalizeGrants(grants({ secretHandles: ['   '] }))).toThrow(/non-empty strings/)
    expect(() => normalizeGrants(grants({ secretHandles: ['x'.repeat(129)] }))).toThrow(/exceeds 128 characters/)
  })

  it('rejects non-positive or non-finite quotas', () => {
    expect(() => normalizeGrants(grants({ cpuSeconds: 0 }))).toThrow(/cpuSeconds must be a positive number/)
    expect(() => normalizeGrants(grants({ cpuSeconds: Number.NaN }))).toThrow(/cpuSeconds must be a positive number/)
    expect(() => normalizeGrants(grants({ cpuSeconds: -1 }))).toThrow(/cpuSeconds must be a positive number/)
    expect(() => normalizeGrants(grants({ memoryMb: 0 }))).toThrow(/memoryMb must be a positive integer/)
    expect(() => normalizeGrants(grants({ memoryMb: 1.5 }))).toThrow(/memoryMb must be a positive integer/)
    expect(() => normalizeGrants(grants({ timeoutMs: -5 }))).toThrow(/timeoutMs must be a positive integer/)
  })

  it('rejects structurally broken grant sets', () => {
    expect(() => normalizeGrants(null as unknown as CapabilityGrants)).toThrow(SelfImpulseError)
    expect(() => normalizeGrants({ ...grants(), fsPaths: 'nope' } as unknown as CapabilityGrants)).toThrow(
      /fsPaths must be an array/
    )
    expect(() => normalizeGrants({ ...grants(), netDomains: 7 } as unknown as CapabilityGrants)).toThrow(
      /netDomains must be an array/
    )
    expect(() => normalizeGrants({ ...grants(), secretHandles: {} } as unknown as CapabilityGrants)).toThrow(
      /secretHandles must be an array/
    )
  })
})

// ---------------------------------------------------------------------------
// Filesystem containment matrix
// ---------------------------------------------------------------------------

describe('fs capability decisions', () => {
  it('allows reads inside a granted root', () => {
    const g = grants({ fsPaths: [{ path: '/work', mode: 'ro' }] })
    expectAllow(g, { kind: 'fs', path: '/work', mode: 'ro' })
    expectAllow(g, { kind: 'fs', path: '/work/notes/a.md', mode: 'ro' })
    expectAllow(g, { kind: 'fs', path: '/work/a/b/c/d.txt', mode: 'ro' })
  })

  it('rejects writes against a read-only root with the violated grant named', () => {
    const g = grants({ fsPaths: [{ path: '/work', mode: 'ro' }] })
    const workRoot = resolve('/work').toLowerCase().toLowerCase()
    expectDeny(
      g,
      { kind: 'fs', path: '/work/out.txt', mode: 'rw' },
      new RegExp(`needs an 'rw' grant but '${workRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}' is read-only`)
    )
    expectAllow(g, { kind: 'fs', path: '/work/out.txt', mode: 'ro' })
  })

  it('allows both reads and writes inside an rw root', () => {
    const g = grants({ fsPaths: [{ path: '/work', mode: 'rw' }] })
    expectAllow(g, { kind: 'fs', path: '/work', mode: 'ro' })
    expectAllow(g, { kind: 'fs', path: '/work/x', mode: 'rw' })
  })

  it('allows a write under a deeper rw grant even when an ancestor is read-only', () => {
    // The ancestor sorts first; it used to deny before the rw grant was seen.
    const g = grants({
      fsPaths: [
        { path: '/work', mode: 'ro' },
        { path: '/work/out', mode: 'rw' }
      ]
    })
    expectAllow(g, { kind: 'fs', path: '/work/out/report.txt', mode: 'rw' })
    // The ancestor's read-only ceiling still holds outside the deeper grant.
    expectDeny(g, { kind: 'fs', path: '/work/other.txt', mode: 'rw' }, /read-only/)
  })

  it('rejects the parent directory of a granted root', () => {
    const g = grants({ fsPaths: [{ path: '/work/sub', mode: 'rw' }] })
    expectDeny(g, { kind: 'fs', path: '/work', mode: 'ro' }, /outside every granted root/)
    expectDeny(g, { kind: 'fs', path: '/', mode: 'ro' }, /outside every granted root/)
  })

  it('rejects sibling prefixes (segmental, not textual, containment)', () => {
    const g = grants({ fsPaths: [{ path: '/work', mode: 'rw' }] })
    expectDeny(g, { kind: 'fs', path: '/workers', mode: 'ro' }, /outside every granted root/)
    expectDeny(g, { kind: 'fs', path: '/workshop/x', mode: 'ro' }, /outside every granted root/)
  })

  it('rejects .. escapes before resolution — even ones that would land inside the root', () => {
    const g = grants({ fsPaths: [{ path: '/work', mode: 'rw' }] })
    expectDeny(g, { kind: 'fs', path: '/work/../etc/passwd', mode: 'ro' }, /contains a '\.\.' segment/)
    expectDeny(g, { kind: 'fs', path: '/work/sub/../../work/inside.txt', mode: 'ro' }, /contains a '\.\.' segment/)
  })

  it('rejects symlink-shaped backslash traversal segments', () => {
    const g = grants({ fsPaths: [{ path: '/work', mode: 'rw' }] })
    expectDeny(g, { kind: 'fs', path: '/work/x/..\\y', mode: 'ro' }, /contains a '\.\.' segment/)
    expectDeny(g, { kind: 'fs', path: '/work/..\\../etc', mode: 'ro' }, /contains a '\.\.' segment/)
    // a lone '..file' name is NOT a traversal segment
    expectAllow(g, { kind: 'fs', path: '/work/..hidden', mode: 'ro' })
  })

  it('rejects relative and empty request paths', () => {
    const g = grants({ fsPaths: [{ path: '/work', mode: 'rw' }] })
    expectDeny(g, { kind: 'fs', path: 'work/a', mode: 'ro' }, /must be an absolute path/)
    expectDeny(g, { kind: 'fs', path: '', mode: 'ro' }, /non-empty string/)
  })

  it('reports air-gapped sandboxes distinctly from out-of-root requests', () => {
    const g = grants({ fsPaths: [] })
    expectDeny(g, { kind: 'fs', path: '/work', mode: 'ro' }, /no filesystem grants were issued/)
    const rooted = grants()
    expectDeny(rooted, { kind: 'fs', path: '/elsewhere', mode: 'ro' }, /outside every granted root/)
  })

  it('serves a read from any covering root regardless of order', () => {
    const g = grants({
      fsPaths: [
        { path: '/work/deep/ro-area', mode: 'ro' },
        { path: '/work', mode: 'rw' }
      ]
    })
    expectAllow(g, { kind: 'fs', path: '/work/deep/ro-area/file', mode: 'ro' })
    expectAllow(g, { kind: 'fs', path: '/work/other/file', mode: 'rw' })
  })
})

// ---------------------------------------------------------------------------
// Network domain matrix
// ---------------------------------------------------------------------------

describe('net capability decisions', () => {
  it('allows the exact granted domain', () => {
    expectAllow(grants(), { kind: 'net', domain: 'example.com' })
  })

  it('allows subdomains of the granted domain, at any depth', () => {
    expectAllow(grants(), { kind: 'net', domain: 'a.example.com' })
    expectAllow(grants(), { kind: 'net', domain: 'x.a.example.com' })
  })

  it('rejects the evil twin example.com.evil.net', () => {
    expectDeny(grants(), { kind: 'net', domain: 'example.com.evil.net' }, /outside every granted domain/)
  })

  it('rejects unrelated and lookalike domains', () => {
    expectDeny(grants(), { kind: 'net', domain: 'notexample.com' }, /outside every granted domain/)
    expectDeny(grants(), { kind: 'net', domain: 'evil.com' }, /outside every granted domain/)
  })

  it('rejects empty and malformed domain requests', () => {
    expectDeny(grants(), { kind: 'net', domain: '' }, /non-empty string/)
    expectDeny(grants(), { kind: 'net', domain: '   ' }, /non-empty string/)
    expectDeny(grants(), { kind: 'net', domain: 'https://example.com' }, /not a valid domain name/)
    expectDeny(grants(), { kind: 'net', domain: 'example.com:443' }, /not a valid domain name/)
    expectDeny(grants(), { kind: 'net', domain: 'exa mple.com' }, /not a valid domain name/)
  })

  it('normalizes case and the trailing root dot before matching', () => {
    expectAllow(grants(), { kind: 'net', domain: 'EXAMPLE.com' })
    expectAllow(grants(), { kind: 'net', domain: 'A.Example.COM.' })
  })

  it('treats a grant for a subdomain as covering itself and its own subdomains only', () => {
    const g = grants({ netDomains: ['a.example.com'] })
    expectAllow(g, { kind: 'net', domain: 'a.example.com' })
    expectAllow(g, { kind: 'net', domain: 'b.a.example.com' })
    expectAllow(g, { kind: 'net', domain: 'deep.b.a.example.com' })
    expectDeny(g, { kind: 'net', domain: 'example.com' }, /outside every granted domain/)
    expectDeny(g, { kind: 'net', domain: 'c.example.com' }, /outside every granted domain/)
  })

  it('reports the air-gapped case distinctly', () => {
    expectDeny(grants({ netDomains: [] }), { kind: 'net', domain: 'example.com' }, /air-gapped/)
  })

  it('matches one of several grants', () => {
    const g = grants({ netDomains: ['api.github.com', 'registry.npmjs.org'] })
    expectAllow(g, { kind: 'net', domain: 'api.github.com' })
    expectAllow(g, { kind: 'net', domain: 'registry.npmjs.org' })
    expectDeny(g, { kind: 'net', domain: 'github.com' }, /outside every granted domain/)
  })
})

// ---------------------------------------------------------------------------
// Secret handles
// ---------------------------------------------------------------------------

describe('secret capability decisions', () => {
  it('matches granted handles exactly', () => {
    expectAllow(grants(), { kind: 'secret', handle: 'vault/github' })
  })

  it('rejects every non-exact handle', () => {
    expectDeny(grants(), { kind: 'secret', handle: 'vault/github2' }, /was not granted/)
    expectDeny(grants(), { kind: 'secret', handle: 'vault' }, /was not granted/)
    expectDeny(grants(), { kind: 'secret', handle: 'github' }, /was not granted/)
    expectDeny(grants(), { kind: 'secret', handle: 'GITHUB' }, /was not granted/)
  })

  it('trims the requested handle before the exact comparison', () => {
    expectAllow(grants(), { kind: 'secret', handle: '  vault/github  ' })
  })

  it('rejects empty and oversized handles', () => {
    expectDeny(grants(), { kind: 'secret', handle: '' }, /non-empty string/)
    expectDeny(grants(), { kind: 'secret', handle: 'x'.repeat(129) }, /exceeds 128 characters/)
  })

  it('reports which handles were granted in the denial reason', () => {
    expectDeny(grants(), { kind: 'secret', handle: 'nope' }, /granted: vault\/github/)
  })
})

// ---------------------------------------------------------------------------
// CPU and memory quotas
// ---------------------------------------------------------------------------

describe('cpu and memory quota decisions', () => {
  it('allows requests within the quota, including the boundary', () => {
    expectAllow(grants(), { kind: 'cpu', seconds: 5 })
    expectAllow(grants(), { kind: 'cpu', seconds: 4.9 })
    expectAllow(grants(), { kind: 'cpu', seconds: 0.001 })
    expectAllow(grants(), { kind: 'memory', mb: 256 })
    expectAllow(grants(), { kind: 'memory', mb: 1 })
  })

  it('denies breaches with the violated quota named', () => {
    expectDeny(grants(), { kind: 'cpu', seconds: 5.1 }, /cpu request 5.1s exceeds the 5s budget/)
    expectDeny(grants(), { kind: 'memory', mb: 257 }, /memory request 257MB exceeds the 256MB ceiling/)
  })

  it('denies malformed numbers', () => {
    expectDeny(grants(), { kind: 'cpu', seconds: 0 }, /positive number of seconds/)
    expectDeny(grants(), { kind: 'cpu', seconds: -3 }, /positive number of seconds/)
    expectDeny(grants(), { kind: 'cpu', seconds: Number.NaN }, /positive number of seconds/)
    expectDeny(grants(), { kind: 'cpu', seconds: Number.POSITIVE_INFINITY }, /positive number of seconds/)
    expectDeny(grants(), { kind: 'memory', mb: 0 }, /positive number of megabytes/)
    expectDeny(grants(), { kind: 'memory', mb: -8 }, /positive number of megabytes/)
    expectDeny(grants(), { kind: 'memory', mb: Number.NaN }, /positive number of megabytes/)
  })
})

// ---------------------------------------------------------------------------
// merge = union
// ---------------------------------------------------------------------------

describe('mergeGrants', () => {
  const a: CapabilityGrants = grants({
    fsPaths: [
      { path: '/work', mode: 'rw' },
      { path: '/logs', mode: 'ro' }
    ],
    netDomains: ['example.com'],
    secretHandles: ['h1', 'h2'],
    cpuSeconds: 10,
    memoryMb: 512,
    timeoutMs: 1_000
  })
  const b: CapabilityGrants = grants({
    fsPaths: [
      { path: '/work', mode: 'ro' },
      { path: '/tmp', mode: 'rw' }
    ],
    netDomains: ['other.org', 'example.com'],
    secretHandles: ['h2', 'h3'],
    cpuSeconds: 20,
    memoryMb: 256,
    timeoutMs: 5_000
  })

  it('unions filesystem roots with rw winning over ro on the same root', () => {
    const merged = mergeGrants(a, b)
    expect(merged.fsPaths).toEqual([
      { path: resolve('/logs').toLowerCase(), mode: 'ro' },
      { path: resolve('/tmp').toLowerCase(), mode: 'rw' },
      { path: resolve('/work').toLowerCase(), mode: 'rw' }
    ])
  })

  it('unions domains and handles', () => {
    const merged = mergeGrants(a, b)
    expect(merged.netDomains).toEqual(['example.com', 'other.org'])
    expect(merged.secretHandles).toEqual(['h1', 'h2', 'h3'])
  })

  it('takes the maximum of every quota', () => {
    const merged = mergeGrants(a, b)
    expect(merged.cpuSeconds).toBe(20)
    expect(merged.memoryMb).toBe(512)
    expect(merged.timeoutMs).toBe(5_000)
  })

  it('is idempotent for identical sets', () => {
    const merged = mergeGrants(a, a)
    expect(merged).toEqual(normalizeGrants(a))
  })

  it('serves requests that only one side could satisfy', () => {
    const merged = mergeGrants(a, b)
    expectAllow(merged, { kind: 'fs', path: '/tmp/x', mode: 'rw' })
    expectAllow(merged, { kind: 'net', domain: 'other.org' })
    expectAllow(merged, { kind: 'net', domain: 'sub.example.com' })
    expectAllow(merged, { kind: 'secret', handle: 'h3' })
    expectAllow(merged, { kind: 'cpu', seconds: 20 })
  })
})

// ---------------------------------------------------------------------------
// attenuate = intersection
// ---------------------------------------------------------------------------

describe('attenuateGrants', () => {
  it('intersects filesystem roots: the deeper root survives with the tighter mode', () => {
    const a: CapabilityGrants = grants({ fsPaths: [{ path: '/work', mode: 'rw' }] })
    const b: CapabilityGrants = grants({ fsPaths: [{ path: '/work/sub', mode: 'rw' }] })
    const attenuated = attenuateGrants(a, b)
    expect(attenuated.fsPaths).toEqual([{ path: resolve('/work/sub').toLowerCase(), mode: 'rw' }])
  })

  it('downgrades rw to ro when the weaker grant covers the same root', () => {
    const a: CapabilityGrants = grants({ fsPaths: [{ path: '/work', mode: 'rw' }] })
    const b: CapabilityGrants = grants({ fsPaths: [{ path: '/work', mode: 'ro' }] })
    const attenuated = attenuateGrants(a, b)
    expect(attenuated.fsPaths).toEqual([{ path: resolve('/work').toLowerCase(), mode: 'ro' }])
  })

  it('drops disjoint roots entirely', () => {
    const a: CapabilityGrants = grants({ fsPaths: [{ path: '/work', mode: 'rw' }] })
    const b: CapabilityGrants = grants({ fsPaths: [{ path: '/other', mode: 'rw' }] })
    expect(attenuateGrants(a, b).fsPaths).toEqual([])
  })

  it('removes net domains outside the intersection, keeping the more specific', () => {
    const a: CapabilityGrants = grants({ netDomains: ['example.com'] })
    const b: CapabilityGrants = grants({ netDomains: ['a.example.com'] })
    const attenuated = attenuateGrants(a, b)
    expect(attenuated.netDomains).toEqual(['a.example.com'])
    expectAllow(attenuated, { kind: 'net', domain: 'a.example.com' })
    expectDeny(attenuated, { kind: 'net', domain: 'example.com' }, /air-gapped|outside/)
  })

  it('drops unrelated domains — no intersection can legitimize the evil twin', () => {
    const a: CapabilityGrants = grants({ netDomains: ['example.com'] })
    const b: CapabilityGrants = grants({ netDomains: ['evil.net', 'example.com.evil.net'] })
    expect(attenuateGrants(a, b).netDomains).toEqual([])
  })

  it('keeps only shared secret handles', () => {
    const a: CapabilityGrants = grants({ secretHandles: ['h1', 'h2'] })
    const b: CapabilityGrants = grants({ secretHandles: ['h2', 'h3'] })
    expect(attenuateGrants(a, b).secretHandles).toEqual(['h2'])
  })

  it('takes the minimum of every quota', () => {
    const a: CapabilityGrants = grants({ cpuSeconds: 10, memoryMb: 512, timeoutMs: 1_000 })
    const b: CapabilityGrants = grants({ cpuSeconds: 20, memoryMb: 256, timeoutMs: 5_000 })
    const attenuated = attenuateGrants(a, b)
    expect(attenuated.cpuSeconds).toBe(10)
    expect(attenuated.memoryMb).toBe(256)
    expect(attenuated.timeoutMs).toBe(1_000)
  })

  it('yields a set that satisfies only requests both sides would allow', () => {
    const a: CapabilityGrants = grants({
      fsPaths: [{ path: '/work', mode: 'rw' }],
      netDomains: ['example.com'],
      secretHandles: ['h1'],
      cpuSeconds: 10
    })
    const b: CapabilityGrants = grants({
      fsPaths: [{ path: '/work/ro-only', mode: 'ro' }],
      netDomains: ['a.example.com'],
      secretHandles: ['h1'],
      cpuSeconds: 2
    })
    const attenuated = attenuateGrants(a, b)
    expectAllow(attenuated, { kind: 'fs', path: '/work/ro-only/f.txt', mode: 'ro' })
    expectDeny(attenuated, { kind: 'fs', path: '/work/ro-only/f.txt', mode: 'rw' }, /read-only/)
    expectDeny(attenuated, { kind: 'fs', path: '/work/other/f.txt', mode: 'ro' }, /outside every granted root/)
    expectDeny(attenuated, { kind: 'net', domain: 'example.com' }, /air-gapped|outside/)
    expectAllow(attenuated, { kind: 'cpu', seconds: 2 })
    expectDeny(attenuated, { kind: 'cpu', seconds: 2.5 }, /exceeds the 2s budget/)
  })
})

// ---------------------------------------------------------------------------
// Unknown request kind (the total-decision contract)
// ---------------------------------------------------------------------------

describe('unknown request kinds', () => {
  it('denies a request whose kind is not one of the five', () => {
    const decision = checkCapability(grants(), { kind: 'gpu' } as unknown as CapabilityRequest)
    expect(decision.allowed).toBe(false)
    expect(decision.reason).toMatch(/unknown request kind 'gpu'/)
  })

  it('denies a request that is not an object at all', () => {
    const decision = checkCapability(grants(), 'fs' as unknown as CapabilityRequest)
    expect(decision.allowed).toBe(false)
    expect(decision.reason).toMatch(/unknown request kind/)
  })
})

// ---------------------------------------------------------------------------
// Exported predicates
// ---------------------------------------------------------------------------

describe('isPathWithin', () => {
  it('covers the root itself and proper segment children', () => {
    expect(isPathWithin('/work', '/work')).toBe(true)
    expect(isPathWithin('/work', '/work/a')).toBe(true)
    expect(isPathWithin('/work', '/work/a/b')).toBe(true)
  })

  it('never covers sibling prefixes or ancestors', () => {
    expect(isPathWithin('/work', '/workers')).toBe(false)
    expect(isPathWithin('/work', '/')).toBe(false)
    expect(isPathWithin('/work/a', '/work')).toBe(false)
  })
})

describe('domainCovers', () => {
  it('covers the exact domain and real subdomains only', () => {
    expect(domainCovers('example.com', 'example.com')).toBe(true)
    expect(domainCovers('example.com', 'a.example.com')).toBe(true)
    expect(domainCovers('example.com', 'x.a.example.com')).toBe(true)
    expect(domainCovers('example.com', 'example.com.evil.net')).toBe(false)
    expect(domainCovers('example.com', 'notexample.com')).toBe(false)
  })
})

describe('hasTraversalSegment', () => {
  it('detects .. in both separator shapes', () => {
    expect(hasTraversalSegment('/a/../b')).toBe(true)
    expect(hasTraversalSegment('/a/..\\b')).toBe(true)
    expect(hasTraversalSegment('..')).toBe(true)
    expect(hasTraversalSegment('a/..b/c')).toBe(false)
    expect(hasTraversalSegment('/a/b')).toBe(false)
    expect(hasTraversalSegment('/a/..hidden')).toBe(false)
  })
})

describe('isValidDomain', () => {
  it('accepts well-formed domains', () => {
    expect(isValidDomain('example.com')).toBe(true)
    expect(isValidDomain('a.example.com')).toBe(true)
    expect(isValidDomain('xn--80ak6aa92e.com')).toBe(true)
    expect(isValidDomain('a-b.example.co.uk')).toBe(true)
    expect(isValidDomain('EXAMPLE.COM')).toBe(true)
  })

  it('rejects malformed domains', () => {
    expect(isValidDomain('')).toBe(false)
    expect(isValidDomain('*')).toBe(false)
    expect(isValidDomain('exa mple.com')).toBe(false)
    expect(isValidDomain('example.com:443')).toBe(false)
    expect(isValidDomain('https://example.com')).toBe(false)
    expect(isValidDomain('-leading.example.com')).toBe(false)
    expect(isValidDomain('trailing-.example.com')).toBe(false)
    expect(isValidDomain('a'.repeat(64) + '.com')).toBe(false)
    expect(isValidDomain(`${'a'.repeat(250)}.com`)).toBe(false)
  })
})
