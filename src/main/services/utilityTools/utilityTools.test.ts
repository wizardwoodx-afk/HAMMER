import { describe, expect, it } from 'vitest'
import type { ToolContext } from '../../agent/tools/types'
import { calculate, calcTool } from './math/calc'
import { computeStats, meanOf, medianOf, percentileOf, statsTool } from './math/stats'
import { solveLinearSystem, solveTool } from './math/solve'
import { convertUnits, unitsTool } from './math/units'
import { redosGuard, testRegex, regexTestTool } from './data/regexTest'
import { haversineMeters, measureDistances, geoDistanceTool } from './data/geoDistance'
import { renderMarkdownTable, markdownTableTool } from './text/markdownTable'
import { computeLayout, parseGanttTasks, renderBar, renderGantt, ganttTool } from './planning/gantt'
import { utilityTools } from './index'

function ctx(): ToolContext {
  return {
    task: { id: 'test' } as never,
    workspace: '',
    roots: [],
    allowShell: false,
    addArtifact: async () => null,
    setBrowser: () => undefined,
    setPlan: () => undefined,
    toast: () => undefined
  } as unknown as ToolContext
}

describe('tool definitions', () => {
  it('registers one tool per capability under a collision-free prefix', () => {
    expect(utilityTools).toHaveLength(8)
    const names = utilityTools.map((tool) => tool.name)
    expect(new Set(names).size).toBe(8)
    for (const name of names) expect(name).toMatch(/^utility_/)
  })

  it('declares every tool as a side-effect-free, low-risk, never-approve call', () => {
    for (const tool of utilityTools) {
      expect(tool.sideEffect).toBe('none')
      expect(tool.risk).toBe('low')
      expect(tool.approval).toBe('never')
      expect(tool.inputSchema).toBeTruthy()
    }
  })
})

describe('calculator', () => {
  it('honours operator precedence and parentheses', () => {
    expect(calculate('2 + 3 * 4')).toBe(14)
    expect(calculate('(2 + 3) * 4')).toBe(20)
    expect(calculate('10 - 6 / 2')).toBe(7)
  })

  it('binds unary minus looser than exponent but tighter than multiplication', () => {
    expect(calculate('-2^2')).toBe(-4)
    expect(calculate('2^-3')).toBe(0.125)
    expect(calculate('-2*3')).toBe(-6)
  })

  it('evaluates functions and constants', () => {
    expect(calculate('round(pi * 100, 2)')).toBeCloseTo(314.16, 5)
    expect(calculate('sqrt(9) + abs(-4)')).toBe(7)
    expect(calculate('max(2, 9) - min(2, 9)')).toBe(7)
  })

  it('rejects invalid arithmetic instead of returning NaN', () => {
    expect(() => calculate('1 / 0')).toThrow(/division by zero/)
    expect(() => calculate('2 3')).toThrow(/missing operator/)
    expect(() => calculate('2 +')).toThrow(/ends with an operator/)
  })

  it('returns the computed value through the tool', async () => {
    const result = await calcTool.execute({ expression: '2 + 3 * 4' }, ctx())
    expect(result.content).toBe('= 14')
  })
})

describe('statistics', () => {
  it('computes mean, median, and percentile aggregates', () => {
    const values = [2, 4, 4, 4, 5, 5, 7, 9]
    expect(meanOf(values)).toBe(5)
    expect(medianOf([...values].sort((a, b) => a - b))).toBe(4.5)
    expect(percentileOf([...values].sort((a, b) => a - b), 50)).toBe(4.5)
    expect(percentileOf([...values].sort((a, b) => a - b), 90)).toBeCloseTo(7.6, 9)
  })

  it('reports the sample standard deviation with an n-1 denominator', () => {
    const result = computeStats([2, 4, 4, 4, 5, 5, 7, 9], 'stdev')
    expect(result.op).toBe('stdev')
    expect(result.count).toBe(8)
    expect('value' in result && result.value).toBeCloseTo(2.1380899, 6)
    const variance = computeStats([2, 4, 4, 4, 5, 5, 7, 9], 'variance')
    expect('value' in variance && variance.value).toBeCloseTo(4.5714286, 6)
  })

  it('summarizes a sample and refuses spread for a single value', () => {
    const summary = computeStats([2, 4, 4, 4, 5, 5, 7, 9])
    expect(summary).toMatchObject({ count: 8, min: 2, max: 9, mean: 5, median: 4.5 })
    expect(computeStats([7])).toMatchObject({ count: 1, stdev: null })
    expect(() => computeStats([1], 'stdev')).toThrow(/at least 2/)
  })

  it('returns the requested statistic through the tool', async () => {
    const result = await statsTool.execute({ numbers: [1, 2, 3], op: 'mean' }, ctx())
    expect(JSON.parse(result.content)).toMatchObject({ op: 'mean', count: 3, value: 2 })
  })
})

describe('linear solver', () => {
  it('solves a unique system', () => {
    const outcome = solveLinearSystem(['2x + 3y = 12', 'x - y = 1'])
    expect(outcome.status).toBe('unique')
    expect(outcome.solution).toEqual({ x: 3, y: 2 })
  })

  it('distinguishes inconsistent and underdetermined systems', () => {
    expect(solveLinearSystem(['x + y = 1', 'x + y = 3']).status).toBe('none')
    const infinite = solveLinearSystem(['x + y = 2', '2x + 2y = 4'])
    expect(infinite.status).toBe('infinite')
    expect(infinite.freeVariables).toEqual(['y'])
  })

  it('pivots when a leading coefficient is zero', () => {
    const outcome = solveLinearSystem(['0x + 2y = 4', 'x + y = 3'])
    expect(outcome.status).toBe('unique')
    expect(outcome.solution).toEqual({ x: 1, y: 2 })
  })

  it('reports the status through the tool', async () => {
    const result = await solveTool.execute({ equations: ['x + y = 1', 'x - y = 1'] }, ctx())
    expect(result.content).toContain('status: unique')
  })
})

describe('unit conversion', () => {
  it('converts length, mass, and digital units with real factors', () => {
    expect(convertUnits(1, 'mi', 'km').result).toBeCloseTo(1.609344, 9)
    expect(convertUnits(1, 'lb', 'kg').result).toBeCloseTo(0.45359237, 9)
    expect(convertUnits(1, 'mib', 'mb').result).toBeCloseTo(1.048576, 9)
  })

  it('uses offset formulas for temperature and keeps identities exact', () => {
    expect(convertUnits(100, 'c', 'f').result).toBe(212)
    expect(convertUnits(32, 'f', 'c').result).toBe(0)
    const identity = convertUnits(1.234567, 'km', 'km')
    expect(identity.result).toBe(1.234567)
    expect(identity.formula).toContain('identity')
  })

  it('rejects cross-category conversion and unknown units', () => {
    expect(convertUnits(1, 'kg', 'm').ok).toBe(false)
    expect(convertUnits(1, 'kg', 'm').error).toContain('categories do not overlap')
    expect(convertUnits(1, 'parsec', 'm').ok).toBe(false)
  })

  it('returns the formula through the tool', async () => {
    const result = await unitsTool.execute({ value: 1, from: 'mib', to: 'mb' }, ctx())
    expect(result.content).toContain('1048576')
  })
})

describe('regex tester', () => {
  it('finds matches with indices and group values', () => {
    const result = testRegex('\\d+', 'abc123def456ghi')
    expect(result.matches).toBe(2)
    expect(result.rows.map((row) => row.match)).toEqual(['123', '456'])
    expect(result.rows.map((row) => row.index)).toEqual([3, 9])
  })

  it('labels named groups and extracts both numbered and named values', () => {
    const result = testRegex('(?<year>\\d{4})-(?<month>\\d{2})', '2024-05 and 1999-12')
    expect(result.groupColumns).toEqual(['year', 'month'])
    expect(result.rows[0]?.groups).toEqual(['2024', '05'])
    expect(result.rows[0]?.named).toEqual({ year: '2024', month: '05' })
  })

  it('rejects catastrophic-backtracking shapes before execution', () => {
    const verdict = redosGuard('(a+)+$')
    expect(verdict.safe).toBe(false)
    expect(() => testRegex('(a+)+$', 'a'.repeat(30))).toThrow(/ReDoS guard/)
  })

  it('caps the number of returned matches', () => {
    const result = testRegex('a', 'aaaaa', 'g', 2)
    expect(result.matches).toBe(2)
    expect(result.truncated).toBe(true)
  })

  it('returns matches through the tool', async () => {
    const result = await regexTestTool.execute({ pattern: '\\d+', text: 'a1b2' }, ctx())
    expect(JSON.parse(result.content).matches).toBe(2)
  })
})

describe('geo distance', () => {
  it('is numerically stable at zero and near antipodal separation', () => {
    expect(haversineMeters({ lat: 52.5, lon: 13.4 }, { lat: 52.5, lon: 13.4 })).toBe(0)
    expect(haversineMeters({ lat: 0, lon: 0 }, { lat: 0, lon: 180 })).toBeCloseTo(20_015_086, -1)
  })

  it('sorts points nearest first and flags the nearest row', () => {
    const measured = measureDistances(
      { lat: 0, lon: 0 },
      [
        { lat: 52.52, lon: 13.405, name: 'berlin' },
        { lat: 48.8566, lon: 2.3522, name: 'paris' },
        { lat: 0, lon: 0, name: 'origin' }
      ]
    )
    expect(measured.map((point) => point.name)).toEqual(['origin', 'paris', 'berlin'])
    expect(measureDistances({ lat: 0, lon: 0 }, [{ lat: 0, lon: 0 }])[0]?.meters).toBe(0)
  })

  it('rejects out-of-range coordinates', () => {
    expect(() => measureDistances({ lat: 91, lon: 0 }, [])).toThrow(/from/)
    expect(() => measureDistances({ lat: 0, lon: 0 }, [{ lat: 0, lon: 181 }])).toThrow(/points\[0\]/)
  })

  it('returns sorted rows through the tool', async () => {
    const result = await geoDistanceTool.execute({
      from: { lat: 0, lon: 0 },
      points: [{ lat: 0, lon: 0, name: 'here' }, { lat: 0, lon: 90, name: 'far' }]
    }, ctx())
    const rows = JSON.parse(result.content)
    expect(rows[0].name).toBe('here')
    expect(rows[0].nearest).toBe(true)
    expect(rows[0].distance_m).toBe(0)
  })
})

describe('markdown table', () => {
  it('renders a header, aligned separator, and padded body', () => {
    const text = renderMarkdownTable({
      header: ['id', 'status'],
      rows: [[1, 'open'], [2, 'done']],
      align: 'left'
    })
    expect(text).toBe([
      '| id | status |',
      '| :-- | :------ |',
      '| 1  | open   |',
      '| 2  | done   |'
    ].join('\n'))
  })

  it('escapes pipes and flattens embedded newlines', () => {
    const text = renderMarkdownTable({ header: ['cell'], rows: [['a|b\nc']], align: 'left' })
    expect(text).toContain('a\\|b<br>c')
  })

  it('folds ragged overflow into the last cell', () => {
    const text = renderMarkdownTable({ header: ['a', 'b'], rows: [['1', '2', '3']], align: 'left' })
    expect(text).toContain('2 | 3')
  })

  it('returns rendered text through the tool', async () => {
    const result = await markdownTableTool.execute({ header: ['x'], rows: [[1]] }, ctx())
    expect(result.content).toContain('| x |')
  })
})

describe('gantt layout', () => {
  it('normalizes the axis to the earliest task start', () => {
    const tasks = parseGanttTasks([
      { name: 'A', startDays: 2, durationDays: 3, progress: 100 },
      { name: 'B', startDays: 5, durationDays: 5 }
    ])
    const layout = computeLayout(tasks, 60)
    expect(layout.firstDay).toBe(2)
    expect(layout.totalDays).toBe(8)
    expect(layout.chartWidth).toBeGreaterThan(10)
  })

  it('renders full, empty, and milestone bars deterministically', () => {
    const tasks = parseGanttTasks([{ name: 'A', startDays: 0, durationDays: 4, progress: 100 }])
    const layout = computeLayout(tasks, 60)
    const full = renderBar(tasks[0]!, layout)
    expect(full).toMatch(/^█+$/)
    const empty = renderBar({ ...tasks[0]!, progress: 0 }, layout)
    expect(empty).toMatch(/^░+$/)
    const milestone = renderBar({ name: 'M', startDays: 0, durationDays: 0, progress: 0 }, layout)
    expect(milestone.trim()).toBe('◆')
  })

  it('emits a title, legend, and span summary', () => {
    const tasks = parseGanttTasks([
      { name: 'Design', startDays: 0, durationDays: 3, progress: 80 },
      { name: 'Launch', startDays: 3, durationDays: 0 }
    ])
    const text = renderGantt(tasks, 60, 'Plan')
    expect(text).toContain('Plan')
    expect(text).toContain('milestone')
    expect(text).toContain('2 tasks')
    expect(text).toContain('◆')
  })

  it('returns the chart through the tool', async () => {
    const result = await ganttTool.execute({
      tasks: [{ name: 'Build', startDays: 0, durationDays: 5, progress: 40 }]
    }, ctx())
    expect(result.content).toContain('Build')
    expect(result.content).toContain('1 task')
  })
})
