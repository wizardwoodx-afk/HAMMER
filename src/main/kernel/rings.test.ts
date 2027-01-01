/**
 * SelfImpulse — tests for the kernel privilege rings
 * (@main/kernel/rings).
 *
 * The ring table is the structural spine of the kernel: everything here
 * asserts the *actual* pinned tables — the surface map (46 surfaces), the
 * enforcement rule (a subject ring may invoke a surface only when its ring
 * number is ≤ the surface's required ring number), the family flags (shell,
 * GUI), the request-scoped path/domain confinement, and the fail-closed
 * `RingPolicy` defaults.
 *
 * Coverage:
 *
 * - the four-ring order, numeric mappings and their round trip;
 * - 26 spot checks of `RING_SURFACE_MAP` (shell → ring0, workspace tools →
 *   ring1, external comms/GUI → ring2, untrusted parsing/browsing → ring3)
 *   and the surface-count guard;
 * - the full 4×4 privilege matrix for three surfaces plus the
 *   "lower ring number is more privileged" rule;
 * - shell and GUI family flags, including a custom policy set that disables
 *   shell for ring0 (fail-closed flag enforcement under default flags);
 * - path containment per ring (readable vs writable roots, traversal, empty
 *   paths, mode rw vs ro) and domain confinement (wildcard, explicit lists,
 *   subdomains, air-gapped ring3, invalid domains);
 * - unknown surfaces denied structurally;
 * - `ceilingsFor` defaults and custom policies;
 * - `validateRingPolicies` rejections;
 * - `surfacesForRing` monotonic menus;
 * - fail-closed defaults: ring3 has no shell, no network, writes confined
 *   to the sandbox tmp only, and the lowest ceilings.
 */

import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildDefaultRingPolicies,
  ceilingsFor,
  checkRingAccess,
  DEFAULT_RING_POLICIES,
  describeRing,
  requiredRingFor,
  RING_ORDER,
  RING_SURFACE_COUNT,
  RING_SURFACE_MAP,
  ringDomainAllowed,
  ringFromNumber,
  ringNumber,
  surfacesForRing,
  validateRingPolicies,
  type RingRequest
} from './rings'
import type { Ring, RingPolicy } from '@shared/sovereign'
import { SelfImpulseError } from '@shared/sovereign'

/** The four rings in privilege order. */
const RINGS: readonly Ring[] = ['ring0', 'ring1', 'ring2', 'ring3']

// ---------------------------------------------------------------------------
// Ring order and numeric mappings
// ---------------------------------------------------------------------------

describe('ring order and numeric mappings', () => {
  it('orders the four rings most-privileged first', () => {
    expect(RING_ORDER).toEqual(['ring0', 'ring1', 'ring2', 'ring3'])
  })

  it('maps rings to numbers and back', () => {
    expect(RINGS.map(ringNumber)).toEqual([0, 1, 2, 3])
    expect(RINGS.map((r) => ringNumber(r)).map(ringFromNumber)).toEqual([...RINGS])
  })

  it('rejects unknown ring numbers', () => {
    expect(() => ringFromNumber(4)).toThrow(SelfImpulseError)
    expect(() => ringFromNumber(-1)).toThrow(/ring number -1 does not exist/)
    expect(() => ringFromNumber(99)).toThrow(/ring number 99 does not exist/)
  })

  it('describes every ring', () => {
    for (const ring of RINGS) {
      const text = describeRing(ring)
      expect(text.length).toBeGreaterThan(10)
      expect(text).toContain('—')
    }
    expect(describeRing('ring3')).toMatch(/Untrusted/i)
  })
})

// ---------------------------------------------------------------------------
// The pinned surface map (26 spot checks)
// ---------------------------------------------------------------------------

describe('RING_SURFACE_MAP', () => {
  const EXPECTED: ReadonlyArray<[string, Ring]> = [
    // ring0 — kernel / infrastructure
    ['shell.exec', 'ring0'],
    ['shell.spawn', 'ring0'],
    ['fs.read.system', 'ring0'],
    ['fs.write.system', 'ring0'],
    ['infra.mutate', 'ring0'],
    ['secret.read', 'ring0'],
    ['secret.rotate', 'ring0'],
    ['subagent.kill', 'ring0'],
    ['model.admin', 'ring0'],
    ['fleet.control', 'ring0'],
    ['db.migrate', 'ring0'],
    ['net.internal', 'ring0'],
    ['workspace.destroy', 'ring0'],
    // ring1 — workspace
    ['fs.read.workspace', 'ring1'],
    ['fs.write.workspace', 'ring1'],
    ['workspace.create', 'ring1'],
    ['memory.read', 'ring1'],
    ['memory.write', 'ring1'],
    ['skills.run', 'ring1'],
    ['model.call', 'ring1'],
    ['mcp.connect', 'ring1'],
    ['mcp.call', 'ring1'],
    ['search.local', 'ring1'],
    // ring2 — analysis / external comms
    ['net.fetch', 'ring2'],
    ['mail.send', 'ring2'],
    ['chat.send', 'ring2'],
    ['calendar.write', 'ring2'],
    ['browser.download', 'ring2'],
    ['a11y.snapshot', 'ring2'],
    ['a11y.click', 'ring2'],
    ['a11y.type', 'ring2'],
    ['clipboard.read', 'ring2'],
    ['clipboard.write', 'ring2'],
    ['wasm.run', 'ring2'],
    ['model.vote', 'ring2'],
    ['artifacts.publish', 'ring2'],
    // ring3 — untrusted content
    ['browser.open', 'ring3'],
    ['browser.navigate', 'ring3'],
    ['mail.parse', 'ring3'],
    ['file.parse.untrusted', 'ring3'],
    ['mcp.untrusted.call', 'ring3'],
    ['wasm.inspect', 'ring3']
  ]

  it('pins every expected surface to its ring (40 spot checks)', () => {
    for (const [surface, ring] of EXPECTED) {
      expect(RING_SURFACE_MAP[surface], `surface ${surface}`).toBe(ring)
      expect(requiredRingFor(surface)).toBe(ring)
    }
  })

  it('pins exactly 46 surfaces', () => {
    expect(RING_SURFACE_COUNT).toBe(46)
    expect(Object.keys(RING_SURFACE_MAP)).toHaveLength(46)
  })

  it('returns null for unknown surfaces', () => {
    expect(requiredRingFor('not.a.surface')).toBeNull()
    expect(requiredRingFor('')).toBeNull()
    expect(requiredRingFor('shell')).toBeNull()
    expect(requiredRingFor('fs.write.workspace.extra')).toBeNull()
  })

  it('uses every ring in the map', () => {
    const used = new Set(Object.values(RING_SURFACE_MAP))
    expect([...used].sort()).toEqual(['ring0', 'ring1', 'ring2', 'ring3'])
  })
})

// ---------------------------------------------------------------------------
// The enforcement matrix
// ---------------------------------------------------------------------------

describe('checkRingAccess — privilege matrix', () => {
  it('allows a subject ring iff its number is ≤ the required ring number', () => {
    const matrix: ReadonlyArray<[string, Ring, boolean]> = [
      // shell.exec requires ring0: only ring0 passes
      ['shell.exec', 'ring0', true],
      ['shell.exec', 'ring1', false],
      ['shell.exec', 'ring2', false],
      ['shell.exec', 'ring3', false],
      // fs.write.workspace requires ring1: ring0 and ring1 pass
      ['fs.write.workspace', 'ring0', true],
      ['fs.write.workspace', 'ring1', true],
      ['fs.write.workspace', 'ring2', false],
      ['fs.write.workspace', 'ring3', false],
      // net.fetch requires ring2: ring0..ring2 pass
      ['net.fetch', 'ring0', true],
      ['net.fetch', 'ring1', true],
      ['net.fetch', 'ring2', true],
      ['net.fetch', 'ring3', false],
      // mail.parse requires ring3: every ring passes structurally
      ['mail.parse', 'ring0', true],
      ['mail.parse', 'ring1', true],
      ['mail.parse', 'ring2', true],
      ['mail.parse', 'ring3', true]
    ]
    for (const [surface, subject, allowed] of matrix) {
      const result = checkRingAccess(subject, surface)
      expect(result.allowed, `${subject} -> ${surface}`).toBe(allowed)
      expect(result.subjectRing).toBe(subject)
      expect(result.requiredRing).toBe(RING_SURFACE_MAP[surface])
    }
  })

  it('denies underprivileged subjects with the structural reason', () => {
    const result = checkRingAccess('ring3', 'shell.exec')
    expect(result.allowed).toBe(false)
    expect(result.reason).toMatch(/requires ring0 privilege/)
    expect(result.reason).toMatch(/lower ring numbers are more privileged/)
    expect(result.requiredRing).toBe('ring0')
  })

  it('denies unknown surfaces fail-closed', () => {
    const result = checkRingAccess('ring0', 'nope.nope')
    expect(result.allowed).toBe(false)
    expect(result.reason).toMatch(/unknown surface 'nope.nope'/)
    expect(result.reason).toMatch(/structurally denied/)
    expect(result.requiredRing).toBe('ring3')
  })

  it('allows privileged subjects with the affirmative reason', () => {
    const result = checkRingAccess('ring1', 'fs.write.workspace')
    expect(result).toMatchObject({
      allowed: true,
      reason: expect.stringMatching(/ring1 may run 'fs\.write\.workspace'/),
      subjectRing: 'ring1',
      requiredRing: 'ring1'
    })
  })
})

describe('checkRingAccess — shell and GUI family flags', () => {
  it('blocks shell surfaces for rings whose policy disables shell (ring1..3 by privilege)', () => {
    // ring1 is privileged enough for no shell surface; but a custom policy
    // with ring0 shell disabled demonstrates the fail-closed flag path
    const policies = buildDefaultRingPolicies({ workspaces: '/data/workspaces', tmp: '/tmp' })
    const noShell: Readonly<Record<Ring, RingPolicy>> = {
      ...policies,
      ring0: { ...policies.ring0, shell: false }
    }
    const result = checkRingAccess('ring0', 'shell.exec', {}, noShell)
    expect(result.allowed).toBe(false)
    expect(result.reason).toMatch(/shell execution is disabled for ring0/)
  })

  it('blocks GUI surfaces for rings whose policy disables GUI', () => {
    // ring1: gui disabled by default; a11y.click requires ring2 → ring1 IS
    // privileged enough structurally, but the flag denies it
    const result = checkRingAccess('ring1', 'a11y.click')
    expect(result.allowed).toBe(false)
    expect(result.reason).toMatch(/GUI automation is disabled for ring1/)
    // ring2: gui enabled, and ring2 is exactly the required privilege
    expect(checkRingAccess('ring2', 'a11y.click').allowed).toBe(true)
    // browser.* surfaces are GUI-flagged too
    expect(checkRingAccess('ring1', 'browser.open').allowed).toBe(false)
    expect(checkRingAccess('ring2', 'browser.open').allowed).toBe(true)
    expect(checkRingAccess('ring3', 'browser.open').allowed).toBe(true)
    // ring0 has gui=true by default
    expect(checkRingAccess('ring0', 'a11y.snapshot').allowed).toBe(true)
  })
})

describe('checkRingAccess — filesystem operands', () => {
  it('confines reads to readable roots per ring', () => {
    const policies = buildDefaultRingPolicies({ workspaces: '/data/workspaces', tmp: '/tmp' })
    const inside: RingRequest = { fsPath: '/data/workspaces/alice/notes.md' }
    expect(checkRingAccess('ring1', 'fs.read.workspace', inside, policies).allowed).toBe(true)
    const outside: RingRequest = { fsPath: '/etc/passwd' }
    const denied = checkRingAccess('ring1', 'fs.read.workspace', outside, policies)
    expect(denied.allowed).toBe(false)
    expect(denied.reason).toMatch(/outside ring1's readable roots/)
  })

  it('confines writes to writable roots (ring2 writes only to tmp)', () => {
    const policies = buildDefaultRingPolicies({ workspaces: '/data/workspaces', tmp: '/tmp' })
    expect(
      checkRingAccess('ring1', 'fs.write.workspace', { fsPath: '/data/workspaces/a/x', mode: 'rw' }, policies)
        .allowed
    ).toBe(true)
    // ring2's only writable root is tmp (artifacts.publish is a ring2 surface)
    const scratch = checkRingAccess('ring2', 'artifacts.publish', { fsPath: '/tmp/scratch/x', mode: 'rw' }, policies)
    expect(scratch.allowed).toBe(true)
    const workspace = checkRingAccess('ring2', 'artifacts.publish', { fsPath: '/data/workspaces/a/x', mode: 'rw' }, policies)
    expect(workspace.allowed).toBe(false)
    expect(workspace.reason).toMatch(/outside ring2's writable roots/)
  })

  it('defaults to read mode when no mode is given', () => {
    const policies = buildDefaultRingPolicies({ workspaces: '/data/workspaces', tmp: '/tmp' })
    // no mode → ro: ring2 may read workspaces (readable) but the same path
    // with mode rw is outside its writable roots
    const read = checkRingAccess('ring2', 'artifacts.publish', { fsPath: '/data/workspaces/a' }, policies)
    expect(read.allowed).toBe(true)
    const write = checkRingAccess('ring2', 'artifacts.publish', { fsPath: '/data/workspaces/a', mode: 'rw' }, policies)
    expect(write.allowed).toBe(false)
  })

  it('rejects traversal and empty paths before resolution', () => {
    const policies = buildDefaultRingPolicies({ workspaces: '/data/workspaces', tmp: '/tmp' })
    const traversal = checkRingAccess(
      'ring1',
      'fs.read.workspace',
      { fsPath: '/data/workspaces/../secrets' },
      policies
    )
    expect(traversal.allowed).toBe(false)
    expect(traversal.reason).toMatch(/contains a '\.\.' segment/)
    const empty = checkRingAccess('ring1', 'fs.read.workspace', { fsPath: '' }, policies)
    expect(empty.allowed).toBe(false)
    expect(empty.reason).toMatch(/empty path/)
  })

  it('confines ring3 writes to the sandbox tmp only', () => {
    const policies = buildDefaultRingPolicies({ workspaces: '/data/workspaces', tmp: '/tmp' })
    const sandbox = checkRingAccess('ring3', 'file.parse.untrusted', { fsPath: '/tmp/sandbox/blob', mode: 'rw' }, policies)
    expect(sandbox.allowed).toBe(true)
    const escape = checkRingAccess('ring3', 'file.parse.untrusted', { fsPath: '/tmp/escape', mode: 'rw' }, policies)
    expect(escape.allowed).toBe(false)
    expect(escape.reason).toMatch(/outside ring3's writable roots/)
  })
})

describe('checkRingAccess — network operands', () => {
  it('honors the wildcard domain grant', () => {
    expect(checkRingAccess('ring2', 'net.fetch', { domain: 'anything.example' }).allowed).toBe(true)
    expect(checkRingAccess('ring2', 'net.fetch', { domain: 'evil.net' }).allowed).toBe(true)
  })

  it('confines non-wildcard rings to their domain list with subdomains', () => {
    const result = checkRingAccess('ring1', 'mcp.call', { domain: 'api.slack.com' })
    expect(result.allowed).toBe(true)
    expect(checkRingAccess('ring1', 'mcp.call', { domain: 'v2.api.slack.com' }).allowed).toBe(true)
    const denied = checkRingAccess('ring1', 'mcp.call', { domain: 'slack.com' })
    expect(denied.allowed).toBe(false)
    expect(denied.reason).toMatch(/outside ring1's reachable domains/)
    expect(checkRingAccess('ring1', 'mcp.call', { domain: 'evil.net' }).allowed).toBe(false)
  })

  it('rejects invalid domains', () => {
    const result = checkRingAccess('ring2', 'net.fetch', { domain: 'https://x' })
    expect(result.allowed).toBe(false)
    expect(result.reason).toMatch(/not a valid domain/)
    expect(checkRingAccess('ring2', 'net.fetch', { domain: 'a b.c' }).allowed).toBe(false)
  })

  it('keeps ring3 air-gapped', () => {
    const result = checkRingAccess('ring3', 'mcp.untrusted.call', { domain: 'example.com' })
    expect(result.allowed).toBe(false)
    expect(result.reason).toMatch(/ring3 is air-gapped/)
  })
})

// ---------------------------------------------------------------------------
// ceilingsFor
// ---------------------------------------------------------------------------

describe('ceilingsFor', () => {
  it('returns the default ceilings per ring, strictly descending', () => {
    const defaults = RINGS.map((ring) => ceilingsFor(ring))
    expect(defaults).toEqual([
      { cpuSeconds: 3600, memoryMb: 8192 },
      { cpuSeconds: 600, memoryMb: 2048 },
      { cpuSeconds: 300, memoryMb: 1024 },
      { cpuSeconds: 60, memoryMb: 256 }
    ])
    for (let i = 1; i < defaults.length; i++) {
      const prev = defaults[i - 1] as { cpuSeconds: number; memoryMb: number }
      const curr = defaults[i] as { cpuSeconds: number; memoryMb: number }
      expect(prev.cpuSeconds).toBeGreaterThan(curr.cpuSeconds)
      expect(prev.memoryMb).toBeGreaterThan(curr.memoryMb)
    }
  })

  it('reflects custom policies', () => {
    const policies = buildDefaultRingPolicies({ workspaces: '/w', tmp: '/t' })
    const tweaked: Readonly<Record<Ring, RingPolicy>> = {
      ...policies,
      ring3: { ...policies.ring3, cpuSeconds: 12.5, memoryMb: 64 }
    }
    expect(ceilingsFor('ring3', tweaked)).toEqual({ cpuSeconds: 12.5, memoryMb: 64 })
  })
})

// ---------------------------------------------------------------------------
// RingPolicy defaults — fail-closed
// ---------------------------------------------------------------------------

describe('default RingPolicy sets', () => {
  it('anchors buildDefaultRingPolicies at the given roots', () => {
    const policies = buildDefaultRingPolicies({ workspaces: '/data/workspaces', tmp: '/scratch' })
    expect(policies.ring1.readableRoots).toEqual(['/data/workspaces', '/scratch'])
    expect(policies.ring1.writableRoots).toEqual(['/data/workspaces', '/scratch'])
    expect(policies.ring2.writableRoots).toEqual(['/scratch'])
    expect(policies.ring3.readableRoots).toEqual([join('/scratch', 'sandbox')])
    expect(policies.ring3.writableRoots).toEqual([join('/scratch', 'sandbox')])
  })

  it('is fail-closed for ring3: no shell, no network, writes only in sandbox tmp', () => {
    const ring3 = DEFAULT_RING_POLICIES.ring3
    expect(ring3.shell).toBe(false)
    expect(ring3.netDomains).toEqual([])
    const sandboxRoot = join(tmpdir(), 'sandbox')
    expect(ring3.writableRoots).toEqual([sandboxRoot])
    for (const root of ring3.writableRoots) {
      expect(root.startsWith(join(tmpdir(), 'sandbox'))).toBe(true)
    }
    // ring3 can never reach a network surface operand
    expect(ringDomainAllowed(ring3, 'example.com')).toBe(false)
  })

  it('gives only ring0 shell and the lowest ring the strictest budget', () => {
    expect(DEFAULT_RING_POLICIES.ring0.shell).toBe(true)
    expect(DEFAULT_RING_POLICIES.ring1.shell).toBe(false)
    expect(DEFAULT_RING_POLICIES.ring2.shell).toBe(false)
    expect(DEFAULT_RING_POLICIES.ring3.shell).toBe(false)
    expect(DEFAULT_RING_POLICIES.ring1.netDomains).toContain('api.github.com')
    expect(DEFAULT_RING_POLICIES.ring1.netDomains).not.toContain('*')
    expect(DEFAULT_RING_POLICIES.ring0.netDomains).toEqual(['*'])
    expect(DEFAULT_RING_POLICIES.ring2.netDomains).toEqual(['*'])
  })

  it('validates against validateRingPolicies', () => {
    expect(() => validateRingPolicies(DEFAULT_RING_POLICIES)).not.toThrow()
    const policies = buildDefaultRingPolicies({ workspaces: '/w', tmp: '/t' })
    expect(() => validateRingPolicies(policies)).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// ringDomainAllowed
// ---------------------------------------------------------------------------

describe('ringDomainAllowed', () => {
  it('treats the wildcard as unrestricted', () => {
    expect(ringDomainAllowed({ ...DEFAULT_RING_POLICIES.ring2 }, 'anything.io')).toBe(true)
  })

  it('matches explicit grants and their subdomains only', () => {
    const policy: RingPolicy = { ...DEFAULT_RING_POLICIES.ring1 }
    expect(ringDomainAllowed(policy, 'api.slack.com')).toBe(true)
    expect(ringDomainAllowed(policy, 'x.api.slack.com')).toBe(true)
    expect(ringDomainAllowed(policy, 'slack.com')).toBe(false)
    expect(ringDomainAllowed(policy, 'api.slack.com.evil.net')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// surfacesForRing
// ---------------------------------------------------------------------------

describe('surfacesForRing', () => {
  it('gives ring0 the entire menu and ring3 only its six surfaces', () => {
    const ring0 = surfacesForRing('ring0')
    expect(ring0).toHaveLength(RING_SURFACE_COUNT)
    const ring3 = surfacesForRing('ring3')
    expect(ring3).toEqual([
      'browser.navigate',
      'browser.open',
      'file.parse.untrusted',
      'mail.parse',
      'mcp.untrusted.call',
      'wasm.inspect'
    ])
  })

  it('is monotonic: higher rings can only lose surfaces', () => {
    const menus = RINGS.map((ring) => new Set(surfacesForRing(ring)))
    for (let i = 1; i < menus.length; i++) {
      const lower = menus[i - 1] as Set<string>
      const higher = menus[i] as Set<string>
      for (const surface of higher) {
        expect(lower.has(surface), `${surface} should be runnable by the more privileged ring`).toBe(true)
      }
    }
  })

  it('sorts the menu', () => {
    const menu = surfacesForRing('ring1')
    expect([...menu]).toEqual([...menu].sort())
  })
})

// ---------------------------------------------------------------------------
// validateRingPolicies
// ---------------------------------------------------------------------------

describe('validateRingPolicies', () => {
  const base = (): Record<Ring, RingPolicy> => ({
    ...buildDefaultRingPolicies({ workspaces: '/w', tmp: '/t' })
  })

  it('rejects a missing ring', () => {
    const broken: Record<Ring, RingPolicy | undefined> = base()
    delete broken.ring2
    expect(() =>
      validateRingPolicies(broken as unknown as Record<Ring, RingPolicy>)
    ).toThrow(/ring2 is missing/)
  })

  it('rejects a mismatched ring label', () => {
    const broken = base()
    broken.ring1 = { ...broken.ring1, ring: 'ring2' }
    expect(() => validateRingPolicies(broken)).toThrow(/entry for ring1 carries ring 'ring2'/)
  })

  it('rejects an empty label', () => {
    const broken = base()
    broken.ring0 = { ...broken.ring0, label: '  ' }
    expect(() => validateRingPolicies(broken)).toThrow(/ring0 needs a non-empty label/)
  })

  it('rejects empty readable roots and traversal-carrying roots', () => {
    const noRoots = base()
    noRoots.ring1 = { ...noRoots.ring1, readableRoots: [] }
    expect(() => validateRingPolicies(noRoots)).toThrow(/ring1 needs at least one readable root/)

    const traversal = base()
    traversal.ring1 = { ...traversal.ring1, readableRoots: ['/a/../b'] }
    expect(() => validateRingPolicies(traversal)).toThrow(/invalid root/)
  })

  it('rejects invalid network domains (the wildcard aside)', () => {
    const broken = base()
    broken.ring1 = { ...broken.ring1, netDomains: ['not a domain'] }
    expect(() => validateRingPolicies(broken)).toThrow(/invalid network domain/)
    const wildcard = base()
    wildcard.ring1 = { ...wildcard.ring1, netDomains: ['*'] }
    expect(() => validateRingPolicies(wildcard)).not.toThrow()
  })

  it('rejects non-boolean shell/gui flags and bad ceilings', () => {
    const shell = base()
    shell.ring0 = { ...shell.ring0, shell: 1 as unknown as boolean }
    expect(() => validateRingPolicies(shell)).toThrow(/shell\/gui must be booleans/)

    const gui = base()
    gui.ring0 = { ...gui.ring0, gui: 'yes' as unknown as boolean }
    expect(() => validateRingPolicies(gui)).toThrow(/shell\/gui must be booleans/)

    const cpu = base()
    cpu.ring0 = { ...cpu.ring0, cpuSeconds: 0 }
    expect(() => validateRingPolicies(cpu)).toThrow(/cpuSeconds must be positive/)

    const memory = base()
    memory.ring0 = { ...memory.ring0, memoryMb: 1.5 }
    expect(() => validateRingPolicies(memory)).toThrow(/memoryMb must be a positive integer/)
  })
})
