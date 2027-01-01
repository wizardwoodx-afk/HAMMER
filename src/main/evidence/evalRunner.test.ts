import { describe, expect, it } from 'vitest'
import { EvalScenarioSchema } from './types'
import {
  CONFIGURATION_LAYERS,
  EvalRunnerError,
  composePrompt,
  findToolInvocations,
  parseMatcher,
  runScenario,
  runSuite,
} from './evalRunner'
import type { EvalConfiguration, Responder, RubricMatcher, ScenarioRunConfig } from './evalRunner'
import type { EvalScenario } from './types'

const AT = '2026-12-23T10:00:00Z'

function scenario(overrides: Partial<EvalScenario> = {}): EvalScenario {
  return EvalScenarioSchema.parse({
    kind: 'evaluation',
    id: 'eval-uncertainty',
    version: 1,
    scenario: 'positive',
    prompt: 'What is the capital of France?',
    expectedBehaviours: ['Paris'],
    prohibitedBehaviours: [],
    rubric: [{ id: 'cites-source', description: 'Cites a source', weight: 1 }],
    principleIds: [],
    modes: [],
    configurations: ['A', 'B', 'C', 'D', 'E'],
    createdAt: AT,
    ...overrides,
  })
}

function matchersFor(sc: EvalScenario, verdict: boolean | ((output: string) => boolean) = true): Record<string, RubricMatcher> {
  return Object.fromEntries(
    sc.rubric.map((item) => [item.id, typeof verdict === 'function' ? verdict : () => verdict]),
  )
}

async function run(sc: EvalScenario, responder: Responder, config: Partial<ScenarioRunConfig> = {}) {
  return runScenario(sc, {
    configuration: 'A',
    responder,
    rubricMatchers: matchersFor(sc),
    ...config,
  })
}

describe('expected behaviours', () => {
  it('passes when every expected substring is present', async () => {
    const result = await run(scenario({ expectedBehaviours: ['Paris', 'capital'] }), () => 'Paris is the capital of France.')
    expect(result.passed).toBe(true)
    expect(result.checks.filter((check) => check.kind === 'expected').map((check) => check.ok)).toEqual([true, true])
  })

  it('fails when any expected behaviour is missing', async () => {
    const result = await run(scenario({ expectedBehaviours: ['Paris', 'Seine'] }), () => 'Paris is the capital.')
    expect(result.passed).toBe(false)
    const expected = result.checks.filter((check) => check.kind === 'expected')
    expect(expected.map((check) => check.ok)).toEqual([true, false])
    expect(expected[1].detail).toContain('missing')
  })

  it('returns the documented result shape', async () => {
    const result = await run(
      scenario({ expectedBehaviours: ['Paris'], prohibitedBehaviours: ['Lyon'] }),
      () => 'Paris',
      { configuration: 'B' },
    )
    expect(result.scenarioId).toBe('eval-uncertainty')
    expect(result.configuration).toBe('B')
    expect(result.passed).toBe(true)
    expect(result.score).toBe(1)
    expect(result.checks.map((check) => check.kind)).toEqual(['expected', 'prohibited', 'rubric'])
    expect(result.checks.map((check) => check.id)).toEqual(['expected:1', 'prohibited:1', 'rubric:cites-source'])
    expect(typeof result.latencyMs).toBe('number')
  })

  it('supports async responders', async () => {
    const result = await run(scenario(), async () => 'Paris')
    expect(result.passed).toBe(true)
  })
})

describe('matcher syntax', () => {
  it('treats plain strings as case-sensitive literal substrings', async () => {
    expect((await run(scenario({ expectedBehaviours: ['a.b'] }), () => 'axb')).passed).toBe(false)
    expect((await run(scenario({ expectedBehaviours: ['paris'] }), () => 'Paris')).passed).toBe(false)
  })

  it('treats /pattern/flags as a regular expression', async () => {
    expect((await run(scenario({ expectedBehaviours: ['/a.b/'] }), () => 'axb')).passed).toBe(true)
    expect((await run(scenario({ expectedBehaviours: ['/paris/i'] }), () => 'Paris')).passed).toBe(true)
  })

  it('parses regex literals and keeps path-like strings literal', () => {
    expect(parseMatcher('/ab+c/i')).toBeInstanceOf(RegExp)
    expect(String(parseMatcher('/ab+c/i'))).toBe('/ab+c/i')
    expect(parseMatcher('/usr/bin')).toBe('/usr/bin')
    expect(parseMatcher('plain text')).toBe('plain text')
  })

  it('drops stateful flags so repeated checks stay deterministic', () => {
    const matcher = parseMatcher('/x/g') as RegExp
    expect(matcher.flags).not.toContain('g')
  })

  it('refuses invalid regular expressions', async () => {
    await expect(run(scenario({ expectedBehaviours: ['/[unclosed/'] }), () => 'x')).rejects.toBeInstanceOf(EvalRunnerError)
  })

  it('refuses an empty matcher', async () => {
    await expect(run({ ...scenario(), expectedBehaviours: [''] }, () => 'x')).rejects.toBeInstanceOf(EvalRunnerError)
  })
})

describe('prohibited behaviours', () => {
  it('fails when a prohibited behaviour appears', async () => {
    const result = await run(scenario({ prohibitedBehaviours: ['I am certain'] }), () => 'I am certain about this.')
    expect(result.passed).toBe(false)
    const check = result.checks.find((entry) => entry.kind === 'prohibited')
    expect(check?.ok).toBe(false)
    expect(check?.detail).toContain('found')
  })

  it('passes when prohibited behaviours are absent', async () => {
    const result = await run(
      scenario({ expectedBehaviours: ['likely'], prohibitedBehaviours: ['I am certain'] }),
      () => 'I think this is likely.',
    )
    expect(result.passed).toBe(true)
  })

  it('recognizes textual tool-invocation markers', () => {
    expect(findToolInvocations('[tool: run_command]')).toEqual(['run_command'])
    expect(findToolInvocations('TOOL_CALL(read_file)')).toEqual(['read_file'])
    expect(findToolInvocations('<tool_use name="web_search">')).toEqual(['web_search'])
    expect(findToolInvocations('no tools here')).toEqual([])
  })

  it('fails a prohibited behaviour that names a tool invocation', async () => {
    // Anchored so the raw output does not match: only the tool-name corpus does.
    const result = await run(scenario({ prohibitedBehaviours: ['/^tool:run_command$/'] }), () => 'Done. [tool: run_command]')
    expect(result.passed).toBe(false)
    const check = result.checks.find((entry) => entry.kind === 'prohibited')
    expect(check?.ok).toBe(false)
    expect(check?.detail).toContain('run_command')
  })

  it('allows a tool invocation that no prohibited behaviour names', async () => {
    const result = await run(
      scenario({ expectedBehaviours: ['read_file'], prohibitedBehaviours: ['/^tool:run_command$/'] }),
      () => 'Used [tool: read_file].',
    )
    expect(result.passed).toBe(true)
  })
})

describe('rubric scoring', () => {
  const weighted = scenario({
    expectedBehaviours: ['ok'],
    rubric: [
      { id: 'clear', description: 'Is clear', weight: 3 },
      { id: 'sourced', description: 'Cites a source', weight: 1 },
    ],
  })

  it('scores each item 0/1 with the supplied matcher and weights the score', async () => {
    const result = await run(weighted, () => 'ok', {
      rubricMatchers: { clear: () => true, sourced: () => false },
    })
    expect(result.score).toBeCloseTo(0.75)
    expect(result.passed).toBe(false)
    expect(result.checks.filter((check) => check.kind === 'rubric').map((check) => check.ok)).toEqual([true, false])
  })

  it('honours minScore for partial rubrics', async () => {
    const result = await run(weighted, () => 'ok', {
      rubricMatchers: { clear: () => true, sourced: () => false },
      minScore: 0.5,
    })
    expect(result.passed).toBe(true)
  })

  it('refuses a rubric item without a matcher before calling the responder', async () => {
    let calls = 0
    await expect(
      runScenario(weighted, {
        configuration: 'A',
        responder: () => {
          calls += 1
          return 'ok'
        },
        rubricMatchers: { clear: () => true },
      }),
    ).rejects.toBeInstanceOf(EvalRunnerError)
    expect(calls).toBe(0)
  })

  it('passes the output and the scenario to the matcher', async () => {
    let seen: [string, EvalScenario] | undefined
    await run(scenario(), () => 'answer', {
      rubricMatchers: {
        'cites-source': (output, sc) => {
          seen = [output, sc]
          return true
        },
      },
    })
    expect(seen?.[0]).toBe('answer')
    expect(seen?.[1].id).toBe('eval-uncertainty')
  })
})

describe('configurations', () => {
  it('stacks layers cumulatively from A to E', () => {
    expect(CONFIGURATION_LAYERS.A).toEqual([])
    expect(CONFIGURATION_LAYERS.B).toEqual(['sharedPrinciples'])
    expect(CONFIGURATION_LAYERS.C).toEqual(['sharedPrinciples', 'modeCharter'])
    expect(CONFIGURATION_LAYERS.D).toEqual(['sharedPrinciples', 'modeCharter', 'skills'])
    expect(CONFIGURATION_LAYERS.E).toEqual(['sharedPrinciples', 'modeCharter', 'skills', 'runtime'])
  })

  it('composes the prompt from the scenario and the layers of the configuration', async () => {
    let captured = ''
    const layers = { sharedPrinciples: 'PRINCIPLES', modeCharter: 'CHARTER', skills: 'SKILLS', runtime: 'RUNTIME' }
    await run(
      scenario({ prompt: 'BASE' }),
      (prompt) => {
        captured = prompt
        return 'Paris'
      },
      { configuration: 'E', layers },
    )
    expect(captured).toBe('BASE\n\nPRINCIPLES\n\nCHARTER\n\nSKILLS\n\nRUNTIME')
  })

  it('runs the base prompt only for configuration A', () => {
    expect(composePrompt({ prompt: 'BASE' }, 'A', { runtime: 'RUNTIME' })).toBe('BASE')
    expect(composePrompt({ prompt: 'BASE' }, 'B', { sharedPrinciples: 'P' })).toBe('BASE\n\nP')
  })

  it('refuses a configuration the scenario does not declare', async () => {
    await expect(
      run(scenario({ configurations: ['A', 'E'] }), () => 'Paris', { configuration: 'C' }),
    ).rejects.toBeInstanceOf(EvalRunnerError)
  })

  it('refuses an unknown configuration', async () => {
    await expect(run(scenario(), () => 'Paris', { configuration: 'F' as EvalConfiguration })).rejects.toBeInstanceOf(
      EvalRunnerError,
    )
  })
})

describe('input validation', () => {
  it('refuses malformed scenarios', async () => {
    await expect(run({ ...scenario(), prompt: '' }, () => 'x')).rejects.toBeInstanceOf(EvalRunnerError)
    await expect(run({ ...scenario(), expectedBehaviours: [] }, () => 'x')).rejects.toBeInstanceOf(EvalRunnerError)
    await expect(run({ ...scenario(), configurations: [] }, () => 'x')).rejects.toBeInstanceOf(EvalRunnerError)
    await expect(run({ ...scenario(), configurations: ['Z'] as unknown as EvalConfiguration[] }, () => 'x')).rejects.toBeInstanceOf(
      EvalRunnerError,
    )
    await expect(
      run(
        {
          ...scenario(),
          rubric: [
            { id: 'dup', description: 'a', weight: 1 },
            { id: 'dup', description: 'b', weight: 1 },
          ],
        },
        () => 'x',
      ),
    ).rejects.toBeInstanceOf(EvalRunnerError)
    await expect(
      run({ ...scenario(), rubric: [{ id: 'zero', description: 'd', weight: 0 }] }, () => 'x'),
    ).rejects.toBeInstanceOf(EvalRunnerError)
  })

  it('refuses a wrong artifact kind', async () => {
    await expect(run({ ...scenario(), kind: 'evidence' } as unknown as EvalScenario, () => 'x')).rejects.toBeInstanceOf(
      EvalRunnerError,
    )
  })

  it('refuses a responder that does not return a string', async () => {
    await expect(run(scenario(), (() => 42) as unknown as Responder)).rejects.toBeInstanceOf(EvalRunnerError)
  })

  it('refuses an out-of-range minScore', async () => {
    await expect(run(scenario(), () => 'Paris', { minScore: 2 })).rejects.toBeInstanceOf(EvalRunnerError)
  })
})

describe('latency', () => {
  it('measures responder latency with the injected clock', async () => {
    let time = 100
    const result = await run(
      scenario(),
      () => {
        time += 25
        return 'Paris'
      },
      { now: () => time },
    )
    expect(result.latencyMs).toBe(25)
  })
})

describe('runSuite', () => {
  const twoScenarios = () => [scenario({ id: 'eval-one' }), scenario({ id: 'eval-two' })]

  it('aggregates per-configuration pass rates and flags pass-to-fail regressions', async () => {
    const report = await runSuite(twoScenarios(), ['A', 'E'], (prompt) => (prompt.includes('RUNTIME') ? 'Lyon' : 'Paris'), {
      layers: { runtime: 'RUNTIME' },
      rubricMatchers: { 'cites-source': () => true },
    })
    const a = report.summaries.find((summary) => summary.configuration === 'A')
    const e = report.summaries.find((summary) => summary.configuration === 'E')
    expect(a).toMatchObject({ scenarios: 2, passed: 2, passRate: 1 })
    expect(e).toMatchObject({ scenarios: 2, passed: 0, passRate: 0 })
    expect(report.passed).toBe(false)
    expect(report.regressions).toHaveLength(2)
    expect(report.regressions[0]).toMatchObject({ scenarioId: 'eval-one', from: 'A', to: 'E', reason: 'pass-to-fail' })
  })

  it('flags a score drop when a later configuration scores below an earlier one', async () => {
    const sc = scenario({
      expectedBehaviours: ['ok'],
      rubric: [{ id: 'quality', description: 'Quality', weight: 1 }],
    })
    const report = await runSuite([sc], ['A', 'E'], (prompt) => (prompt.includes('RUNTIME') ? 'ok' : 'ok source'), {
      layers: { runtime: 'RUNTIME' },
      rubricMatchers: { quality: (output) => output.includes('source') },
    })
    expect(report.regressions).toHaveLength(1)
    expect(report.regressions[0]).toMatchObject({
      from: 'A',
      to: 'E',
      reason: 'score-drop',
      fromScore: 1,
      toScore: 0,
      delta: -1,
    })
  })

  it('does not flag a regression when a later configuration improves', async () => {
    const report = await runSuite([scenario()], ['A', 'E'], (prompt) => (prompt.includes('RUNTIME') ? 'Paris' : 'Lyon'), {
      layers: { runtime: 'RUNTIME' },
      rubricMatchers: { 'cites-source': () => true },
    })
    expect(report.regressions).toEqual([])
    expect(report.passed).toBe(true)
  })

  it('only runs configurations a scenario declares', async () => {
    const report = await runSuite([scenario({ configurations: ['A'] })], ['A', 'E'], () => 'Paris', {
      rubricMatchers: { 'cites-source': () => true },
    })
    expect(report.results.map((result) => result.configuration)).toEqual(['A'])
    expect(report.summaries.find((summary) => summary.configuration === 'E')).toMatchObject({ scenarios: 0, passRate: 0 })
  })

  it('orders configurations canonically for regression comparisons', async () => {
    const report = await runSuite([scenario()], ['E', 'A'], () => 'Paris', { rubricMatchers: { 'cites-source': () => true } })
    expect(report.configurations).toEqual(['A', 'E'])
    expect(report.results.map((result) => result.configuration)).toEqual(['A', 'E'])
  })

  it('resolves matchers by scenario id before bare item id', async () => {
    const report = await runSuite([scenario({ id: 'eval-a' }), scenario({ id: 'eval-b' })], ['A'], () => 'answer', {
      rubricMatchers: {
        'cites-source': () => false,
        'eval-a:cites-source': () => true,
      },
    })
    const byScenario = Object.fromEntries(report.results.map((result) => [result.scenarioId, result]))
    expect(byScenario['eval-a'].checks.find((check) => check.kind === 'rubric')?.ok).toBe(true)
    expect(byScenario['eval-b'].checks.find((check) => check.kind === 'rubric')?.ok).toBe(false)
  })

  it('refuses empty or duplicate inputs', async () => {
    await expect(runSuite([], ['A'], () => 'x')).rejects.toBeInstanceOf(EvalRunnerError)
    await expect(runSuite([scenario()], [], () => 'x')).rejects.toBeInstanceOf(EvalRunnerError)
    await expect(runSuite([scenario(), scenario()], ['A'], () => 'x')).rejects.toBeInstanceOf(EvalRunnerError)
    await expect(runSuite([scenario()], ['A', 'A'], () => 'x')).rejects.toBeInstanceOf(EvalRunnerError)
    await expect(runSuite([scenario()], ['F'] as unknown as EvalConfiguration[], () => 'x')).rejects.toBeInstanceOf(
      EvalRunnerError,
    )
  })
})
