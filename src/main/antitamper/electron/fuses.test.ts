import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SelfImpulseError } from '@shared/contracts'
import {
  FUSE_ALIASES,
  PRODUCTION_FUSE_PLAN,
  requireFusePlan,
  resolveFuseName,
  verifyFusePlan,
  type FuseName
} from './fuses'

/** The build script's table, parsed from source so the two can never drift. */
function shippedFuseTable(): Record<string, boolean> {
  const source = readFileSync(join(process.cwd(), 'scripts', 'afterPack.mjs'), 'utf8')
  const table: Record<string, boolean> = {}
  for (const match of source.matchAll(/\[FuseV1Options\.(\w+)\]:\s*(true|false)/g)) {
    table[match[1] as string] = match[2] === 'true'
  }
  return table
}

describe('the production fuse plan', () => {
  it('matches the table the packaging script actually flips', () => {
    const shipped = shippedFuseTable()
    expect(Object.keys(shipped)).toHaveLength(Object.keys(PRODUCTION_FUSE_PLAN).length)
    for (const [name, state] of Object.entries(PRODUCTION_FUSE_PLAN) as Array<[FuseName, string]>) {
      expect(shipped[name], name).toBe(state === 'ON')
    }
  })

  it('verifies itself', () => {
    const report = verifyFusePlan(PRODUCTION_FUSE_PLAN)
    expect(report.problems).toEqual([])
    expect(report.ok).toBe(true)
  })

  it('keeps RunAsNode, inspector and asar defenses in their hardened state', () => {
    expect(PRODUCTION_FUSE_PLAN.RunAsNode).toBe('OFF')
    expect(PRODUCTION_FUSE_PLAN.EnableNodeOptionsEnvironmentVariable).toBe('OFF')
    expect(PRODUCTION_FUSE_PLAN.EnableNodeCliInspectArguments).toBe('OFF')
    expect(PRODUCTION_FUSE_PLAN.OnlyLoadAppFromAsar).toBe('ON')
    expect(PRODUCTION_FUSE_PLAN.EnableEmbeddedAsarIntegrityValidation).toBe('ON')
    expect(PRODUCTION_FUSE_PLAN.GrantFileProtocolExtraPrivileges).toBe('OFF')
    expect(PRODUCTION_FUSE_PLAN.EnableCookieEncryption).toBe('ON')
  })
})

describe('fuse name resolution', () => {
  it('maps aliases onto canonical names', () => {
    expect(resolveFuseName('RunAsNode')).toBe('RunAsNode')
    expect(resolveFuseName('run-as-node')).toBe('RunAsNode')
    expect(resolveFuseName('asar-integrity')).toBe('EnableEmbeddedAsarIntegrityValidation')
    expect(resolveFuseName('nonsense')).toBeNull()
    expect(Object.keys(FUSE_ALIASES).length).toBeGreaterThan(0)
  })
})

describe('verifyFusePlan', () => {
  it('reports a missing fuse as UNKNOWN and critical when it matters', () => {
    const { RunAsNode: _omitted, ...rest } = PRODUCTION_FUSE_PLAN
    const report = verifyFusePlan(rest)
    expect(report.ok).toBe(false)
    const problem = report.problems.find((entry) => entry.fuse === 'RunAsNode')
    expect(problem?.actual).toBe('UNKNOWN')
    expect(problem?.severity).toBe('critical')
  })

  it('flags RunAsNode ON as critical and voids the plan', () => {
    const report = verifyFusePlan({ ...PRODUCTION_FUSE_PLAN, RunAsNode: 'ON' })
    expect(report.ok).toBe(false)
    expect(report.problems.some((problem) => problem.fuse === 'RunAsNode' && problem.severity === 'critical')).toBe(true)
  })

  it('catches asar-only loading without asar integrity', () => {
    const report = verifyFusePlan({
      ...PRODUCTION_FUSE_PLAN,
      OnlyLoadAppFromAsar: 'ON',
      EnableEmbeddedAsarIntegrityValidation: 'OFF'
    })
    expect(report.problems.some((problem) => problem.fuse === 'EnableEmbeddedAsarIntegrityValidation')).toBe(true)
  })

  it('warns about unknown fuse keys', () => {
    const report = verifyFusePlan({ ...PRODUCTION_FUSE_PLAN, SomethingNew: 'ON' })
    const unknown = report.problems.find((problem) => problem.fuse === 'SomethingNew')
    expect(unknown?.severity).toBe('warning')
  })

  it('accepts aliased keys', () => {
    const aliased: Record<string, 'ON' | 'OFF'> = {
      runAsNode: 'OFF',
      cookieEncryption: 'ON',
      nodeOptions: 'OFF',
      nodeCliInspect: 'OFF',
      asarIntegrity: 'ON',
      onlyLoadAppFromAsar: 'ON',
      grantFileProtocolExtraPrivileges: 'OFF',
      loadBrowserProcessSpecificV8Snapshot: 'OFF'
    }
    expect(verifyFusePlan(aliased).ok).toBe(true)
  })
})

describe('requireFusePlan', () => {
  it('is silent on the plan and throws a typed error otherwise', () => {
    expect(() => requireFusePlan(PRODUCTION_FUSE_PLAN)).not.toThrow()
    try {
      requireFusePlan({ ...PRODUCTION_FUSE_PLAN, EnableNodeOptionsEnvironmentVariable: 'ON' })
      throw new Error('expected a throw')
    } catch (error) {
      expect(error).toBeInstanceOf(SelfImpulseError)
      expect((error as SelfImpulseError).code).toBe('CONFINEMENT_DENIED')
    }
  })
})
