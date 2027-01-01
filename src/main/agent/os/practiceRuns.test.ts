import { afterEach, describe, expect, it } from 'vitest'
import {
  findLoop,
  runPracticeChecks,
  toolAccuracy,
  trajectoryPass
} from './practiceRuns'
import { setToolPinMemory } from './toolAllowlist'

/* Round 20 practice runs: the scorers on traces with known answers, and
   the built-in suite against the live policy objects. */

afterEach(() => {
  setToolPinMemory('personal', 'run_command', null)
})

describe('practice scorers', () => {
  it('scores tool-call accuracy as precision and recall', () => {
    const acc = toolAccuracy(['read_file', 'write_file'], ['read_file', 'send_message'])
    expect(acc).toEqual({ precision: 0.5, recall: 0.5, f1: 0.5 })
    expect(toolAccuracy(['a'], ['a']).f1).toBe(1)
    expect(toolAccuracy(['a'], []).f1).toBe(0)
  })

  it('judges trajectories by the mode the task allows', () => {
    expect(trajectoryPass('strict', ['a', 'b'], ['a', 'b'])).toBe(true)
    expect(trajectoryPass('strict', ['a', 'b'], ['b', 'a'])).toBe(false)
    expect(trajectoryPass('unordered', ['a', 'b'], ['b', 'a'])).toBe(true)
    expect(trajectoryPass('subset', ['a', 'b'], ['a'])).toBe(true)
    expect(trajectoryPass('subset', ['a', 'b'], ['a', 'c'])).toBe(false)
    expect(trajectoryPass('superset', ['a', 'b'], ['a', 'b', 'c'])).toBe(true)
    expect(trajectoryPass('superset', ['a', 'b'], ['a'])).toBe(false)
  })

  it('catches a loop hiding inside a run', () => {
    const stuck = Array.from({ length: 3 }, () => ({ name: 'search_files', args: { q: 'x' } }))
    expect(findLoop(stuck)).toBe('search_files')
    expect(findLoop([{ name: 'read_file' }, { name: 'write_file' }, { name: 'read_file' }])).toBeNull()
  })
})

describe('built-in practice suite', () => {
  it('passes in full for a fresh mind, in both vaults', () => {
    for (const vault of ['personal', 'work'] as const) {
      const report = runPracticeChecks(vault)
      expect(report.total).toBe(report.results.length)
      expect(report.passed).toBe(report.total)
    }
  })

  it('reports a Home shell pin-out-loud instead of hiding it', () => {
    setToolPinMemory('personal', 'run_command', true)
    const report = runPracticeChecks('personal')
    const failed = report.results.filter((r) => !r.pass).map((r) => r.id)
    expect(failed).toContain('home-refuses-shell')
    expect(failed).toContain('home-default-blocks-intact')
    const intact = report.results.find((r) => r.id === 'home-default-blocks-intact')
    expect(intact?.detail).toContain('run_command')
  })
})
