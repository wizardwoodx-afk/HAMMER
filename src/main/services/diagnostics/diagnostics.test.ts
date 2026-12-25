import { describe, expect, it } from 'vitest'
import {
  DiagnosticRegistry,
  formatDiagnosticReport,
  runDiagnosticCheck,
  type DiagnosticCheckSpec
} from './registry'
import { createDefaultDiagnostics } from './index'
import {
  createToolRegistrySuite,
  toolRegistrySuite,
  type ToolCatalogSnapshot
} from './suites/toolRegistry'
import type { DiagnosticCheck, DiagnosticStatus, DiagnosticSuite } from './types'

function check(id: string, status: DiagnosticStatus, category: DiagnosticSuite['category'] = 'tools'): DiagnosticCheck {
  return {
    id,
    name: id,
    category,
    status,
    durationMs: 0,
    detail: id
  }
}

function suite(id: string, checks: readonly DiagnosticCheck[], category: DiagnosticSuite['category'] = 'tools'): DiagnosticSuite {
  return {
    id,
    name: id,
    category,
    checks: async () => checks
  }
}

describe('runDiagnosticCheck', () => {
  it('treats a returned string as a bare pass and records measured duration', async () => {
    const result = await runDiagnosticCheck({
      id: 'ok',
      name: 'ok',
      category: 'integrity',
      run: () => 'all good'
    })
    expect(result.status).toBe('pass')
    expect(result.detail).toBe('all good')
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('carries warn, skip, and metrics from an outcome object', async () => {
    const warn = await runDiagnosticCheck({
      id: 'warn',
      name: 'warn',
      category: 'integrity',
      run: () => ({ status: 'warn', detail: 'soft deviation', metrics: { count: 3 } })
    })
    expect(warn.status).toBe('warn')
    expect(warn.metrics).toEqual({ count: 3 })

    const skipped = await runDiagnosticCheck({
      id: 'skip',
      name: 'skip',
      category: 'integrity',
      run: () => ({ status: 'skip', detail: 'unavailable' })
    })
    expect(skipped.status).toBe('skip')
    expect(skipped.metrics).toBeUndefined()
  })

  it('converts a thrown error into a failed check', async () => {
    const result = await runDiagnosticCheck({
      id: 'throws',
      name: 'throws',
      category: 'integrity',
      run: () => {
        throw new Error('broken contract')
      }
    })
    expect(result.status).toBe('fail')
    expect(result.detail).toBe('broken contract')
  })

  it('bounds a hung body with the per-check timeout and names the budget', async () => {
    const result = await runDiagnosticCheck({
      id: 'hung',
      name: 'hung',
      category: 'integrity',
      timeoutMs: 5,
      run: () => new Promise<void>(() => undefined)
    })
    expect(result.status).toBe('fail')
    expect(result.detail).toContain('5ms budget')
  })

  it('honours the default timeout when a spec does not override it', async () => {
    const spec: DiagnosticCheckSpec = {
      id: 'hungDefault',
      name: 'hungDefault',
      category: 'integrity',
      run: () => new Promise<void>(() => undefined)
    }
    const result = await runDiagnosticCheck(spec, 5)
    expect(result.detail).toContain('5ms budget')
  })

  it('does not time out a check that settles before its budget', async () => {
    const result = await runDiagnosticCheck({
      id: 'fast',
      name: 'fast',
      category: 'integrity',
      timeoutMs: 1_000,
      run: () => Promise.resolve('quick')
    })
    expect(result.status).toBe('pass')
  })
})

describe('DiagnosticRegistry', () => {
  it('runs suites in registration order and keeps their check order', async () => {
    const registry = new DiagnosticRegistry()
      .register(suite('first', [check('first.a', 'pass'), check('first.b', 'warn')]))
      .register(suite('second', [check('second.a', 'skip')]))

    const report = await registry.runAll()
    expect(report.checks.map((item) => item.id)).toEqual(['first.a', 'first.b', 'second.a'])
    expect(registry.list().map((item) => item.id)).toEqual(['first', 'second'])
  })

  it('replaces a re-registered suite without moving it in the order', async () => {
    const registry = new DiagnosticRegistry()
      .register(suite('first', [check('first.old', 'pass')]))
      .register(suite('second', [check('second.a', 'pass')]))
      .register(suite('first', [check('first.new', 'pass')]))

    const report = await registry.runAll()
    expect(report.checks.map((item) => item.id)).toEqual(['first.new', 'second.a'])
  })

  it('filters by category at both suite and check level', async () => {
    const registry = new DiagnosticRegistry()
      .register(suite('toolsSuite', [check('tools.a', 'pass'), check('runtime.a', 'pass', 'runtime')]))
      .register(suite('runtimeSuite', [check('runtime.b', 'pass')], 'runtime'))

    const report = await registry.runAll({ categories: ['tools'] })
    expect(report.checks.map((item) => item.id)).toEqual(['tools.a'])
  })

  it('aggregates pass, warn, fail, and skip into the summary and verdict', async () => {
    const registry = new DiagnosticRegistry().register(
      suite('mixed', [
        check('mixed.p1', 'pass'),
        check('mixed.p2', 'pass'),
        check('mixed.w', 'warn'),
        check('mixed.f', 'fail'),
        check('mixed.s', 'skip')
      ])
    )
    const report = await registry.runAll()
    expect(report.summary).toEqual({ pass: 2, warn: 1, fail: 1, skip: 1 })
    expect(report.overall).toBe('unhealthy')
    expect(report.endedAt).toBeGreaterThanOrEqual(report.startedAt)
    expect(formatDiagnosticReport(report)).toContain('[FAIL] mixed.f')
  })

  it('reports a degraded verdict when there are warnings but no failures', async () => {
    const report = await new DiagnosticRegistry()
      .register(suite('soft', [check('soft.w', 'warn'), check('soft.s', 'skip')]))
      .runAll()
    expect(report.overall).toBe('degraded')
  })

  it('reports a healthy verdict when nothing failed or warned', async () => {
    const report = await new DiagnosticRegistry()
      .register(suite('clean', [check('clean.p', 'pass')]))
      .runAll()
    expect(report.overall).toBe('healthy')
  })

  it('turns a throwing suite into a failed check and continues with later suites', async () => {
    const broken: DiagnosticSuite = {
      id: 'broken',
      name: 'Broken suite',
      category: 'tools',
      checks: async () => {
        throw new Error('suite exploded')
      }
    }
    const registry = new DiagnosticRegistry()
      .register(broken)
      .register(suite('after', [check('after.p', 'pass')]))

    const report = await registry.runAll()
    expect(report.checks.map((item) => item.id)).toEqual(['suite.broken', 'after.p'])
    expect(report.checks[0]?.status).toBe('fail')
    expect(report.checks[0]?.detail).toBe('suite exploded')
    expect(report.summary.fail).toBe(1)
  })

  it('starts from an empty registry', async () => {
    const report = await new DiagnosticRegistry().runAll()
    expect(report.checks).toEqual([])
    expect(report.summary).toEqual({ pass: 0, warn: 0, fail: 0, skip: 0 })
    expect(report.overall).toBe('healthy')
  })
})

describe('toolRegistry suite', () => {
  it('is the built-in suite of the default diagnostics registry', () => {
    const registry = createDefaultDiagnostics()
    expect(registry.list().map((item) => item.id)).toEqual(['toolRegistry'])
    expect(registry.list()[0]).toBe(toolRegistrySuite)
  })

  it('checks the real builtin catalogs and reports them as passing', async () => {
    const checks = await toolRegistrySuite.checks()
    expect(checks.length).toBe(13)
    expect(new Set(checks.map((item) => item.id)).size).toBe(checks.length)
    expect(checks.every((item) => item.category === 'tools')).toBe(true)
    expect(checks.every((item) => item.status === 'pass')).toBe(true)
    expect(checks.map((item) => item.id)).toContain('tools.cowork.uniqueNames')
    expect(checks.map((item) => item.id)).toContain('tools.agent.chat.inputSchema')
    expect(checks.map((item) => item.id)).toContain('tools.cothink.riskSideEffect')
    expect(checks.map((item) => item.id)).toContain('tools.versionPolicy')
  })

  it('emits checks in a deterministic order for a fixed catalog provider', async () => {
    const provider = (): readonly ToolCatalogSnapshot[] => [
      {
        id: 'alpha',
        name: 'Alpha',
        schemaKind: 'zod',
        versionFormat: 'semver',
        tools: [
          {
            key: 'alpha.read',
            hasZodInput: true,
            hasInputContract: true,
            hasRisk: true,
            hasSideEffect: true,
            version: '1.0.0'
          }
        ]
      }
    ]
    const first = await createToolRegistrySuite(provider).checks()
    const second = await createToolRegistrySuite(provider).checks()
    expect(first.map((item) => item.id)).toEqual(second.map((item) => item.id))
    expect(first.map((item) => item.id)).toEqual([
      'tools.alpha.uniqueNames',
      'tools.alpha.inputSchema',
      'tools.alpha.riskSideEffect',
      'tools.versionPolicy'
    ])
    expect(first.every((item) => item.status === 'pass')).toBe(true)
  })

  it('detects duplicate names, missing schemas, missing risk, and bad versions', async () => {
    const bad: ToolCatalogSnapshot = {
      id: 'bad',
      name: 'Bad catalog',
      schemaKind: 'zod',
      versionFormat: 'semver',
      tools: [
        {
          key: 'bad.call',
          hasZodInput: false,
          hasInputContract: false,
          hasRisk: false,
          hasSideEffect: false,
          version: 'not-semver'
        },
        {
          key: 'bad.call',
          hasZodInput: true,
          hasInputContract: true,
          hasRisk: true,
          hasSideEffect: true,
          version: 'not-semver'
        }
      ]
    }
    const checks = await createToolRegistrySuite(() => [bad]).checks()
    const byId = new Map(checks.map((item) => [item.id, item]))

    expect(byId.get('tools.bad.uniqueNames')?.status).toBe('fail')
    expect(byId.get('tools.bad.uniqueNames')?.detail).toContain('duplicate tool names: bad.call')
    expect(byId.get('tools.bad.inputSchema')?.detail).toContain('missing zod input schema')
    expect(byId.get('tools.bad.riskSideEffect')?.detail).toContain('missing risk or side-effect declaration')
    expect(byId.get('tools.versionPolicy')?.status).toBe('fail')
    expect(byId.get('tools.versionPolicy')?.detail).toContain('duplicate version')
    expect(byId.get('tools.versionPolicy')?.detail).toContain('invalid version')
  })

  it('checks the JSON-schema input contract used by agent tools', async () => {
    const catalog: ToolCatalogSnapshot = {
      id: 'agent.test',
      name: 'Test agent catalog',
      schemaKind: 'contract',
      tools: [
        {
          key: 'read_thing',
          hasZodInput: false,
          hasInputContract: true,
          hasRisk: true,
          hasSideEffect: true
        }
      ]
    }
    const checks = await createToolRegistrySuite(() => [catalog]).checks()
    expect(checks.find((item) => item.id === 'tools.agent.test.inputSchema')?.status).toBe('pass')
    expect(checks.find((item) => item.id === 'tools.versionPolicy')?.detail).toContain('0 versioned')
  })

  it('reports a catalog provider failure as a single failed check', async () => {
    const suite = createToolRegistrySuite(() => {
      throw new Error('catalog unavailable')
    })
    const checks = await suite.checks()
    expect(checks).toHaveLength(1)
    expect(checks[0]?.id).toBe('tools.collect')
    expect(checks[0]?.status).toBe('fail')
    expect(checks[0]?.detail).toBe('catalog unavailable')
  })

  it('folds a real tool-registry run into a report', async () => {
    const report = await createDefaultDiagnostics().runAll()
    expect(report.checks.length).toBeGreaterThan(0)
    expect(report.summary.fail).toBe(0)
    expect(report.overall).toBe('healthy')
  })
})
