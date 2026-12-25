/**
 * Eval report contract: per-scenario folds, flakiness, suite ordering,
 * per-criterion health and RFC 4180 export.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EvalStore } from './store'
import {
  aggregateEvalRuns,
  aggregateScenarioRuns,
  buildCsv,
  countVerdictFlips,
  criterionBreakdown,
  criterionBreakdownCsv,
  csvField,
  emptyScenarioAggregate,
  EvalReporter,
  evalRunCsv,
  flakiness,
  scenarioAggregateCsv,
  summarizeSuite
} from './report'
import { validRun } from './testkit'

const dirs: string[] = []

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'si-eval-report-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function seq(n: number): string {
  return `eval_${String(n).padStart(2, '0')}${'b'.repeat(22)}`
}

function at(n: number): string {
  return new Date(Date.UTC(2026, 11, 18, 9, 0, n)).toISOString()
}

describe('flakiness', () => {
  it('counts adjacent verdict flips over the chronological sequence', () => {
    const runs = [
      validRun({ id: seq(1), passed: true }),
      validRun({ id: seq(2), passed: false }),
      validRun({ id: seq(3), passed: true }),
      validRun({ id: seq(4), passed: true })
    ]
    expect(countVerdictFlips(runs)).toBe(2)
    expect(flakiness(runs)).toBe(0.6667)
    expect(flakiness([runs[0]])).toBe(0)
    expect(flakiness([])).toBe(0)
  })
})

describe('aggregation', () => {
  it('folds one scenario: pass rate, means and turns over completed runs', () => {
    const runs = [
      validRun({ id: seq(1), startedAt: at(1), score: 100, passed: true, turns: 2, usage: { inputTokens: 10, outputTokens: 5, costMicros: 100 } }),
      validRun({ id: seq(2), startedAt: at(2), score: 50, passed: false, turns: 4, usage: { inputTokens: 20, outputTokens: 10, costMicros: 300 } }),
      validRun({ id: seq(3), startedAt: at(3), status: 'error', score: 0, passed: false, turns: 0, usage: { inputTokens: 0, outputTokens: 0, costMicros: 0 } })
    ]
    const aggregate = aggregateScenarioRuns('engineer-fix-test', runs)
    expect(aggregate.runs).toBe(3)
    expect(aggregate.completed).toBe(2)
    expect(aggregate.errors).toBe(1)
    expect(aggregate.passes).toBe(1)
    expect(aggregate.passRate).toBe(0.3333)
    expect(aggregate.avgScore).toBe(50)
    expect(aggregate.avgCostMicros).toBe(133.3333)
    expect(aggregate.avgInputTokens).toBe(10)
    expect(aggregate.avgTurns).toBe(3)
    expect(aggregate.verdictFlips).toBe(1)
    expect(aggregate.firstRunAt).toBe(at(1))
    expect(aggregate.lastRunAt).toBe(at(3))
    expect(aggregateScenarioRuns('engineer-fix-test', [])).toEqual(
      emptyScenarioAggregate('engineer-fix-test')
    )
    expect(() => aggregateScenarioRuns('other', runs)).toThrow(/belongs to scenario/)
  })

  it('groups by scenario and orders the suite weakest-first with stable ties', () => {
    const runs = [
      validRun({ id: seq(1), scenarioId: 'alpha', scenarioName: 'Alpha', startedAt: at(1), passed: true, score: 100 }),
      validRun({ id: seq(2), scenarioId: 'beta', scenarioName: 'Beta', startedAt: at(2), passed: false, score: 20 }),
      validRun({ id: seq(3), scenarioId: 'gamma', scenarioName: 'Gamma', startedAt: at(3), passed: false, score: 90 })
    ]
    const aggregates = aggregateEvalRuns(runs)
    expect(aggregates.map((a) => a.scenarioId)).toEqual(['alpha', 'beta', 'gamma'])
    const report = summarizeSuite(aggregates, () => 0)
    expect(report.generatedAt).toBe('1970-01-01T00:00:00.000Z')
    expect(report.totals).toMatchObject({ scenarios: 3, runs: 3, passes: 1, passRate: 0.3333, avgScore: 70 })
    expect(report.totals.weakestFirst.map((row) => row.scenarioId)).toEqual(['beta', 'gamma', 'alpha'])
  })
})

describe('CSV export', () => {
  it('quotes per RFC 4180 and terminates every record with CRLF', () => {
    expect(csvField('plain')).toBe('plain')
    expect(csvField('a,b')).toBe('"a,b"')
    expect(csvField('say "hi"')).toBe('"say ""hi"""')
    expect(csvField('line\nbreak')).toBe('"line\nbreak"')
    expect(csvField(null)).toBe('')
    expect(csvField(undefined)).toBe('')
    expect(csvField(true)).toBe('true')
    expect(buildCsv(['a', 'b'], [[1, 'x,y']])).toBe('a,b\r\n1,"x,y"\r\n')
    expect(() => buildCsv([], [])).toThrow()
  })

  it('renders the scenario and run documents', () => {
    const aggregate = aggregateScenarioRuns('engineer-fix-test', [validRun()])
    const scenarioDoc = scenarioAggregateCsv([aggregate])
    expect(scenarioDoc.split('\r\n')[0]).toContain('scenario_id,scenario_name')
    expect(scenarioDoc).toContain('engineer-fix-test')
    const runDoc = evalRunCsv([validRun()])
    expect(runDoc.split('\r\n')[0]).toContain('run_id,scenario_id,coworker_id')
    expect(runDoc).toContain('cwk_0123456789')
    expect(runDoc.endsWith('\r\n')).toBe(true)
  })
})

describe('criterion breakdown', () => {
  it('folds verdicts of completed runs worst-first', () => {
    const runs = [
      validRun({
        id: seq(1),
        verdicts: [
          { itemId: 'a', kind: 'keyword', criterion: 'A', weight: 1, passed: true, reason: '' },
          { itemId: 'b', kind: 'keyword', criterion: 'B', weight: 1, passed: false, reason: '' }
        ]
      }),
      validRun({
        id: seq(2),
        verdicts: [
          { itemId: 'a', kind: 'keyword', criterion: 'A', weight: 1, passed: false, reason: '' },
          { itemId: 'b', kind: 'keyword', criterion: 'B', weight: 1, passed: false, reason: '' }
        ]
      }),
      validRun({ id: seq(3), status: 'error', verdicts: [] })
    ]
    const rows = criterionBreakdown(runs)
    expect(rows.map((row) => [row.itemId, row.total, row.passes, row.passRate])).toEqual([
      ['b', 2, 0, 0],
      ['a', 2, 1, 0.5]
    ])
    expect(criterionBreakdownCsv(rows).split('\r\n')[0]).toContain('scenario_id,item_id')
  })
})

describe('EvalReporter', () => {
  it('reports over the durable store', async () => {
    const store = new EvalStore({ dir: makeDir() })
    await store.record(validRun({ id: seq(1), startedAt: at(1), passed: true }))
    await store.record(validRun({ id: seq(2), startedAt: at(2), passed: false, score: 40 }))
    const reporter = new EvalReporter({ store, now: () => 0 })
    const summary = await reporter.summary()
    expect(summary.totals.runs).toBe(2)
    expect(summary.totals.passRate).toBe(0.5)
    expect((await reporter.scenarioAggregate('engineer-fix-test'))?.runs).toBe(2)
    expect(await reporter.scenarioAggregate('missing')).toBeNull()
    expect(await reporter.scenarioFlakiness('engineer-fix-test')).toEqual({
      runs: 2,
      flips: 1,
      flakiness: 1
    })
    expect(await reporter.criteria()).toHaveLength(1)
    expect(await reporter.runCsv()).toContain('engineer-fix-test')
    expect(await reporter.criterionCsv()).toContain('mentions-cause')
    expect(() => new EvalReporter({ store: null as never })).toThrow()
    await store.close()
  })
})
